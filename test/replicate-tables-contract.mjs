// 主库→备库同步清单的完整性契约。
//
// 背景：`verifyTables()` 只在 TABLES **清单范围之内**比对主备库有没有表 ——
// 清单本身漏了表，它无从发现。而漏掉的表在故障切到备库时数据等于凭空消失，
// 且没有任何报错。所以「清单 == 迁移建的全部业务表」必须由测试盯着。
//
// 跑法：npm run test:replicate-tables
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

// 1) 从迁移文件收集所有 CREATE TABLE 的表名
const migDir = path.join(ROOT, 'migrations');
const created = new Set();
// 必须先剥掉 SQL 注释行：迁移文件的说明文字里会写「原先只在 provision.ts 里用
// CREATE TABLE IF NOT EXISTS 建」这类描述，直接扫原文会把注释里的词当成建表
// 语句（本次就因此误报出一个名为 if 的"表"）。
const stripSqlComments = (s) =>
  s
    .split('\n')
    .map((line) => {
      const i = line.indexOf('--');
      return i >= 0 ? line.slice(0, i) : line;
    })
    .join('\n');
for (const f of readdirSync(migDir).filter((n) => n.endsWith('.sql'))) {
  const text = stripSqlComments(readFileSync(path.join(migDir, f), 'utf8'));
  for (const m of text.matchAll(/CREATE TABLE(?:\s+IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)/gi)) {
    created.add(m[1].toLowerCase());
  }
}
check('从迁移里读到表定义', created.size > 20, 'found ' + created.size);

// 2) 解析 replicate.ts 的 TABLES 清单
const repSrc = readFileSync(path.join(ROOT, 'src/db/replicate.ts'), 'utf8');
const arrStart = repSrc.indexOf('const TABLES = [');
const arrEnd = repSrc.indexOf('] as const;', arrStart);
check('找到 TABLES 清单', arrStart >= 0 && arrEnd > arrStart);
const arrBody = repSrc.slice(arrStart, arrEnd);
const listed = new Set([...arrBody.matchAll(/'([a-z_][a-z0-9_]*)'/g)].map((m) => m[1]));
check('清单里解析出表名', listed.size > 20, 'found ' + listed.size);

// 3) 明确「不需要同步」的表，并给出理由（每一张都要能说清）
const INTENTIONALLY_SKIPPED = {
  // 实例级瞬时状态：同步过去没有意义，甚至会互相干扰
  cron_leases: '租约按实例持有，同步会抢占别处的 cron',
  rate_limits: '窗口很短的计数，同步只会让限速短时失准',
  // KV 兜底表：键值语义，内容随部署环境而异（含自举标记/会话）
  key_values: 'KV 兜底存储，内容与具体部署环境绑定',
  // S14：上传会话的分片进度。进行中的上传本来就是断点续传语义，
  // 切换后丢进度 = 那一片重传一次；同步进行中的临时状态得不偿失。
  upload_session_chunks: '上传分片进度，会话过期后由 cron 清理',
  // S27：refresh 已用 jti。生命周期 ≤ refresh TTL；切换窗口内丢失只会让
  // 同一 jti 多成功一次（旧 KV 时代同语义），不值得常备同步。
  used_refresh_tokens: 'refresh token 已用标记，短生命周期',
};

// 4) 逐个比对
const missing = [];
for (const t of created) {
  if (listed.has(t)) continue;
  if (Object.prototype.hasOwnProperty.call(INTENTIONALLY_SKIPPED, t)) continue;
  missing.push(t);
}
check(
  '所有迁移里的表要么在同步清单里、要么有豁免理由',
  missing.length === 0,
  '未同步且未豁免：' + missing.sort().join(', '),
);

// 5) 清单不能引用不存在的表（拼错表名等于白同步一次）
{
  const ghosts = [...listed].filter((t) => !created.has(t));
  check('清单里没有不存在的表', ghosts.length === 0, ghosts.join(', '));
}

// 6) 关键业务表必须真的在清单里（回归护栏，防止将来又被删掉）
for (const t of [
  'share_reports',
  'user_social_bindings',
  'payment_grants',
  'archive_entries',
  'site_state',
  'schema_migrations',
]) {
  check('关键表在同步清单里：' + t, listed.has(t));
}

// 7) 豁免项本身必须是真实存在的表（防止豁免表名的拼写漂移）
{
  const ghostSkip = Object.keys(INTENTIONALLY_SKIPPED).filter((t) => !created.has(t));
  check('豁免表名都真实存在', ghostSkip.length === 0, ghostSkip.join(', '));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
