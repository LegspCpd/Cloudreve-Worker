// 限次分享的下载配额契约（PGlite = 真 Postgres 内核）。
// 核心诉求：remain_downloads=N 时并发发起 M>N 次，只能成功 N 次。
// 跑法：npm run test:share-quota
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
await db.exec(`
  CREATE TABLE shares (
    id INTEGER PRIMARY KEY,
    downloads INTEGER NOT NULL DEFAULT 0,
    remain_downloads INTEGER,
    updated_at TIMESTAMPTZ DEFAULT now()
  );
`);

// 与 ShareRepo.reserveShareDownload 同一条 SQL
const RESERVE = `
  UPDATE shares
  SET downloads = downloads + 1,
      remain_downloads = CASE
        WHEN remain_downloads IS NULL THEN NULL
        ELSE remain_downloads - 1
      END,
      updated_at = now()
  WHERE id = $1
    AND (remain_downloads IS NULL OR remain_downloads > 0)
  RETURNING id
`;

const REFUND = `
  UPDATE shares
  SET downloads = GREATEST(0, downloads - 1),
      remain_downloads = CASE
        WHEN remain_downloads IS NULL THEN NULL
        ELSE remain_downloads + 1
      END,
      updated_at = now()
  WHERE id = $1
`;

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
async function state(id) {
  const r = await db.query('SELECT downloads, remain_downloads FROM shares WHERE id = $1', [id]);
  return r.rows[0];
}
async function reserve(id) {
  const r = await db.query(RESERVE, [id]);
  return r.rows.length > 0;
}

// 1) 限额 1，连续两次预占：第二次必须失败
await db.query('INSERT INTO shares (id, downloads, remain_downloads) VALUES (1, 0, 1)');
{
  check('第一次预占成功', (await reserve(1)) === true);
  check('第二次预占失败', (await reserve(1)) === false);
  const st = await state(1);
  check('downloads=1 remain=0', Number(st.downloads) === 1 && Number(st.remain_downloads) === 0,
    JSON.stringify(st));
}

// 2) 并发：限额 3，同时发 10 次，只能成功 3 次
await db.query('INSERT INTO shares (id, downloads, remain_downloads) VALUES (2, 0, 3)');
{
  const results = await Promise.all(Array.from({ length: 10 }, () => reserve(2)));
  const okCount = results.filter(Boolean).length;
  check('并发 10 次只成功 3 次', okCount === 3, '成功 ' + okCount);
  const st = await state(2);
  check('downloads=3 remain=0', Number(st.downloads) === 3 && Number(st.remain_downloads) === 0,
    JSON.stringify(st));
  check('remain 不会变成负数', Number(st.remain_downloads) >= 0, String(st.remain_downloads));
}

// 3) 无限分享（remain NULL）：预占永远成功，只加 downloads
await db.query('INSERT INTO shares (id, downloads, remain_downloads) VALUES (3, 0, NULL)');
{
  const results = await Promise.all(Array.from({ length: 5 }, () => reserve(3)));
  check('无限分享全部成功', results.every(Boolean));
  const st = await state(3);
  check('downloads=5 remain 仍是 NULL', Number(st.downloads) === 5 && st.remain_downloads === null,
    JSON.stringify(st));
}

// 4) 失败退还：预占后回滚，配额应该回来
await db.query('INSERT INTO shares (id, downloads, remain_downloads) VALUES (4, 0, 2)');
{
  check('预占成功', (await reserve(4)) === true);
  await db.query(REFUND, [4]);
  const st = await state(4);
  check('退还后 downloads=0 remain=2',
    Number(st.downloads) === 0 && Number(st.remain_downloads) === 2, JSON.stringify(st));
}

await db.close();
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
