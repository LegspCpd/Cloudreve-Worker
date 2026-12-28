/**
 * 上游对齐补充回归（第二轮审计发现的缺口）。
 *
 *   T1-T2  hash_id_salt 空值 fail-closed：构造即抛错，正常 salt 可编解码
 *   T3-T6  用户设置 / WebAuthn / viewerSession 的 OAuth scope 守卫
 *   T7     WOPI 保存校验 X-WOPI-Lock
 *   T8     DELETE /file/lock 真正删锁（原来是空操作）
 *   T9     FTS 复制后补索引
 *   T10    又拍云 / 远程策略回调已注册
 *
 * 跑法：`npm run test:upstream-parity`
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(path.join(os.tmpdir(), 'uparity-'));
let passed = 0;
let failed = 0;

function check(label, fn) {
  try {
    fn();
    passed++;
    console.log('ok   ' + label);
  } catch (e) {
    failed++;
    console.log('FAIL ' + label + ' :: ' + (e instanceof Error ? e.message : String(e)));
  }
}

const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

try {
  // T1-T2：真跑一把 HashIDCodec
  const bundle = path.join(outDir, 'hashid.mjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/lib/hashid.ts')],
    outfile: bundle,
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  });
  const { HashIDCodec, IDType } = await import(pathToFileURL(bundle).href + `?t=${Date.now()}`);
  check('空 salt 构造抛错（fail-closed）', () => {
    assert.throws(() => new HashIDCodec(''), /hash_id_salt must not be empty/);
  });
  check('正常 salt 编解码仍可用', () => {
    const codec = new HashIDCodec('a-real-salt');
    const id = codec.encode(42, IDType.File);
    assert.equal(codec.decode(id, IDType.File), 42);
    assert.equal(codec.decode(id, IDType.User), null);
  });

  const user = src('src/routes/user.ts');
  check('GET /user/setting 要 UserInfo.Read', () => {
    assert.match(
      user,
      /userRoutes\.get\('\/setting'[\s\S]{0,220}hasScopes\(\['UserInfo\.Read'\]\)/,
    );
  });
  check('PATCH /user/setting 要 UserInfo.Write', () => {
    assert.match(
      user,
      /userRoutes\.patch\('\/setting'[\s\S]{0,220}hasScopes\(\['UserInfo\.Write'\]\)/,
    );
  });
  check('WebAuthn 三个端点要 UserSecurityInfo.Write', () => {
    assert.equal((user.match(/hasScopes\(\['UserSecurityInfo\.Write'\]\)/g) || []).length, 3);
  });

  const file = src('src/routes/file.ts');
  check('viewerSession 要 Files.Write', () => {
    assert.match(
      file,
      /viewerSessionHandler[\s\S]{0,400}hasScopes\(\['Files\.Write'\]\)/,
    );
  });
  check('WOPI 保存校验 X-WOPI-Lock 冲突', () => {
    assert.match(
      file,
      /submittedLock[\s\S]{0,260}status: 409[\s\S]{0,160}X-WOPI-LockFailureReason/,
    );
  });
  check('DELETE /file/lock 真正删锁', () => {
    assert.match(file, /fileRoutes\.delete\('\/lock'[\s\S]{0,600}forceReleaseLocks\(ctx\.sql, token\)/);
  });

  check('FTS 复制后补索引', () => {
    assert.match(
      src('src/services/fs.ts'),
      /const created = await this\.ctx\.files\.copyEntry\([\s\S]{0,500}new SearchService\(this\.ctx\)\.copy\([\s\S]{0,120}dstFileId: created\.id/,
    );
  });

  check('又拍云 / 远程策略回调已注册', () => {
    const cb = src('src/routes/callback.ts');
    assert.match(cb, /'ks3', 'upyun', 'remote'/);
    assert.match(cb, /callbackRoutes\.post/);
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
