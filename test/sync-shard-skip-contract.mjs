// 分域部署下主备同步的跳过契约。
//
// 背景：配了 AUDIT_DB / METADATA_DB 时，domainBootstrap 搬完存量会执行
// `DELETE FROM audit_logs` / `DELETE FROM metadata` 清空主库侧。此后再做
// 「读主库 → TRUNCATE 备库 → 灌入」的同步，就是拿空表把备库存量冲掉，
// 而且报告里显示「0 行」看起来一切正常。
//
// 跑法：npm run test:sync-shard-skip
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
const codeOnly = (s) =>
  s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const rep = readFileSync(path.join(ROOT, 'src/db/replicate.ts'), 'utf8');
const code = codeOnly(rep);

// 1) 引入了分域 URL 判断
check('引入 auditDomainUrl 与 metadataDomainUrl',
  /auditDomainUrl/.test(code) && /metadataDomainUrl/.test(code));

// 2) 分域表被加入跳过集合
check('构造 shardedTables', /const shardedTables = new Set<string>\(\)/.test(code));
check('配了 AUDIT_DB 则跳过 audit_logs',
  /if \(auditDomainUrl\(env\)\) shardedTables\.add\('audit_logs'\)/.test(code));
check('配了 METADATA_DB 则跳过 metadata',
  /if \(metadataDomainUrl\(env\)\) shardedTables\.add\('metadata'\)/.test(code));
check('分域表并入 skipSet', /for \(const t of shardedTables\) skipSet\.add\(t\)/.test(code));

// 3) 跳过发生在同步之前（否则已经 TRUNCATE 过了）
{
  const skipAt = code.indexOf('if (skipSet.has(table))');
  const syncAt = code.indexOf('await copySelection(primary, backupSql, selected)');
  check('跳过判断在同步之前', skipAt >= 0 && syncAt > skipAt, 'skip@' + skipAt + ' sync@' + syncAt);
  check('清理只覆盖已选表', code.includes('TRUNCATE TABLE') && code.includes(' RESTRICT') &&
    !/TRUNCATE TABLE[^\n]+CASCADE/.test(code));
  check('直接拉取同样核对源库和目标库', code.includes('sameSqlTarget(from, to)') &&
    code.includes('return copySelection(primary, target,'));
}

// 4) 日志要区分「分域跳过」与「按配置跳过」
{
  const i = code.indexOf('if (skipSet.has(table))');
  const block = i < 0 ? '' : code.slice(i, i + 400);
  check('分域跳过有单独文案', /已分域/.test(block));
  check('保留按配置跳过的文案', /按配置跳过/.test(block));
}

// 5) 未分域时行为不变（不会误跳过）
{
  // shardedTables 只在对应 URL 存在时才 add，没有无条件 add
  const adds = [...code.matchAll(/shardedTables\.add\('([a-z_]+)'\)/g)].map((m) => m[1]);
  check('只有条件式 add（无无条件跳过）', adds.length === 2, 'adds=' + JSON.stringify(adds));
}

// 6) 事实前提：domainBootstrap 确实会清空主库侧（否则这个修复无意义）
{
  const db = readFileSync(path.join(ROOT, 'src/db/domainBootstrap.ts'), 'utf8');
  check('只对审计和元数据表执行搬迁', db.includes("domain === 'audit' ? 'audit_logs' : 'metadata'"));
  check('主库在写锁内核对数据版本后才清理', db.includes('await primary.transaction([') &&
    db.includes('LOCK TABLE ${name} IN SHARE ROW EXCLUSIVE MODE') &&
    db.includes('DELETE FROM ${name} WHERE (SELECT ok FROM verified)'));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
