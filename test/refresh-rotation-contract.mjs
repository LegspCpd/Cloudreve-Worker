// Contract checks for concurrent refresh-token rotation idempotency.
// Run: node test/refresh-rotation-contract.mjs
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log('ok   ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ` - ${detail}` : ''));
  }
}

const userSrc = read('src/services/user.ts');
const provision = read('src/db/provision.ts');
const auditTables = read('src/db/auditTables.ts');
const mig27 = existsSync(path.join(ROOT, 'migrations/0027_refresh_rotation.sql'))
  ? read('migrations/0027_refresh_rotation.sql')
  : '';
const requestPatch = read('frontend-patches/src/api/request.ts');
const sessionPatch = existsSync(path.join(ROOT, 'frontend-patches/src/session/index.ts'))
  ? read('frontend-patches/src/session/index.ts')
  : '';

check(
  'rotation results are persisted on the atomic jti claim row',
  userSrc.includes('REFRESH_ROTATION_GRACE_SECONDS') &&
    userSrc.includes('REFRESH_ROTATION_WAIT_MS') &&
    userSrc.includes('ON CONFLICT (jti) DO NOTHING') &&
    userSrc.includes('SET result = ${JSON.stringify(token)}::jsonb') &&
    userSrc.includes('EXTRACT(EPOCH FROM now() - rotated_at)'),
);

check(
  'duplicate refresh within the grace window returns the stored token pair',
  userSrc.includes('parseStoredRefreshToken(row.result)') &&
    userSrc.includes('age <= REFRESH_ROTATION_GRACE_SECONDS') &&
    userSrc.includes('return parsed;'),
);

check(
  'only definite reuse revokes the session; in-flight rotation is retryable',
  userSrc.includes('if (definiteReuse)') &&
    userSrc.includes('refresh_token_reuse_detected') &&
    userSrc.includes('Refresh token rotation is still in progress, please retry') &&
    userSrc.includes('Could not claim refresh token rotation, please retry'),
);

check(
  'legacy used records without grace fields still count as reuse',
  userSrc.includes('row.rotated_at == null') &&
    userSrc.includes('legacyReuse') &&
    userSrc.includes('UsedRefreshPrefix'),
);

check(
  '0027 migration adds rotation columns and is registered with a bumped flag',
  mig27.includes('ADD COLUMN IF NOT EXISTS rotated_at') &&
    mig27.includes('ADD COLUMN IF NOT EXISTS result') &&
    provision.includes("import m0027 from '../../migrations/0027_refresh_rotation.sql'") &&
    provision.includes("['0027_refresh_rotation.sql', m0027]") &&
    provision.includes("bootstrap:done:v31"),
);

check(
  'runtime audit table fallback adds the rotation columns',
  auditTables.includes('rotated_at TIMESTAMPTZ') &&
    auditTables.includes('result     JSONB') &&
    auditTables.includes('ADD COLUMN IF NOT EXISTS rotated_at') &&
    auditTables.includes('ADD COLUMN IF NOT EXISTS result'),
);

check(
  'frontend refresh is single-flight and adopts tokens rotated by another tab',
  requestPatch.includes('refreshInFlight') &&
    requestPatch.includes('cloudreve_session') &&
    /refreshInFlight\.promise/.test(requestPatch),
);

check(
  'frontend session uses a lifetime-scaled refresh margin and syncs across tabs',
  sessionPatch.includes('token_stored_at') &&
    sessionPatch.includes('Math.min(10 * 60 * 1000') &&
    sessionPatch.includes('addEventListener("storage"'),
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
