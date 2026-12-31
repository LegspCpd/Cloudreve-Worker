/**
 * Cloudflare Workers runtime emulator for the simulation workflow.
 *
 * Runs the real `wrangler dev` (workerd + Miniflare) on this repository's
 * wrangler.toml, so the Worker is bundled and executed by the same runtime the
 * production deployment uses:
 *   - KV_1..KV_5 / KV / R2 bindings are the declared ones (locally emulated);
 *   - [assets] serves the frontend directory, and `run_worker_first` decides
 *     what reaches the Worker (same rules as production);
 *   - variables/secrets for the run come from a temporary .dev.vars file
 *     (DATABASE_URL points at the local PostgreSQL, so the Worker connects
 *     with postgres.js through `cloudflare:sockets` just like in production).
 *
 * The frontend directory is not committed; when the checkout does not have it
 * (CI), the built static files from the downloaded edgeone-publish artifact
 * are used - they are produced by the same fetch-frontend bundle as the CF
 * deployment, minus the Cloudflare-only `_headers` file.
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATIC_EXCLUDE = new Set(['cloud-functions', 'edgeone.json', 'package.json']);

/** Probe once inside try/catch instead of existsSync-then-act (no TOCTOU window). */
function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function ensureFrontend(repoRoot, edgeoneRoot, log) {
  const target = path.join(repoRoot, 'frontend');
  if (isFile(path.join(target, 'index.html'))) return;
  if (!edgeoneRoot || !isFile(path.join(edgeoneRoot, 'index.html'))) {
    throw new Error(
      'frontend/ is absent and no edgeone-publish artifact is available to supply the static assets',
    );
  }
  log(`[cf] seeding frontend/ from ${edgeoneRoot}`);
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(edgeoneRoot)) {
    if (STATIC_EXCLUDE.has(entry)) continue;
    cpSync(path.join(edgeoneRoot, entry), path.join(target, entry), { recursive: true });
  }
  if (!isFile(path.join(target, 'index.html'))) {
    throw new Error('seeding frontend/ from the artifact did not produce index.html');
  }
}

export async function startCloudflare({ repoRoot, port, env, edgeoneRoot, log = () => {} }) {
  const wranglerBin = path.join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (!isFile(wranglerBin)) {
    throw new Error(`wrangler is not installed at ${wranglerBin} (run npm ci first)`);
  }
  ensureFrontend(repoRoot, edgeoneRoot, log);

  const stateDir = mkdtempSync(path.join(os.tmpdir(), 'cre-sim-cf-'));
  const devVarsPath = path.join(repoRoot, '.dev.vars');
  let previousDevVars = null;
  try {
    previousDevVars = readFileSync(devVarsPath, 'utf8');
  } catch {
    previousDevVars = null;
  }
  const lines = [];
  for (const [key, value] of Object.entries(env)) {
    const v = String(value);
    if (!/^[A-Z0-9_]+$/.test(key) || /[\r\n]/.test(v)) {
      throw new Error(`invalid .dev.vars entry: ${key}`);
    }
    lines.push(`${key}=${v}`);
  }
  writeFileSync(devVarsPath, `${lines.join('\n')}\n`, 'utf8');

  const childEnv = { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1', FORCE_COLOR: '0' };
  for (const key of Object.keys(env)) delete childEnv[key];

  const args = [
    wranglerBin,
    'dev',
    '--ip',
    '127.0.0.1',
    '--port',
    String(port),
    '--show-interactive-dev-session=false',
    '--persist-to',
    stateDir,
  ];
  log(`[cf] wrangler dev on port ${port}`);
  const child = spawn(process.execPath, args, {
    cwd: repoRoot,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });

  const collect = (chunk) => {
    for (const raw of String(chunk).split(/\r?\n/)) {
      const line = raw.trimEnd();
      if (!line) continue;
      lines.push(line);
      if (lines.length > 600) lines.shift();
    }
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);

  let exited = false;
  let exitInfo = '';
  child.on('exit', (code, signal) => {
    exited = true;
    exitInfo = `exit code=${code} signal=${signal}`;
  });

  const stats = {};
  return {
    url: `http://127.0.0.1:${port}`,
    stats,
    /** Last log lines, for failure diagnostics. */
    logTail(n = 60) {
      return lines.slice(-n).join('\n');
    },
    isAlive() {
      return !exited;
    },
    exitInfo() {
      return exitInfo;
    },
    async stop() {
      if (!exited) {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
          try {
            process.kill(-child.pid, 'SIGTERM');
          } catch {
            child.kill('SIGTERM');
          }
        }
        await new Promise((resolve) => {
          if (exited) return resolve();
          const timer = setTimeout(() => {
            if (!exited && process.platform !== 'win32') {
              try {
                process.kill(-child.pid, 'SIGKILL');
              } catch {
                /* already gone */
              }
            }
            resolve();
          }, 5000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      try {
        rmSync(stateDir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
      try {
        // Restore whatever the developer had locally; delete only what we wrote.
        if (previousDevVars !== null) writeFileSync(devVarsPath, previousDevVars, 'utf8');
        else rmSync(devVarsPath, { force: true });
      } catch {
        /* best effort */
      }
    },
  };
}

/** True when the artifact root holds the built EdgeOne publish directory. */
export function looksLikeEdgeOneRoot(dir) {
  try {
    return (
      statSync(path.join(dir, 'index.html')).isFile() &&
      statSync(path.join(dir, 'cloud-functions', '[[default]].js')).isFile()
    );
  } catch {
    return false;
  }
}
