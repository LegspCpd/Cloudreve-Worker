// Adversarial test for cross-colo invalidation (the 60s CF KV eventual-
// consistency window). Executes the *production* src/lib/sessionState.ts with
// only the IO boundaries substituted: PGlite (real Postgres) for the DB,
// in-memory KV, and two isolated colo Cache API mocks representing two CF colos.
//
// 跑法：node test/session-state-adversarial.mjs
import { PGlite } from '@electric-sql/pglite';
import { makeSql } from '../scripts/fixtures/pglite-sql.mjs';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = path.join(ROOT, '.tmpbuild', 'sessionadv', 'state.mjs');
mkdirSync(path.dirname(bundlePath), { recursive: true });

const ioStub = {
  name: 'io-stub',
  setup(b) {
    b.onResolve({ filter: /^\.\.\/db$/ }, () => ({ path: 'stub-db', namespace: 'stub' }));
    b.onLoad({ filter: /^stub-db$/, namespace: 'stub' }, () => ({
      contents: 'export const getSql = () => globalThis.__sessionTestDb;',
      loader: 'js',
    }));
    b.onResolve({ filter: /^\.\/kvRouter$/ }, () => ({ path: 'stub-kv', namespace: 'stub' }));
    b.onLoad({ filter: /^stub-kv$/, namespace: 'stub' }, () => ({
      contents: 'export const kvFor = () => globalThis.__sessionTestKv;',
      loader: 'js',
    }));
  },
};
await build({
  stdin: {
    contents: "export * from './src/lib/sessionState';",
    resolveDir: ROOT,
    loader: 'ts',
  },
  plugins: [ioStub],
  packages: 'external',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { readAuthState, writeAuthState, AUTH_STATE_COLO_TTL_S } = await import(
  pathToFileURL(bundlePath).href
);

let passed = 0;
let failed = 0;
const check = (label, ok, detail) => {
  if (ok) {
    passed += 1;
    console.log('ok   ' + label);
  } else {
    failed += 1;
    console.log('FAIL ' + label + (detail ? ' :: ' + detail : ''));
  }
};

const db = new PGlite();
await db.exec(readFileSync(path.join(ROOT, 'migrations', '0018_key_values.sql'), 'utf8'));
globalThis.__sessionTestDb = makeSql(db);
const kvMap = new Map();
let kvPuts = 0;
globalThis.__sessionTestKv = {
  async get(key) {
    const e = kvMap.get(key);
    if (!e || (e.expiresAt && e.expiresAt < Date.now())) return null;
    return e.value;
  },
  async put(key, value, opts) {
    kvPuts += 1;
    kvMap.set(key, {
      value,
      expiresAt: opts?.expirationTtl ? Date.now() + opts.expirationTtl * 1000 : null,
    });
  },
  async delete(key) {
    kvMap.delete(key);
  },
};

/** Minimal Cache API mock for one colo, supporting logical X-Cola-At freshness. */
function makeColoCache() {
  const store = new Map();
  return {
    async match(req) {
      const hit = store.get(req.url);
      if (!hit) return undefined;
      return hit.clone();
    },
    async put(req, res) {
      store.set(req.url, res.clone());
    },
    async delete(req) {
      return store.delete(req.url);
    },
    /** Age every cached entry by ms to emulate a colo whose TTL has elapsed. */
    ageBy(ms) {
      for (const [url, res] of store) {
        const at = Number(res.headers.get('X-Cola-At') ?? '0');
        const headers = new Headers(res.headers);
        headers.set('X-Cola-At', String(at - ms));
        store.set(url, new Response(res.body, { status: res.status, headers }));
      }
    },
    get size() {
      return store.size;
    },
  };
}

const coloA = makeColoCache();
const coloB = makeColoCache();
const useColo = (cache) => {
  globalThis.caches = { default: cache };
};
const env = { STRICT_REVOCATION: undefined };

const REVOKE_KEY = 'jwt_revoke:root-session-1';
const VER_KEY = 'auth:ver:42';

// 1. Cold read in colo A and colo B populates both with "absent".
useColo(coloA);
check('cold read in colo A is null', (await readAuthState(env, [REVOKE_KEY]))[REVOKE_KEY] === null);
useColo(coloB);
check('cold read in colo B is null', (await readAuthState(env, [REVOKE_KEY]))[REVOKE_KEY] === null);
check('both colos cached the authoritative key', coloA.size === 1 && coloB.size === 1);

// 2. Logout writes the authoritative state from colo A.
useColo(coloA);
await writeAuthState(env, [{ key: REVOKE_KEY, value: '1', ttlSec: 3600 }]);
check('writing colo immediately sees the revoke (0 window)',
  (await readAuthState(env, [REVOKE_KEY]))[REVOKE_KEY] === '1');
check('write also populated the legacy session KV', kvPuts >= 1 && (await globalThis.__sessionTestKv.get(REVOKE_KEY)) === '1');

// 3. Other colo has a stale cache entry: bounded by AUTH_STATE_COLO_TTL_S, not 60s.
useColo(coloB);
check('cross-colo window is bounded by 2s cache TTL, not KV 60s', AUTH_STATE_COLO_TTL_S === 2);
check('stale colo B still sees old value inside the 2s window',
  (await readAuthState(env, [REVOKE_KEY]))[REVOKE_KEY] === null);
coloB.ageBy((AUTH_STATE_COLO_TTL_S + 1) * 1000);
check('after 2s colo B reads the strong-consistency DB value',
  (await readAuthState(env, [REVOKE_KEY]))[REVOKE_KEY] === '1');

// 4. STRICT_REVOCATION=1 skips coloCache entirely -> true 0s cross-colo window.
useColo(coloB);
await writeAuthState(env, [{ key: VER_KEY, value: 'v0' }]);
useColo(coloB);
check('colo B read v0', (await readAuthState(env, [VER_KEY]))[VER_KEY] === 'v0');
useColo(coloA);
await writeAuthState(env, [{ key: VER_KEY, value: 'v1' }]);
useColo(coloB);
check('default mode: other colo sees stale v0 within 2s',
  (await readAuthState(env, [VER_KEY]))[VER_KEY] === 'v0');
check('STRICT mode: other colo sees v1 immediately (0s window)',
  (await readAuthState({ STRICT_REVOCATION: '1' }, [VER_KEY]))[VER_KEY] === 'v1');

// 5. DB outage falls back to KV without crashing.
const realSql = globalThis.__sessionTestDb;
globalThis.__sessionTestDb = Object.assign(() => { throw new Error('db down'); }, {
  transaction: () => { throw new Error('db down'); },
});
check('DB outage falls back to KV read',
  (await readAuthState(env, [REVOKE_KEY]))[REVOKE_KEY] === '1');
globalThis.__sessionTestDb = realSql;

// 6. TTL expiry is honored by Postgres authority even if KV still holds the value.
await writeAuthState(env, [{ key: 'auth:ver:short', value: 'v-short', ttlSec: 1 }]);
// KV 里另留一份无 TTL 的同名值：即使 KV 仍持有旧值，权威过期也必须失效。
await globalThis.__sessionTestKv.put('auth:ver:short', 'v-short');
check('short-TTL authority readable immediately',
  (await readAuthState({ STRICT_REVOCATION: '1' }, ['auth:ver:short']))['auth:ver:short'] === 'v-short');
await new Promise((r) => setTimeout(r, 1100));
check('expired authority disappears from DB even though KV retains it',
  (await readAuthState({ STRICT_REVOCATION: '1' }, ['auth:ver:short']))['auth:ver:short'] === null &&
  (await globalThis.__sessionTestKv.get('auth:ver:short')) === 'v-short');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
