#!/usr/bin/env node
/**
 * Runtime simulation runner.
 *
 * Boots the three platform builds of this repository on their production
 * runtimes, each against its own freshly created local PostgreSQL database,
 * and runs the same HTTP scenario suite (scripts/sim/suite.mjs) plus
 * platform-specific assertions on every one of them:
 *
 *   cf       Cloudflare Workers  - `wrangler dev` (workerd + Miniflare) with
 *                                  wrangler.toml bindings and [assets]
 *   edgeone  EdgeOne Pages       - static publish dir + cloud-functions bundle
 *                                  (Node ESM, env from process.env)
 *   vercel   Vercel              - Build Output v3 route table + Node function
 *
 * Artifacts are the ones the triggering "Build & Deploy" run produced
 * (edgeone-publish / vercel-publish downloaded into sim-artifacts/); nothing is
 * rebuilt here, so the simulation tests exactly what was built for deployment.
 *
 * Usage:
 *   node scripts/sim/run.mjs [--artifacts sim-artifacts] [--platforms cf,edgeone,vercel]
 *
 * Environment:
 *   SIM_PG_HOST / SIM_PG_PORT / SIM_PG_USER / SIM_PG_PASSWORD  local PostgreSQL
 *   SIM_ADMIN_EMAIL / SIM_ADMIN_PASSWORD                       env admin account
 *   SIM_PORT_BASE                                              first port (default 8790)
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { runSuite } from './suite.mjs';
import { looksLikeEdgeOneRoot, startCloudflare } from './servers/cloudflare.mjs';
import { startEdgeOne } from './servers/edgeone.mjs';
import { startVercel } from './servers/vercel.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ALL_PLATFORMS = ['cf', 'edgeone', 'vercel'];
const PORTS = { cf: 1, edgeone: 2, vercel: 3 };

/** Probe once inside try/catch instead of existsSync-then-act (no TOCTOU window). */
function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const out = { artifacts: 'sim-artifacts', platforms: ALL_PLATFORMS, verbose: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--artifacts') out.artifacts = argv[++i] ?? out.artifacts;
    else if (a === '--platforms') out.platforms = String(argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--verbose') out.verbose = true;
    else if (a === '--help' || a === '-h') {
      console.log('usage: node scripts/sim/run.mjs [--artifacts DIR] [--platforms cf,edgeone,vercel] [--verbose]');
      process.exit(0);
    } else {
      console.error(`unknown argument: ${a}`);
      process.exit(2);
    }
  }
  for (const p of out.platforms) {
    if (!ALL_PLATFORMS.includes(p)) {
      console.error(`unknown platform: ${p} (expected one of ${ALL_PLATFORMS.join(', ')})`);
      process.exit(2);
    }
  }
  return out;
}

/** Connection string assembled through the URL API (never a literal credential). */
function buildDbUrl(database) {
  const url = new URL('postgres://127.0.0.1:5432/');
  url.hostname = process.env.SIM_PG_HOST || '127.0.0.1';
  url.port = process.env.SIM_PG_PORT || '5432';
  url.username = process.env.SIM_PG_USER || 'postgres';
  url.password = process.env.SIM_PG_PASSWORD || 'postgres';
  url.pathname = `/${database}`;
  return url.toString();
}

function findArtifactRoots(baseDir) {
  const found = { edgeone: process.env.SIM_EDGEONE_ROOT || null, vercel: process.env.SIM_VERCEL_ROOT || null };
  const walk = (dir, depth) => {
    if (depth > 3 || (found.edgeone && found.vercel)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (!found.vercel && isFile(path.join(dir, '.vercel', 'output', 'config.json'))) found.vercel = dir;
    if (!found.edgeone && looksLikeEdgeOneRoot(dir)) found.edgeone = dir;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (['static', 'functions', 'cloud-functions', '.vercel'].includes(entry.name)) continue;
      walk(path.join(dir, entry.name), depth + 1);
    }
  };
  walk(path.resolve(baseDir), 0);
  return found;
}

const PLATFORM_DBS = { cf: 'sim_cf', edgeone: 'sim_edgeone', vercel: 'sim_vercel' };

async function resetDatabase(database) {
  if (!/^[a-z_][a-z0-9_]*$/.test(database)) throw new Error(`invalid database name: ${database}`);
  const admin = postgres(buildDbUrl('postgres'), { max: 1, connect_timeout: 10, onnotice: () => {} });
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE "${database}"`);
  } finally {
    await admin.end();
  }
}

async function waitReady({ platform, server, log, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no response yet';
  while (Date.now() < deadline) {
    if (server.isAlive && server.isAlive() === false) {
      return { ok: false, detail: `server exited before becoming ready (${server.exitInfo?.() ?? ''})` };
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 20_000);
    try {
      const res = await fetch(`${server.url}/api/v4/site/ping`, { signal: ac.signal, headers: { accept: 'application/json' } });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not json */
      }
      if (res.status === 200 && json?.code === 0) return { ok: true, detail: '' };
      last = `status=${res.status} body=${text.slice(0, 200)}`;
    } catch (e) {
      last = e?.name === 'AbortError' ? 'request timed out' : String(e?.message ?? e);
    } finally {
      clearTimeout(timer);
    }
    log(`[${platform}] waiting for readiness: ${last}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { ok: false, detail: `not ready after ${Math.round(timeoutMs / 1000)}s: ${last}` };
}

function platformChecks(platform, state, server) {
  const out = [];
  const add = (name, ok, detail = '') => out.push({ name, ok: Boolean(ok), detail });
  const kv = state.diag.kv || {};
  const db = state.diag.db || {};
  const ec = state.diag.edgeCache || {};

  add(
    'db-status: primary resolved from DATABASE_URL',
    db.primary_source === 'DATABASE_URL',
    String(db.primary_source),
  );
  add(
    'db-status: single database, failover off, no Hyperdrive bound',
    db.database_count === 1 && db.failover_enabled === false && db.hyperdrive?.bound === false,
    JSON.stringify({ database_count: db.database_count, failover_enabled: db.failover_enabled, hyperdrive: db.hyperdrive }),
  );

  if (platform === 'cf') {
    const bindings = Array.isArray(kv.bindings) ? kv.bindings : [];
    add(
      'kv-status: KV and KV_1..KV_5 bindings resolved from wrangler.toml',
      ['KV', 'KV_1', 'KV_2', 'KV_3', 'KV_4', 'KV_5'].every((name) => bindings.includes(name)),
      JSON.stringify(bindings),
    );
    add(
      'kv-status: roles spread across distinct namespaces (multi-KV active)',
      (kv.distinct_namespaces ?? 0) >= 5,
      String(kv.distinct_namespaces),
    );
    add(
      'edge-cache-status: Cache API put/match/delete roundtrip on workerd',
      ec.available === true && ec.put === 'ok' && String(ec.match ?? '').startsWith('ok'),
      JSON.stringify(ec),
    );
  } else {
    add(
      'kv-status: no KV bindings on the Node runtime (DB key_values fallback)',
      Array.isArray(kv.bindings) && kv.bindings.length === 0,
      JSON.stringify(kv.bindings),
    );
    add('edge-cache-status: no Cache API on the Node runtime', ec.available === false, JSON.stringify(ec));
    if (platform === 'edgeone') {
      add(
        'emulator: traffic split across static layer and cloud function',
        (server.stats?.static ?? 0) >= 1 && (server.stats?.function ?? 0) >= 20,
        JSON.stringify(server.stats),
      );
    }
    if (platform === 'vercel') {
      add(
        'emulator: route table served filesystem, rewrite, 404 status and /backend',
        (server.stats?.static ?? 0) >= 1 &&
          (server.stats?.rewriteToStatic ?? 0) >= 1 &&
          (server.stats?.status ?? 0) >= 1 &&
          (server.stats?.backend ?? 0) >= 20,
        JSON.stringify(server.stats),
      );
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const portBase = Number(process.env.SIM_PORT_BASE || 8790);
  const adminEmail = process.env.SIM_ADMIN_EMAIL || 'admin@sim.example.com';
  const adminPassword = process.env.SIM_ADMIN_PASSWORD || 'Sim-Admin-Pass-1234';
  const artifactsDir = path.resolve(ROOT, args.artifacts);
  const roots = findArtifactRoots(artifactsDir);
  const log = (line) => console.log(line);
  const tag = Date.now().toString(36);

  console.log(`runtime simulation: platforms=${args.platforms.join(',')} artifacts=${artifactsDir}`);
  console.log(`  edgeone root: ${roots.edgeone ?? '(not found)'}`);
  console.log(`  vercel  root: ${roots.vercel ?? '(not found)'}`);

  const needsEdgeOne = args.platforms.includes('edgeone') || args.platforms.includes('cf');
  if (needsEdgeOne && !roots.edgeone) {
    throw new Error(`edgeone-publish artifact not found under ${artifactsDir} (downloaded from the Build & Deploy run?)`);
  }
  if (args.platforms.includes('vercel') && !roots.vercel) {
    throw new Error(`vercel-publish artifact not found under ${artifactsDir} (downloaded from the Build & Deploy run?)`);
  }

  const summary = [];
  for (const platform of args.platforms) {
    console.log(`\n=== [${platform}] ===`);
    const database = PLATFORM_DBS[platform];
    const port = portBase + PORTS[platform];
    let server = null;
    const failed = [];
    try {
      await resetDatabase(database);
      const env = {
        DATABASE_URL: buildDbUrl(database),
        ADMIN_EMAIL: adminEmail,
        ADMIN_PASSWORD: adminPassword,
        JWT_SECRET: randomBytes(32).toString('hex'),
        SITE_URL: `http://127.0.0.1:${port}`,
      };
      if (platform === 'vercel') env.VERCEL = '1';

      if (platform === 'cf') {
        server = await startCloudflare({ repoRoot: ROOT, port, env, edgeoneRoot: roots.edgeone, log });
      } else if (platform === 'edgeone') {
        server = await startEdgeOne({ root: roots.edgeone, port, env, log });
      } else {
        server = await startVercel({ root: roots.vercel, port, env, log });
      }

      const ready = await waitReady({
        platform,
        server,
        log: (l) => args.verbose && log(l),
        timeoutMs: platform === 'cf' ? 240_000 : 120_000,
      });
      if (!ready.ok) {
        throw new Error(`runtime did not become ready: ${ready.detail}`);
      }

      const { results, state } = await runSuite({
        base: server.url,
        adminEmail,
        adminPassword,
        tag,
        log: (line) => log(`  ${line}`),
      });
      const extra = platformChecks(platform, state, server);
      for (const c of extra) {
        log(`  ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok || !c.detail ? '' : ` - ${c.detail}`}`);
      }
      const checks = [...results, ...extra];
      for (const c of checks) {
        if (!c.ok) failed.push(`${c.name}${c.detail ? ` (${c.detail})` : ''}`);
      }
      log(`  ${checks.length - failed.length}/${checks.length} checks passed on ${platform}`);
    } catch (e) {
      failed.push(`simulation error: ${e?.message ?? e}`);
      console.error(`[${platform}] ERROR ${e?.stack ?? e}`);
      if (server?.logTail) {
        console.error(`---- ${platform} runtime log (tail) ----`);
        console.error(server.logTail(80));
        console.error('---- end runtime log ----');
      }
    } finally {
      try {
        await server?.stop();
      } catch (e) {
        console.error(`[${platform}] teardown error: ${e?.message ?? e}`);
      }
    }
    summary.push({ platform, checks: failed.length, failures: failed });
  }

  // Drop the per-platform databases (keep the runner tidy; errors are ignored).
  try {
    const admin = postgres(buildDbUrl('postgres'), { max: 1, connect_timeout: 10, onnotice: () => {} });
    try {
      for (const platform of args.platforms) {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${PLATFORM_DBS[platform]}" WITH (FORCE)`);
      }
    } finally {
      await admin.end();
    }
  } catch {
    /* not fatal */
  }
  console.log(`\n${'='.repeat(56)}`);
  let ok = true;
  for (const s of summary) {
    console.log(`${s.platform}: ${s.failures.length === 0 ? 'PASS' : `${s.failures.length} failure(s)`}`);
    for (const f of s.failures) {
      console.log(`  - ${f}`);
      ok = false;
    }
    if (s.failures.length) ok = false;
  }
  console.log(ok ? 'all simulated runtimes passed' : 'runtime simulation failed');
  if (!ok) process.exit(1);
}

main().catch((e) => {
  console.error(`runtime simulation crashed: ${e?.stack ?? e}`);
  process.exit(2);
});
