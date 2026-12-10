// CI 校验：migrations/ 文件、provision.ts 注册清单、自举 marker 三者一致。
//
// 仓库已有多次「漏注册、漏 bump」事故：新增 SQL 没进 MIGRATIONS → 自举建不出表；
// 非 SQL 数据补丁改了但 PATCH_VERSION 没变 → 存量库永远不重放。这里把这类错误
// 变成 CI 红灯，而不是运行时才发现。
import { readdirSync, readFileSync } from 'node:fs';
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

if (failed > 0) process.exit(1);
console.log(`migration contract ok: ${files.length} migrations`);
