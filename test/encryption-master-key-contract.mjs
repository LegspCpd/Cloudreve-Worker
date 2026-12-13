// 加密主密钥治理的契约测试（审计清单 #12/#21/#28）。
//
// 风险：ENCRYPTION_MASTER_KEY 未配置时主密钥回落为站点 secret_key 派生
// （encCrypto.ts:30）—— 数据库泄露 = 文件密钥材料泄露，两者解耦是唯一
// 有效的缓解。Workers 没有「拒绝启动」，治理形态是：
//   1. env 层暴露 ENCRYPTION_MASTER_KEY / _PREVIOUS（轮换双密钥过渡）；
//   2. 管理端 GET /admin/system/prodCheck 把「回落」如实上报为 warn；
//   3. 轮换脚本 db:rotate-key + PREVIOUS 双读机制。
// 跑法：node test/encryption-master-key-contract.mjs
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
// Windows 检出是 CRLF，跨行断言前统一归一。
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
};

const envDecl = read('src/env.ts');
const encCrypto = read('src/lib/encCrypto.ts');
const adminContent = read('src/routes/admin-content.ts');

check('env 声明 ENCRYPTION_MASTER_KEY（可选配置，非 secret 回落）',
  envDecl.includes('ENCRYPTION_MASTER_KEY?: string;'));
check('env 声明轮换过渡密钥 ENCRYPTION_MASTER_KEY_PREVIOUS',
  envDecl.includes('ENCRYPTION_MASTER_KEY_PREVIOUS?: string;'));
check('主密钥解析优先独立 env、回落 secret_key',
  encCrypto.includes('env.ENCRYPTION_MASTER_KEY?.trim() || fallbackSecret'));
check('回落语义有文档注释（风险与轮换指引）',
  /主密钥必须长期固定|rotate-master-key|docs\/key-rotation/.test(encCrypto + envDecl));
check('prodCheck 把主密钥回落如实上报为 warn（治理形态）',
  adminContent.includes("'encryption_master_key'") &&
  adminContent.includes('ENCRYPTION_MASTER_KEY') &&
  /push\('encryption_master_key',[^\n]*'warn'/.test(adminContent));
check('prodCheck 的回落提示带轮换指引',
  adminContent.includes('docs/key-rotation.md'));
check('轮换脚本存在', (() => {
  try {
    readFileSync(path.join(ROOT, 'scripts/rotate-master-key.mjs'));
    return true;
  } catch {
    return false;
  }
})());
check('package.json 暴露 db:rotate-key',
  read('package.json').includes('"db:rotate-key"'));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
