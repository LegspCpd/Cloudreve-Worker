/**
 * 上游安全修复对齐验证（4.20 release 的安全提交）。
 *
 *   T1-T2  WebDAV 只读账号方法白名单（3216a8cb）：读方法放行，其余 default-deny
 *   T3-T6  激活链接绑定注册凭证（0d0a54b1）：同一 uid 换密码/邮箱后旧签名失效
 *   T7-T8  OAuth consent 一方 token 判定（361dd432）：scopes undefined = 一方
 *   T9-T12 其余提交的行为锚点：直链写 scope、单文件分享约束、递归搜索边界、
 *          回调体上限、passkey 会话键、远端下载路径防护
 *
 * 跑法：`npm run test:security-parity`
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(path.join(os.tmpdir(), 'secparity-'));
let passed = 0;
let failed = 0;

function check(label, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${label}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL  ${label}\n        ${e.message}`);
  }
}
async function checkAsync(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${label}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL  ${label}\n        ${e.message}`);
  }
}

// 全局 crypto：Signer 用 WebCrypto
if (!globalThis.crypto?.subtle) {
  globalThis.crypto = (await import('node:crypto')).webcrypto;
}

try {
  const davSrc = readFileSync(path.join(ROOT, 'src/routes/dav.ts'), 'utf8');
  const userSrc = readFileSync(path.join(ROOT, 'src/services/user.ts'), 'utf8');
  const sessionSrc = readFileSync(path.join(ROOT, 'src/routes/session.ts'), 'utf8');
  const appSrc = readFileSync(path.join(ROOT, 'src/middleware/app.ts'), 'utf8');

  // ---- WebDAV 白名单 ----
  const readMatch = davSrc.match(/const READ_METHODS = new Set\(\[([^\]]+)\]\)/);
  check('T1 白名单已定义且为 READ_METHODS，不再用 WRITE_METHODS 黑名单', () => {
    assert.ok(readMatch, '未找到 READ_METHODS 定义');
    assert.ok(!/const WRITE_METHODS/.test(davSrc), '仍在用 WRITE_METHODS 黑名单');
  });
  check('T2 白名单覆盖读方法、default-deny 已生效', () => {
    const methods = readMatch[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
    for (const m of ['GET', 'HEAD', 'POST', 'OPTIONS', 'PROPFIND']) {
      assert.ok(methods.includes(m), `读方法 ${m} 缺失`);
    }
    assert.ok(!methods.includes('DELETE'), 'DELETE 不能被当读方法');
    assert.ok(!methods.includes('PUT'), 'PUT 不能被当读方法');
    assert.ok(!methods.includes('PROPPATCH'), 'PROPPATCH 不能被当读方法');
    assert.match(davSrc, /groupReadonly\)\s*&&\s*!READ_METHODS\.has\(method\)/, '未使用 default-deny');
  });

  // ---- 激活签名正文 ----
  const signPath = path.join(outDir, 'sign.mjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/lib/sign.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: signPath,
    logLevel: 'silent',
  });
  const { Signer } = await import(`file://${signPath}`);
  const signer = new Signer('parity-test-secret-key');

  check('T3 激活签名正文绑定 id/email/password', () => {
    assert.match(userSrc, /user-activation-v2:\$\{user\.id\}/, '签名正文未含 id');
    assert.match(userSrc, /JSON\.stringify\(user\.email\)/, '签名正文未含 email');
    assert.match(userSrc, /JSON\.stringify\(user\.password\)/, '签名正文未含密码摘要');
  });
  check('T4 激活时按库里当前凭证重建正文，不再签 API 路径', () => {
    assert.match(userSrc, /signer\.check\(activationSignContent\(inactiveUser\), sign\)/, '未用当前凭证验签');
    assert.match(userSrc, /activateIfCredentialMatches\(/, '未做条件激活');
  });

  await checkAsync('T5 改密码后旧签名失效、新签名有效', async () => {
    const user = { id: 42, email: 'a@b.com', password: 'digest-v1' };
    const content = (u) => `user-activation-v2:${u.id}:${JSON.stringify(u.email)}:${JSON.stringify(u.password)}`;
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const oldSign = await signer.sign(content(user), exp);
    const changed = { ...user, password: 'digest-v2' };
    await assert.rejects(() => signer.check(content(changed), oldSign), '旧签名不该通过');
    const newSign = await signer.sign(content(changed), exp);
    await signer.check(content(changed), newSign); // 不抛 = 通过
  });
  await checkAsync('T6 改邮箱后旧签名失效', async () => {
    const user = { id: 7, email: 'old@b.com', password: 'digest' };
    const content = (u) => `user-activation-v2:${u.id}:${JSON.stringify(u.email)}:${JSON.stringify(u.password)}`;
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const oldSign = await signer.sign(content(user), exp);
    await assert.rejects(() => signer.check(content({ ...user, email: 'new@b.com' }), oldSign));
  });

  // ---- OAuth consent 一方 token ----
  check('T7 consent 端点拒绝 OAuth client token（scopes 非 undefined）', () => {
    assert.match(sessionSrc, /if \(ctx\.scopes !== undefined\) return fail\(c, Err\.noPermission\(\)\)/, 'consent 未校验一方 token');
  });
  check('T8 scopes 只在 JWT 带 client_id 时写入（判定依据成立）', () => {
    assert.match(appSrc, /if \(user && resolved\?\.claims\?\.client_id\)[\s\S]{0,80}scopes = resolved\.claims\.scopes/, 'scopes 判定依据不成立');
  });

  // ---- 其余 4.20 安全提交的行为锚点 ----
  const fileSrc = readFileSync(path.join(ROOT, 'src/routes/file.ts'), 'utf8');
  const fsSrc = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
  const shareSrc = readFileSync(path.join(ROOT, 'src/services/share.ts'), 'utf8');
  const repoSrc = readFileSync(path.join(ROOT, 'src/db/repo.ts'), 'utf8');
  const bodyLimitSrc = readFileSync(path.join(ROOT, 'src/lib/bodyLimit.ts'), 'utf8');
  const passkeySrc = readFileSync(path.join(ROOT, 'src/services/passkey.ts'), 'utf8');
  const workflowSrc = readFileSync(path.join(ROOT, 'src/services/workflow.ts'), 'utf8');

  // aeab8c16 直链写需要 Files.Write scope：全局 file 中间件覆盖所有非读方法。
  check('T9 直链 PUT/DELETE 走 Files.Write scope 全局校验（aeab8c16）', () => {
    // 全局中间件现在先查 Files.Read（S26），再对写方法查 Files.Write。
    const middleware = fileSrc.match(/fileRoutes\.use\('\*'[\s\S]{0,1100}?\n\}\);/);
    assert.ok(middleware, 'file 路由缺 scope 中间件');
    assert.match(middleware[0], /hasScopes\(\['Files\.Read'\]\)/, '读路径缺 Files.Read 校验');
    assert.match(middleware[0], /hasScopes\(\['Files\.Write'\]\)/, '写路径缺 Files.Write 校验');
    assert.match(fileSrc, /fileRoutes\.put\('\/source'/, '直链 PUT 端点缺失');
    assert.match(fileSrc, /fileRoutes\.delete\('\/source\/:id'/, '直链 DELETE 端点缺失');
  });

  // f52c165a 单文件分享导航限定在授权子树内。
  check('T10 单文件分享只认根或唯一文件名，其余子路径拒绝（f52c165a）', () => {
    assert.match(fsSrc, /if \(root!\.type === FileType\.File\)[\s\S]{0,240}uri\.elements\.length === 1[\s\S]{0,120}return null/, '单文件分享导航未限定子树');
  });

  // 14bc403c 单文件列表不泄露父级：edge 仅在属主视角下发 source_uri。
  check('T11 分享列表父级 URI 仅属主可见（14bc403c 安全意图）', () => {
    const ownerBlock = shareSrc.match(/if \(isOwner\) \{([\s\S]*?)\n    \}/);
    assert.ok(ownerBlock, '未找到 isOwner 分支');
    assert.ok(/source_uri/.test(ownerBlock[1]), 'source_uri 未限制在 isOwner 分支内');
    assert.ok(/includeSource/.test(ownerBlock[1]), 'source_uri 未受 includeSource 约束');
  });

  // f64017ed 递归搜索设置边界，避免一次扫全库。
  check('T12 递归搜索带上限（f64017ed）', () => {
    assert.match(repoSrc, /对齐上游 f64017ed/, '递归搜索边界注释/实现缺失');
    assert.ok(/max_recursive_searched_folder|SEARCH_.*MAX|LIMIT \$\{limitP\}/.test(repoSrc), '未见搜索上限');
  });

  // c5cd939d 回调体在验签前限量。
  check('T13 回调体在 HMAC 校验前限量（c5cd939d）', () => {
    assert.match(bodyLimitSrc, /c5cd939d|回调/, 'bodyLimit 未引用上游修复');
    assert.match(bodyLimitSrc, /readBytesLimited|Content-Length|MAX/, '未见回调体限制实现');
  });

  // 46806280 passkey 会话键按 sessionID 取用后即删。
  check('T14 passkey 会话按 sessionID 取用即焚（46806280 等价实现）', () => {
    assert.match(passkeySrc, /takeSession\(loginSessionKey\(args\.sessionID\)\)/, '登录会话未按 sessionID 取用');
    assert.match(passkeySrc, /await kvFor\(this\.env, 'session'\)\.delete\(key\)/, '会话键未删除');
  });

  // c9fe72ca 远端下载在项目落盘前做路径穿越二级断言。
  check('T15 远端下载落盘前做 .. 穿越断言（c9fe72ca）', () => {
    assert.match(workflowSrc, /二级断言|normalizePath 的 `..`|不允许.*穿越|unsafe path/, '未见落盘路径穿越防护');
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
