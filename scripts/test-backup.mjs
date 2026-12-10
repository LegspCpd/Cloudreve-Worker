/**
 * 每日备份（services/backup.ts）行为验证。
 *
 * 只测「什么时候会备份 / 备份出什么」这几条分支，不连真库：
 * db 与 kvRouter 用 esbuild 的 onResolve 换成 stub，R2 用内存实现。
 *
 * 重点拦住两类回归：
 *   1. 没绑 R2 或在非备份时段还在跑（每小时 cron，多跑就是白烧配额）
 *   2. 同一天重复备份（标记键写错、key 格式变了都会导致重复）
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { gunzipSync } from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'backup-'));

// --- stubs ---------------------------------------------------------------
const stubDb = path.join(tmp, 'db.mjs');
writeFileSync(
  stubDb,
  `
const rowsByTable = {
  settings: [{ id: 1, secret_key: 's' }],
  groups: [{ id: 1, name: 'admin' }, { id: 2, name: 'user' }],
  users: [{ id: 1, email: 'a@b.c' }],
  // 故意让一张表不存在，验证错误被收集而不是抛出
};
export function getSql() {
  return async (text, params) => {
    const m = /FROM\\s+([a-z_]+)/i.exec(text);
    const table = m ? m[1] : '';
    if (!(table in rowsByTable)) {
      const e = new Error('relation "' + table + '" does not exist');
      throw e;
    }
    const limit = Array.isArray(params) ? Number(params[0]) : 100;
    return rowsByTable[table].slice(0, limit);
  };
}
`,
);

const stubKv = path.join(tmp, 'kv.mjs');
writeFileSync(
  stubKv,
  `
export const store = new Map();
export function kvFor() {
  return {
    async get(k) { return store.get(k) ?? null; },
    async put(k, v) { store.set(k, String(v)); },
  };
}
`,
);

const entry = path.join(tmp, 'entry.ts');
writeFileSync(
  entry,
  `export { runDailyBackup } from ${JSON.stringify(path.join(ROOT, 'src/services/backup.ts'))};\n` +
    `export { store } from ${JSON.stringify(stubKv)};\n`,
);

const out = path.join(tmp, 'bundle.mjs');
await esbuild.build({
  entryPoints: [entry],
  outfile: out,
  bundle: true,
  format: 'esm',
  platform: 'node',
  logLevel: 'error',
  plugins: [
    {
      name: 'stub',
      setup(build) {
        build.onResolve({ filter: /(^|\/)\.\.\/db$/ }, () => ({ path: stubDb }));
        build.onResolve({ filter: /kvRouter(\.ts)?$/ }, () => ({ path: stubKv }));
      },
    },
  ],
});

const { runDailyBackup, store } = await import('file://' + out.replace(/\\/g, '/'));

// 备份加密模块（真 WebCrypto，验证快照可解密）
const cryptoBundle = path.join(tmp, 'backupCrypto.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/lib/backupCrypto.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: cryptoBundle, logLevel: 'silent',
});
const { decryptBackup } = await import(`file://${cryptoBundle}`);
const BACKUP_KEY = 'test-backup-secret-123';
const assertMod = assert;

// --- 假的 R2 --------------------------------------------------------------
class FakeR2 {
  constructor() {
    this.objects = new Map();
    this.putCalls = 0;
  }
  async put(key, body, opts) {
    this.putCalls += 1;
    const buf = Buffer.from(body instanceof ArrayBuffer ? new Uint8Array(body) : body);
    this.objects.set(key, { buf, meta: opts?.httpMetadata });
    return { key };
  }
  async list({ prefix = '' } = {}) {
    return { objects: [...this.objects.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ key: k })) };
  }
  async delete(key) {
    this.objects.delete(key);
  }
}

const hourNow = new Date().getUTCHours();
const today = new Date().toISOString().slice(0, 10);

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✘ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

// 1) 没绑 R2：直接返回，不写任何东西，也不报错
{
  const r2 = new FakeR2();
  await runDailyBackup({ BACKUP_ENCRYPTION_KEY: BACKUP_KEY, BACKUP_HOUR: String(hourNow) });
  check('未绑定 R2 时静默返回', r2.putCalls === 0);
}

// 2) 不在备份时段：不写
{
  const r2 = new FakeR2();
  store.clear();
  const other = (hourNow + 5) % 24;
  await runDailyBackup({ R2: r2, BACKUP_ENCRYPTION_KEY: BACKUP_KEY, BACKUP_HOUR: String(other) });
  check('非备份时段不执行', r2.putCalls === 0);
}

// 3) 到了时段：写一份快照，key 带当天日期，内容是 gzip 过的 JSON
{
  const r2 = new FakeR2();
  store.clear();
  await runDailyBackup({ R2: r2, BACKUP_ENCRYPTION_KEY: BACKUP_KEY, BACKUP_HOUR: String(hourNow) });
  const key = `backups/${today}/snapshot.cbe1`;
  check('按日期写入快照', r2.objects.has(key), [...r2.objects.keys()].join(','));
  const obj = r2.objects.get(key);
  check('标记为加密产物', obj?.meta?.contentType === 'application/octet-stream', obj?.meta?.contentType);
  const gz = await decryptBackup(obj.buf, BACKUP_KEY, today);
  const snap = JSON.parse(gunzipSync(Buffer.from(gz)).toString('utf8'));
  check('快照含表数据', snap?.tables?.groups?.rows === 2, JSON.stringify(snap?.tables?.groups));
  check('缺失的表记进 errors 且不中断', (snap?.errors ?? []).some((e) => e.startsWith('storage_policies:')), JSON.stringify(snap?.errors));
  check('写明排除的文件索引表', (snap?.excluded ?? []).includes('files'));
  check('写入当天标记', store.get('backup:last') === today, String(store.get('backup:last')));
}

// 3b) 没配独立备份密钥：拒绝明文落盘
{
  const r2 = new FakeR2();
  const saved = store.get('backup:last');
  store.clear();
  await runDailyBackup({ R2: r2, BACKUP_HOUR: String(hourNow) });
  check('无备份密钥时不写明文快照', r2.putCalls === 0, `putCalls=${r2.putCalls}`);
  if (saved !== undefined) store.set('backup:last', saved);
}

// 4) 同一天再跑：标记拦住，不再写
{
  const r2 = new FakeR2();
  // 沿用上一段留下的标记
  await runDailyBackup({ R2: r2, BACKUP_ENCRYPTION_KEY: BACKUP_KEY, BACKUP_HOUR: String(hourNow) });
  check('当天已备份过则跳过', r2.putCalls === 0, `putCalls=${r2.putCalls}`);
}

// 5) 旧快照清理：超过 7 天删掉，保留最近的
{
  const r2 = new FakeR2();
  store.clear();
  const mkDay = (i) => {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    r2.objects.set(`backups/${d}/snapshot.json.gz`, { buf: Buffer.from('x') });
    return d;
  };
  const old = [];
  for (let i = 1; i <= 9; i += 1) old.push(mkDay(i));
  await runDailyBackup({ R2: r2, BACKUP_ENCRYPTION_KEY: BACKUP_KEY, BACKUP_HOUR: String(hourNow) });
  const remaining = [...r2.objects.keys()].filter((k) => !k.includes(today));
  check('只保留最近 7 份', remaining.length <= 7, `remaining=${remaining.length}`);
  check('最旧的被删掉', !r2.objects.has(`backups/${old[old.length - 1]}/snapshot.json.gz`));
}

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass} 通过 / ${fail} 失败`);
rmSync(tmp, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
