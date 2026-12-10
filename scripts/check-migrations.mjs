// CI 校验：migrations/ 文件、provision.ts 注册清单、自举 marker 三者一致。
//
// 仓库已有多次「漏注册、漏 bump」事故：新增 SQL 没进 MIGRATIONS → 自举建不出表；
// 非 SQL 数据补丁改了但 PATCH_VERSION 没变 → 存量库永远不重放。这里把这类错误
// 变成 CI 红灯，而不是运行时才发现。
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
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed += 1;
};
check('所有迁移文件都已注册', missing.length === 0, missing.join(', '));
check('注册清单没有不存在的文件', stale.length === 0, stale.join(', '));
check('注册清单没有重复项', dup.length === 0, dup.join(', '));
check('注册顺序与文件名一致', registered.join(',') === files.join(','), `${registered.length}/${files.length}`);
check('自举 marker 有版本号', !!marker && Number(marker) >= 25, String(marker));
check('数据补丁有版本号', patchVersion !== undefined, String(patchVersion));

// ---------------------------------------------------------------------------
// 与基线对比：改了迁移/自举逻辑却没 bump marker，上面的检查看不出来
// （它只能证明「版本号 >= 25」，不能证明「这次变更 bump 了」）。
//
// CI 用 `--base <ref>` 传入基线（PR 传 base 分支，push 传上一个提交）。判定：
// 只要 migrations/*.sql 的内容或注册清单与基线不同，marker 就必须也不同。
// 反过来不管 —— 只 bump 不改是允许的（重放数据补丁）。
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
    console.log(`skip 基线对比（${baseRef} 不可用，例如浅克隆）`);
  } else {
    const baseRegistered = [...baseProvision.matchAll(/\['(\d{4}_[^']+\.sql)',\s*m\d+\]/g)].map((m) => m[1]);
    const baseMarker = /BOOTSTRAP_FLAG = 'bootstrap:done:v(\d+)'/.exec(baseProvision)?.[1];
    const basePatch = /const PATCH_VERSION = '([^']+)'/.exec(baseProvision)?.[1];

    // 迁移文件内容哈希（新增/修改/删除都算变更）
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
        '迁移/补丁有变更时自举 marker 已 bump',
        markerChanged,
        `base v${baseMarker} → 当前 v${marker}（改动：${[
          sqlChanged ? 'SQL' : '',
          registryChanged ? '注册清单' : '',
          patchChanged ? 'PATCH_VERSION' : '',
        ].filter(Boolean).join('/')}）`,
      );
    } else {
      console.log('ok   迁移与补丁无变更，无需 bump marker');
    }
  }
}

if (failed > 0) process.exit(1);
console.log(`migration contract ok: ${files.length} migrations`);
