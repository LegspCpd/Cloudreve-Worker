// CI check: migrations/ files, the provision.ts registry and the bootstrap
// marker must stay consistent.
//
// This repo has had repeated "forgot to register / forgot to bump" incidents:
// a new SQL file missing from MIGRATIONS means bootstrap creates no table; a
// changed non-SQL data patch with an unchanged PATCH_VERSION means existing
// databases never replay it. This turns those into a red CI run instead of a
// runtime surprise.
import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files = readdirSync(path.join(ROOT, 'migrations'))
  .filter((f) => f.endsWith('.sql'))
  .sort();
const provision = readFileSync(path.join(ROOT, 'src/db/provision.ts'), 'utf8');

const registered = [...provision.matchAll(/\['(\d{4}_[^']+\.sql)',\s*m\d+\]/g)].map((m) => m[1]);
const missing = files.filter((f) => !registered.includes(f));
const stale = registered.filter((f) => !files.includes(f));
const dup = registered.filter((f, i) => registered.indexOf(f) !== i);
const marker = /BOOTSTRAP_FLAG = 'bootstrap:done:v(\d+)'/.exec(provision)?.[1];
const patchVersion = /const PATCH_VERSION = '([^']+)'/.exec(provision)?.[1];

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`);
  if (!ok) failed += 1;
};
check('every migration file is registered', missing.length === 0, missing.join(', '));
check('registry contains no missing files', stale.length === 0, stale.join(', '));
check('registry has no duplicates', dup.length === 0, dup.join(', '));
check('registration order matches filenames', registered.join(',') === files.join(','), `${registered.length}/${files.length}`);
check('bootstrap marker has a version', !!marker && Number(marker) >= 25, String(marker));
check('data patch has a version', patchVersion !== undefined, String(patchVersion));

// ---------------------------------------------------------------------------
// Compare against a baseline: the checks above only prove "version >= 25",
// not "this change bumped the marker".
//
// CI passes `--base <ref>` (base branch for PRs, previous commit for pushes).
// Rule: if migrations/*.sql content or the registry differs from the baseline,
// the marker must differ too. The reverse is allowed - bumping without SQL
// changes is fine (replaying a data patch).
// ---------------------------------------------------------------------------
function gitShow(ref, file) {
  try {
    return execFileSync('git', ['show', `${ref}:${file}`], { cwd: ROOT, encoding: 'utf8' });
  } catch {
    return null;
  }
}

const baseArg = process.argv.indexOf('--base');
const baseRef = baseArg >= 0 ? process.argv[baseArg + 1] : null;
if (baseRef) {
  const baseProvision = gitShow(baseRef, 'src/db/provision.ts');
  if (baseProvision === null) {
    console.log(`skip baseline comparison (${baseRef} unavailable, e.g. shallow clone)`);
  } else {
    const baseRegistered = [...baseProvision.matchAll(/\['(\d{4}_[^']+\.sql)',\s*m\d+\]/g)].map((m) => m[1]);
    const baseMarker = /BOOTSTRAP_FLAG = 'bootstrap:done:v(\d+)'/.exec(baseProvision)?.[1];
    const basePatch = /const PATCH_VERSION = '([^']+)'/.exec(baseProvision)?.[1];

    // Content hashes of migration files (add/modify/delete all count).
    const hashOf = (names) =>
      createHash('sha256')
        .update(names.map((n) => n + ':' + createHash('sha256').update(readFileSync(path.join(ROOT, 'migrations', n))).digest('hex')).join('|'))
        .digest('hex');
    let baseFiles = [];
    try {
      baseFiles = execFileSync('git', ['ls-tree', '--name-only', `${baseRef}:migrations`], {
        cwd: ROOT,
        encoding: 'utf8',
      })
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.endsWith('.sql'));
    } catch {
      baseFiles = [];
    }
    const baseHashes = {};
    for (const f of baseFiles) baseHashes[f] = gitShow(baseRef, `migrations/${f}`) ?? '';
    const hashOfBase = createHash('sha256')
      .update(
        Object.keys(baseHashes)
          .sort()
          .map((n) => n + ':' + createHash('sha256').update(baseHashes[n]).digest('hex'))
          .join('|'),
      )
      .digest('hex');

    const sqlChanged = hashOf(files) !== hashOfBase;
    const registryChanged = registered.join(',') !== baseRegistered.join(',');
    const patchChanged = patchVersion !== basePatch;
    const markerChanged = marker !== baseMarker;

    if (sqlChanged || registryChanged || patchChanged) {
      check(
        'bootstrap marker bumped when migrations/patch changed',
        markerChanged,
        `base v${baseMarker} -> current v${marker} (changed: ${[
          sqlChanged ? 'SQL' : '',
          registryChanged ? 'registry' : '',
          patchChanged ? 'PATCH_VERSION' : '',
        ].filter(Boolean).join('/')})`,
      );
    } else {
      console.log('ok   no migration or patch changes, no marker bump required');
    }
  }
}

if (failed > 0) process.exit(1);
console.log(`migration contract ok: ${files.length} migrations`);
