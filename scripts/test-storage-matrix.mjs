/**
 * 存储后端能力与文档一致性回归。
 *
 *   T1-T2  又拍云 GET 的 416 必须在 !res.ok 之前判，且抛 RangeNotSatisfiable
 *   T3-T4  又拍云 meta() 以 x-upyun-file-size 为准（content-length 不可靠）
 *   T5     又拍云 token() 恒单分片（chunk_size 0），前端走中转上传器
 *   T6     SUPPORTED_POLICY_TYPES 里每一项在驱动工厂都有 case（防「列表说有、实际没有」）
 *   T7     DEPLOY.md 的存储表覆盖每一种支持的策略类型
 *   T8     README 不出现没实现的存储后端
 *   T9     七牛没显式设置寻址风格时按 path-style（virtual-host 吃不到通配证书）
 *
 * 跑法：`npm run test:storage-matrix`
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(path.join(os.tmpdir(), 'storagematrix-'));
let passed = 0;
let failed = 0;

async function check(label, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + label);
  } catch (e) {
    failed++;
    console.log('FAIL ' + label + ' :: ' + (e instanceof Error ? e.message : String(e)));
  }
}

const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');

/** 只响应指定的 URL，其余一律 404。返回记录下来的请求列表。 */
function stubFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', headers: init?.headers ?? {} });
    return handler(String(url), init);
  };
  return { calls, restore: () => (globalThis.fetch = original) };
}

const POLICY = {
  id: 1,
  name: '又拍云测试',
  type: 'upyun',
  server: 'https://v0.api.upyun.com',
  bucket_name: 'demo',
  access_key: 'operator',
  secret_key: 'password',
  settings: {},
};

try {
  const bundle = path.join(outDir, 'upyun.mjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/storage/upyun.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    outfile: bundle,
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(bundle).href);

  // ---- T1：416 越界 ----
  await check('T1 又拍云 GET 416 → RangeNotSatisfiable（不是普通 Error）', async () => {
    const stub = stubFetch(
      () =>
        new Response(null, {
          status: 416,
          headers: { 'content-range': 'bytes */1024' },
        }),
    );
    try {
      const driver = new mod.UpyunDriver(POLICY);
      await assert.rejects(
        () => driver.get('a/b.mp4', 'bytes=2048-'),
        (e) => {
          assert.equal(e.name, 'RangeNotSatisfiable', `实际抛了 ${e.name}: ${e.message}`);
          assert.equal(e.totalSize, 1024, 'totalsize 应取自 content-range');
          return true;
        },
      );
    } finally {
      stub.restore();
    }
  });

  // ---- T2：非 416 的失败仍是普通错误 ----
  await check('T2 又拍云 GET 500 → 普通 Error（不会被当成越界）', async () => {
    const stub = stubFetch(() => new Response('boom', { status: 500 }));
    try {
      const driver = new mod.UpyunDriver(POLICY);
      await assert.rejects(
        () => driver.get('a/b.mp4', 'bytes=0-'),
        (e) => {
          assert.notEqual(e.name, 'RangeNotSatisfiable');
          assert.match(e.message, /Upyun GET failed \(500\)/);
          return true;
        },
      );
    } finally {
      stub.restore();
    }
  });

  // ---- T3：meta 用 x-upyun-file-size ----
  await check('T3 又拍云 meta() 读 x-upyun-file-size', async () => {
    const stub = stubFetch(
      () =>
        new Response(null, {
          status: 200,
          headers: { 'x-upyun-file-size': '734003200', 'content-length': '0' },
        }),
    );
    try {
      const driver = new mod.UpyunDriver(POLICY);
      const meta = await driver.meta('a/b.mp4');
      assert.deepEqual(meta, { size: 734003200 });
    } finally {
      stub.restore();
    }
  });

  // ---- T4：两个头冲突时以 x-upyun-file-size 为准 ----
  await check('T4 又拍云 meta() 两个头冲突时优先 x-upyun-file-size', async () => {
    const stub = stubFetch(
      () =>
        new Response(null, {
          status: 200,
          headers: { 'x-upyun-file-size': '42', 'content-length': '999' },
        }),
    );
    try {
      const driver = new mod.UpyunDriver(POLICY);
      assert.deepEqual(await driver.meta('k'), { size: 42 });
    } finally {
      stub.restore();
    }
  });

  // ---- T5：token 单分片 ----
  await check('T5 又拍云 token() 恒单分片、能力声明为必须中转', async () => {
    const driver = new mod.UpyunDriver(POLICY);
    const cred = await driver.token(
      { id: 's1', savePath: 'a/b.mp4', expireAt: Date.now() + 3600_000, mimeType: 'video/mp4' },
      { size: 1024 * 1024 * 1024 },
    );
    assert.equal(cred.chunk_size, 0, '又拍云无 multipart，chunk_size 必须是 0');
    assert.equal(cred.upload_urls, undefined, '又拍云不给直传 URL');
    assert.equal(driver.capabilities().proxyRequired, true);
  });

  // ---- T6：类型列表 vs 驱动工厂 ----
  await check('T6 SUPPORTED_POLICY_TYPES 每一项在 getStorageDriver 里都有分支', async () => {
    const index = src('src/storage/index.ts');
    const listBlock = /SUPPORTED_POLICY_TYPES\s*=\s*\[([\s\S]*?)\]/.exec(index)?.[1] ?? '';
    const listed = [...listBlock.matchAll(/PolicyType\.(\w+)/g)].map((m) => m[1]);
    assert.ok(listed.length >= 8, `解析到的类型太少：${listed.join(',')}`);
    const switchBody = /export function getStorageDriver[\s\S]*?\n}/.exec(index)?.[0] ?? '';
    for (const name of listed) {
      assert.ok(
        new RegExp(`case PolicyType\\.${name}\\b`).test(switchBody),
        `SUPPORTED_POLICY_TYPES 声明了 ${name}，但 getStorageDriver 没有对应分支`,
      );
    }
  });

  // ---- T7：DEPLOY 文档覆盖 ----
  await check('T7 DEPLOY.md 存储表覆盖每一种支持的策略类型', async () => {
    const deploy = src('DEPLOY.md');
    // 类型 → 文档里出现的标识
    const labels = {
      S3: /类型 `s3`/,
      Oss: /类型 `oss`/,
      Cos: /类型 `cos`/,
      Obs: /类型 `obs`/,
      Qiniu: /类型 `qiniu`/,
      Ks3: /类型 `ks3`/,
      OneDrive: /类型 `onedrive`/,
      Upyun: /类型 `upyun`/,
      Local: /类型 `local`/,
      Remote: /`remote`/,
      LoadBalance: /类型 `load_balance`/,
    };
    for (const [name, re] of Object.entries(labels)) {
      assert.ok(re.test(deploy), `DEPLOY.md 没写 ${name} 怎么配`);
    }
  });

  // ---- T8：README 不吹没实现的 ----
  await check('T8 README 未把不支持的存储后端写成已支持', async () => {
    const readme = src('README.md');
    const supportedLine = /存储后端[：:]([\s\S]*?)\n/.exec(readme)?.[1] ?? '';
    assert.ok(supportedLine.length > 0, 'README 找不到存储后端那一行');
    for (const bad of ['Azure', 'SFTP', 'Google Drive', 'S3 Ark', '七牛（原生']) {
      assert.ok(
        !supportedLine.includes(bad),
        `README 的存储后端里出现了没实现的东西：${bad}`,
      );
    }
  });

  // ---- T9：七牛 path-style 默认 ----
  await check('T9 七牛未显式设置寻址风格时默认 path-style', async () => {
    const s3 = src('src/storage/s3.ts');
    assert.match(
      s3,
      /s3_path_style === undefined && policy\.type === 'qiniu'/,
      'qiniu 的 path-style 默认值被删了，virtual-host 形态会因证书不匹配失败',
    );
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
