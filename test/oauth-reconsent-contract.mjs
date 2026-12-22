// Issue #28: revoking an OAuth grant soft-deletes the row while the unique
// index (user_id, client_id) still covers it, so re-consent used to hit a
// unique violation on INSERT. These checks pin the atomic revive path and the
// scope semantics: a revived grant must only carry scopes approved now.
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

const oauth = read('src/services/oauth.ts');
const migration = read('migrations/0002_admin_content.sql');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`ok   ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`FAIL ${name} — ${e.message}`);
  }
}

check('T1 unique index covers soft-deleted grants (non-partial)', () => {
  assert.match(
    migration,
    /CREATE UNIQUE INDEX IF NOT EXISTS oauthgrant_user_id_client_id ON oauth_grants \(user_id, client_id\);/,
  );
  assert.doesNotMatch(migration, /oauthgrant_user_id_client_id[\s\S]{0,120}WHERE deleted_at IS NULL/);
});

check('T2 deleteGrant only soft-deletes the active row', () => {
  const start = oauth.indexOf('async deleteGrant(');
  const end = oauth.indexOf('async listGrants(', start);
  assert.ok(start > 0 && end > start, 'deleteGrant body not found');
  const body = oauth.slice(start, end);
  assert.match(body, /UPDATE oauth_grants SET deleted_at = now\(\), updated_at = now\(\)/);
  assert.match(body, /WHERE user_id = \$\{user\.id\} AND client_id = \$\{app\.id\} AND deleted_at IS NULL/);
  assert.doesNotMatch(body, /deleted_at = NULL/);
});

check('T3 consent upserts on the unique index instead of plain INSERT', () => {
  const start = oauth.indexOf('async consent(');
  const end = oauth.indexOf('const code = randomString(128)', start);
  assert.ok(start > 0 && end > start, 'consent body not found');
  const body = oauth.slice(start, end);
  assert.match(body, /INSERT INTO oauth_grants \(user_id, client_id, scopes\)/);
  assert.match(body, /ON CONFLICT \(user_id, client_id\) DO UPDATE SET/);
  assert.doesNotMatch(body, /\}\s*else\s*\{\s*await this\.sql`INSERT INTO oauth_grants/);
});

check('T4 re-consent clears deleted_at (revives the row)', () => {
  const body = oauth.slice(oauth.indexOf('async consent('), oauth.indexOf('const code = randomString(128)'));
  assert.match(body, /deleted_at = NULL,/);
});

check('T5 active grant keeps merged scopes; revived grant gets only newly approved scopes', () => {
  const body = oauth.slice(oauth.indexOf('async consent('), oauth.indexOf('const code = randomString(128)'));
  assert.match(body, /WHEN oauth_grants\.deleted_at IS NULL THEN \$\{activeScopes\}::jsonb/);
  assert.match(body, /ELSE \$\{freshScopes\}::jsonb/);
  assert.match(body, /activeScopes = JSON\.stringify\([\s\S]{0,160}requestedScopes/);
  assert.match(body, /freshScopes = JSON\.stringify\(requestedScopes\)/);
});

check('T6 revoked grants still cannot authorize token refresh', () => {
  const start = oauth.indexOf('private async grantScopes(');
  const end = oauth.indexOf('async activeRefreshGrant(', start);
  assert.ok(start > 0 && end > start, 'grantScopes / activeRefreshGrant missing');
  const body = oauth.slice(start, end);
  assert.match(body, /deleted_at IS NULL LIMIT 1/);
  assert.match(oauth, /if \(granted === null\) return null/);
});

check('T7 token exchange only touches active grants', () => {
  const m = /UPDATE oauth_grants SET last_used_at = now\(\), updated_at = now\(\)\s*WHERE user_id = \$\{user\.id\} AND client_id = \$\{app\.id\} AND deleted_at IS NULL/.exec(oauth);
  assert.ok(m, 'last_used_at UPDATE must be scoped to deleted_at IS NULL');
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
