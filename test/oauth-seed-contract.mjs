// 内置 OAuth 客户端（Cloudreve Web / Desktop）的授权契约。
//
// 踩过的坑：种子把 redirect_uris 写成 []、props 写成 {}，而授权接口的分支是
//   白名单非空 → 精确匹配
//   否则 auto_provisioned → 只校验 scheme
//   两者都不是 → 直接拒（This client has no registered redirect URI）
// 于是官方桌面端点「用 Cloudreve 登录」时被硬拒，看起来像「网盘坏了」。
//
// 这里钉住三件事：种子带标记、存量库有幂等修复、危险 scheme 仍然拦得住。
// 纯源码文本断言，零外部依赖。
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log(`ok   ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const provision = read('src/db/provision.ts');
const oauth = read('src/services/oauth.ts');

// —— 种子 ——
check(
  'T1 种子客户端带 auto_provisioned',
  /'{"auto_provisioned": true}'::jsonb,\s*true/.test(provision),
);
check(
  'T2 种子仍保留两个内置客户端的固定 guid',
  provision.includes('c54e1b95-4f30-4b57-9e2a-3d9ff1b11c0e') &&
    provision.includes('8a3f9d6c-2b14-4a7e-b6c5-1e0d7f4a92b3'),
);
check(
  'T3 种子仍是 ON CONFLICT DO NOTHING（不覆盖管理员改过的行）',
  /INSERT INTO oauth_clients[\s\S]{0,600}?ON CONFLICT \(guid\) DO NOTHING/.test(provision),
);

// —— 存量库 ——
check(
  'T4 存量行有幂等修复（只补没白名单、没标记的）',
  /UPDATE oauth_clients[\s\S]{0,400}?props->>'auto_provisioned' IS NULL/.test(provision) &&
    /jsonb_array_length\(redirect_uris\) = 0/.test(provision),
);
check(
  'T5 自举标记已 bump（否则老库不会重放种子与修复）',
  /BOOTSTRAP_FLAG = 'bootstrap:done:v(29|[3-9]\d)'/.test(provision),
);

// —— 授权分支 ——
check(
  'T6 有白名单时精确匹配',
  /app\.redirect_uris\.length > 0[\s\S]{0,200}?redirectURIMatches/.test(oauth),
);
check(
  'T7 无白名单且 auto_provisioned 时走 scheme 校验',
  /else if \(app\.props\.auto_provisioned\)[\s\S]{0,200}?assertSafeRedirectUri/.test(oauth),
);
check(
  'T8 两者都没有仍直接拒绝（不能退回「不校验」）',
  oauth.includes('no registered redirect URI'),
);

// —— scheme 闸门 ——
check(
  'T9 拒绝协议相对 //host 与反斜杠/控制字符绕过',
  /uri\.startsWith\('\/\/'\)/.test(oauth) &&
    /const sentinel = 'https:\/\/redirect\.invalid'/.test(oauth) &&
    /new URL\(uri,\s*sentinel\)/.test(oauth) &&
    /relative\.origin !== sentinel/.test(oauth),
);
check(
  'T10 明文 http 只允许 loopback',
  /Plaintext http redirect URI is not allowed/.test(oauth),
);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
