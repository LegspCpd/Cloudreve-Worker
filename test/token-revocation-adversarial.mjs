// Adversarial checks for access-token revocation and password-generation
// invalidation. Executes the production JWTService / isSessionActive and
// UserRepo.updatePassword (bundled from src, driven on PGlite = real Postgres),
// not a hand-written copy of the logic.
//
// The historical bug this pins: logout wrote jwt_revoke_<root_token_id> and
// password changes advanced state_hash, but only *refresh* checked them.
// An already-issued access token stayed valid for access_token_ttl (1h default)
// after logout, password reset, or admin password reset.
//
// 跑法：node test/token-revocation-adversarial.mjs
import { PGlite } from '@electric-sql/pglite';
import { makeSql } from '../scripts/fixtures/pglite-sql.mjs';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = path.join(ROOT, '.tmpbuild', 'tokenadv', 'prod.mjs');
mkdirSync(path.dirname(bundlePath), { recursive: true });
await build({
  stdin: {
    contents: `
      export * from './src/lib/jwt';
      export * from './src/db/repo';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  packages: 'external',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { JWTService, isSessionActive, UserRepo } = await import(pathToFileURL(bundlePath).href);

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
const sql = makeSql(db);
await db.exec(
  ['0001_init'].map((name) => readFileSync(path.join(ROOT, 'migrations', name + '.sql'), 'utf8')).join('\n'),
);
await db.query("INSERT INTO groups (id, name) VALUES (1, 'g')");
await db.query(
  `INSERT INTO users (id, email, nick, group_users, settings, storage)
   VALUES (1, 'u@example.invalid', 'u', 1,
     '{"credit":42,"quota_packs":[{"size":1024}]}'::jsonb, 0)`,
);

const users = new UserRepo(sql);
const jwt = new JWTService('test-secret-not-used-in-prod');
const stateHash = new Uint8Array(32).fill(7);

// 1. Both token types carry the session bindings.
const pairA = await jwt.issue({
  subject: 'user-1', stateHash, accessTTLSeconds: 3600, refreshTTLSeconds: 86400, sessionVersion: '0',
});
const pairB = await jwt.issue({
  subject: 'user-1', stateHash, accessTTLSeconds: 3600, refreshTTLSeconds: 86400, sessionVersion: '0',
});
const aAccess = await jwt.verify(pairA.access_token);
const aRefresh = await jwt.verify(pairA.refresh_token);
const bAccess = await jwt.verify(pairB.access_token);
check('access token carries root_token_id', typeof aAccess.root_token_id === 'string' && aAccess.root_token_id.length > 0);
check('access token carries session_version', aAccess.session_version === '0');
check('refresh token carries session_version', aRefresh.session_version === '0');
check('two logins get distinct root_token_id', aAccess.root_token_id !== bAccess.root_token_id);
check('normal session is active', isSessionActive(aAccess, '0', false));

// 2. Logout revokes both access and refresh of that session only.
check('logout revokes access token', !isSessionActive(aAccess, '0', true));
check('logout revokes refresh token', !isSessionActive(aRefresh, '0', true));
check('other session of the same user stays active', isSessionActive(bAccess, '0', false));

// 3. Legacy tokens without bindings are rejected (no bypass hole).
const legacy = {
  token_type: 'access', sub: 'user-1', nbf: 0, exp: Math.floor(Date.now() / 1000) + 3600,
};
check('legacy access token without bindings is rejected', !isSessionActive(legacy, '0', false));
check('token missing session_version is rejected', !isSessionActive({ ...aAccess, session_version: undefined }, '0', false));
check('token missing root_token_id is rejected', !isSessionActive({ ...aAccess, root_token_id: undefined }, '0', false));
check('wrong session_version is rejected', !isSessionActive(aAccess, '999', false));

// 4. Real UserRepo.updatePassword advances session_version atomically
//    without clobbering concurrent JSONB writers.
const version = await users.updatePassword(1, 'new-digest');
const row = (await db.query('SELECT settings FROM users WHERE id = 1')).rows[0];
const settings = row.settings;
check('updatePassword returns a fresh session_version', typeof version === 'string' && version.length > 0 && version !== '0');
check('session_version persisted in user settings', settings.session_version === version);
check('concurrent credit preserved', Number(settings.credit) === 42);
check('concurrent quota_packs preserved', Array.isArray(settings.quota_packs) && settings.quota_packs.length === 1);
check('old access token invalidated by password change', !isSessionActive(aAccess, settings.session_version, false));
check('old refresh token invalidated by password change', !isSessionActive(aRefresh, settings.session_version, false));

// 5. A token issued after the password change works, until that session logs out.
const pairC = await jwt.issue({
  subject: 'user-1', stateHash, accessTTLSeconds: 3600, refreshTTLSeconds: 86400, sessionVersion: version,
});
const cAccess = await jwt.verify(pairC.access_token);
check('post-change token is active', isSessionActive(cAccess, settings.session_version, false));
check('post-change token is revoked on logout', !isSessionActive(cAccess, settings.session_version, true));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
