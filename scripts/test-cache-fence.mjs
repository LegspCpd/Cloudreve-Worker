/**
 * 缓存代际栅栏 + DAV 锁串行队列的回归测试。
 * 用 esbuild 把 TS 模块 bundle 成 ESM 后直接 import（与 test-auth-epoch 同款）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const dir = mkdtempSync(join(tmpdir(), 'cache-fence-'));
const out = join(dir, 'fence.mjs');

let pass = 0;
function check(name, cond) {
  assert.ok(cond, name);
  pass += 1;
  console.log(`  ok  ${name}`);
}

try {
  await esbuild.build({
    entryPoints: [join(root, 'src/lib/cacheFence.ts')],
    outfile: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
  });
  // DB 版本号的跨 isolate 行为在 test-dav-locks.mjs 里用 PGlite 测；
  // 这里只测进程内那一半（不依赖数据库）。
  const { cacheGeneration, bumpCacheGeneration, beginLocalRefill } = await import(
    pathToFileURL(out).href
  );

  console.log('\n[1] 代际栅栏：失效否的在途回填');
  check('初始代际为 0', cacheGeneration('t1') === 0);
  const f1 = beginLocalRefill('t1'); // 模拟回源开始
  check('栅栏开启时有效', f1.valid() === true);
  bumpCacheGeneration('t1'); // 模拟失效
  check('失效后旧栅栏失效', f1.valid() === false);
  check('代际递增到 1', cacheGeneration('t1') === 1);
  const f2 = beginLocalRefill('t1');
  check('失效后新开栅栏有效', f2.valid() === true);
  bumpCacheGeneration('t1');
  bumpCacheGeneration('t1');
  check('多次失效后旧栅栏仍失效', f2.valid() === false);
  check('代际递增到 3', cacheGeneration('t1') === 3);

  console.log('\n[2] 域隔离：一个缓存域的失效不影响另一个');
  const f3 = beginLocalRefill('t2');
  bumpCacheGeneration('t1');
  check('其它域栅栏不受影响', f3.valid() === true);
  check('其它域代际仍为 0', cacheGeneration('t2') === 0);

  console.log('\n[3] 栅栏记下的起始代际');
  const f4 = beginLocalRefill('t3');
  check('起始代际正确', f4.at === 0);
  bumpCacheGeneration('t3');
  check('起始代际不随失效变化', f4.at === 0 && f4.valid() === false);

  console.log('\n[4] DAV 锁队列：同一 principal 的 check-then-set 串行');
  // 与 dav.ts 的 withLockQueue 同款实现，验证并发 LOCK 不会双双读到「无锁」
  const queues = new Map();
  async function withLockQueue(key, fn) {
    const prev = queues.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    queues.set(key, tail);
    try {
      return await run;
    } finally {
      if (queues.get(key) === tail) queues.delete(key);
    }
  }
  const locks = new Set();
  const acquired = [];
  const lockJob = (who) =>
    withLockQueue(42, async () => {
      await new Promise((r) => setTimeout(r, 5)); // 模拟 KV list 往返
      const ok = !locks.has('root');
      if (ok) {
        locks.add('root');
        acquired.push(who);
      }
      await new Promise((r) => setTimeout(r, 5)); // 模拟 KV put 往返
      return ok;
    });
  const [a, b] = await Promise.all([lockJob('A'), lockJob('B')]);
  check('并发 LOCK 只有一个成功', [a, b].filter(Boolean).length === 1);
  check('成功者被记录', acquired.length === 1);
  check('队列跑完后清空', queues.size === 0);

  console.log('\n[5] 队列：不同 principal 不互相阻塞，且失败不卡死');
  const order = [];
  const slow = withLockQueue(1, async () => {
    await new Promise((r) => setTimeout(r, 20));
    order.push('slow');
  });
  const fast = withLockQueue(2, async () => {
    order.push('fast');
  });
  await Promise.all([slow, fast]);
  check('不同 principal 不排队', order.indexOf('fast') < order.indexOf('slow'));
  const fail = withLockQueue(3, async () => {
    throw new Error('boom');
  }).catch((e) => e.message);
  const after = withLockQueue(3, async () => 'recovered');
  check('前一任务失败后队列仍可用', (await fail) === 'boom' && (await after) === 'recovered');
  check('失败后队列清空', queues.size === 0);

  console.log(`\n${pass} checks passed`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
