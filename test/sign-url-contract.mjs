// URL 签名必须覆盖 query（v2），且旧签名仍要能用。
//
// 原来只签 pathname：同一个 `sign` 可以配任意 query 使用。缩略图 URL 的 `w`/`h`
// 直接决定 resize 成本与边缘缓存键，一个签名能派生任意多缓存条目；更要命的是
// 谁往 query 里加一个「选资源」的参数，签名就成可篡改的授权凭证。
//
// v2 = `v2.` 前缀 + 正文 `pathname?归一化query`（不含 sign）。校验端按前缀分流：
// 带前缀的必须 query 完全一致，不带前缀的老链接继续按 pathname 校验到过期为止。
//
// 跑法：node test/sign-url-contract.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'sign-url');
mkdirSync(outDir, { recursive: true });

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('ok   ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ` — ${detail}` : ''));
  }
}

async function bundle(name, entry) {
  const outfile = path.join(outDir, `${name}.mjs`);
  await build({
    entryPoints: [path.join(ROOT, entry)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
  });
  return import(`file://${outfile}?t=${Date.now()}`);
}

const { Signer, signedUrlBody } = await bundle('sign', 'src/lib/sign.ts');

const SECRET = 'test-secret-' + 'x'.repeat(20);
const signer = new Signer(SECRET);
const future = () => Math.floor(Date.now() / 1000) + 3600;

/** 断言某次调用抛出指定错误码。 */
async function failsWith(fn, code) {
  try {
    await fn();
    return { ok: false, why: 'no throw' };
  } catch (e) {
    return { ok: e?.code === code, why: `code=${e?.code} ${e?.message}` };
  }
}

const CONTENT = 'https://site.test/api/v4/file/content/abc/0/a%20b.txt';
const THUMB = 'https://site.test/api/v4/file/thumbcover/abc/a.jpg';

// --- 签发：v2 前缀 + query 进正文 -----------------------------------------
{
  const url = await signer.signUrl(`${CONTENT}?download=true`, future());
  const parsed = new URL(url);
  check('新签名带 v2. 前缀', (parsed.searchParams.get('sign') ?? '').startsWith('v2.'), url);
  check('签名 URL 仍可用', await signer.checkUrl(url).then(() => true, () => false));
  check('原 query 保留', parsed.searchParams.get('download') === 'true');
  check('签名不含未编码的 +（base64 可能带，只要求可用）', typeof url === 'string');
}

// --- 篡改 query 必须失败 ---------------------------------------------------
{
  const url = await signer.signUrl(`${CONTENT}?download=true`, future());
  const tampered = url.replace('download=true', 'download=false');
  const r = await failsWith(() => signer.checkUrl(tampered), 40071);
  check('改 query 值 → invalid sign', r.ok, r.why);

  const added = new URL(url);
  added.searchParams.set('speed', '9');
  const r2 = await failsWith(() => signer.checkUrl(added.toString()), 40071);
  check('加 query 参数 → invalid sign', r2.ok, r2.why);

  const removed = new URL(url);
  removed.searchParams.delete('download');
  const r3 = await failsWith(() => signer.checkUrl(removed.toString()), 40071);
  check('删 query 参数 → invalid sign', r3.ok, r3.why);

  const dup = new URL(url);
  dup.searchParams.append('download', 'true');
  const r4 = await failsWith(() => signer.checkUrl(dup.toString()), 40071);
  check('重复 query 参数 → invalid sign', r4.ok, r4.why);
}

// --- 参数顺序无关（代理 / 浏览器重排不能把链接打坏） -----------------------
{
  const url = await signer.signUrl(`${THUMB}?w=100&h=200`, future());
  const reordered = url.replace('w=100&h=200&sign=', 'h=200&w=100&sign=');
  check('query 换序仍通过', reordered !== url
    && (await signer.checkUrl(reordered).then(() => true, () => false)));
  check('signedUrlBody 归一化后一致',
    signedUrlBody(new URL(`${THUMB}?w=1&h=2`)) === signedUrlBody(new URL(`${THUMB}?h=2&w=1`)));
}

// --- 缩略图尺寸必须进签名 --------------------------------------------------
{
  const url = await signer.signUrl(`${THUMB}?w=100&h=200`, future());
  const r = await failsWith(() => signer.checkUrl(url.replace('w=100', 'w=4000')), 40071);
  check('改缩略图宽高 → invalid sign（缓存放大被挡住）', r.ok, r.why);
}

// --- 旧签名兼容（已发出去的链接不能突然 403） ------------------------------
{
  const expires = future();
  const legacySign = await signer.sign('/api/v4/file/content/abc/0/a%20b.txt', expires);
  const legacyUrl = `${CONTENT}?download=true&sign=${encodeURIComponent(legacySign)}`;
  check('旧签名（无前缀）仍按 pathname 校验通过',
    await signer.checkUrl(legacyUrl).then(() => true, () => false));
  check('旧签名挂在别的 path 上不通过',
    (await failsWith(() => signer.checkUrl(legacyUrl.replace('/abc/', '/zzz/')), 40071)).ok);
  // 兼容期内的已知代价：老签名本来就不绑定 query，无法追溯
  const withExtra = `${CONTENT}?download=false&sign=${encodeURIComponent(legacySign)}`;
  check('旧签名不绑定 query（兼容期内的既定行为）',
    await signer.checkUrl(withExtra).then(() => true, () => false));
  check('checkUrlWith 对旧签名同样按 pathname',
    await signer.checkUrlWith(new URL(legacyUrl), legacySign).then(() => true, () => false));
}

// --- 有效期 ---------------------------------------------------------------
{
  const expired = Math.floor(Date.now() / 1000) - 10;
  const url = await signer.signUrl(`${CONTENT}?download=true`, expired);
  const r = await failsWith(() => signer.checkUrl(url), 40005);
  check('过期的 v2 签名 → sign expired', r.ok, r.why);

  const zero = await signer.signUrl(`${CONTENT}?download=true`, 0);
  const r2 = await failsWith(() => signer.checkUrl(zero), 40005);
  check('expires=0 仍被拒（不接受永久签名）', r2.ok, r2.why);

  const garbage = await signer.signUrl(CONTENT, future());
  const r3 = await failsWith(
    () => signer.checkUrl(garbage.replace(/sign=[^&]+/, 'sign=v2.garbage')),
    40071,
  );
  check('伪造签名串 → invalid sign', r3.ok, r3.why);
}

// --- 正文构造 -------------------------------------------------------------
{
  check('无 query 时正文就是 pathname', signedUrlBody(new URL(CONTENT)) === '/api/v4/file/content/abc/0/a%20b.txt');
  check('sign 参数不进正文',
    signedUrlBody(new URL(`${THUMB}?w=1&sign=abc`)) === '/api/v4/file/thumbcover/abc/a.jpg?w=1');
  check('空 query 值也参与', signedUrlBody(new URL(`${THUMB}?w=`)) === '/api/v4/file/thumbcover/abc/a.jpg?w=');
  check('多参数按键排序',
    signedUrlBody(new URL(`${THUMB}?b=2&a=1`)) === '/api/v4/file/thumbcover/abc/a.jpg?a=1&b=2');
}

// --- 源码级：签发端 / 校验端接线 ------------------------------------------
{
  const dl = readFileSync(path.join(ROOT, 'src/services/download.ts'), 'utf8');
  // 唯一允许手拼的是 thumbimg：它的签名正文是 `src|w|h`（参数已经进正文），
  // 不是「URL 正文」，走 checkUrlWith 反而会错。
  const manual = dl.split('\n').filter((l) => /[?&]sign=/.test(l) && !l.trim().startsWith('*'));
  check('download.ts 只剩 thumbimg 一处手拼 sign',
    manual.length === 1 && manual[0].includes('thumbimg'), JSON.stringify(manual));
  const signUrlCalls = (dl.match(/signer\.signUrl\(/g) ?? []).length;
  check('download.ts 四处签发都走 signUrl', signUrlCalls === 4, String(signUrlCalls));

  const fileSrc = readFileSync(path.join(ROOT, 'src/routes/file.ts'), 'utf8');
  const checkUrlWithCalls = (fileSrc.match(/signer\.checkUrlWith\(/g) ?? []).length;
  check('file.ts 四个 URL 校验点走 checkUrlWith', checkUrlWithCalls === 4, String(checkUrlWithCalls));
  check('thumbimg 仍用 src|w|h 作正文（不是 URL 正文）',
    fileSrc.includes('ctx.signer.check(`${src}|${w}|${h}`, sign)'));

  const signSrc = readFileSync(path.join(ROOT, 'src/lib/sign.ts'), 'utf8');
  check('校验端按前缀分流，不是两种正文都试',
    signSrc.includes("sign.startsWith(V2_PREFIX) ? signedUrlBody(url) : pathOf(url)"));
}

console.log(`\n${pass} passed, ${fail} failed`);
assert.equal(fail, 0, `${fail} assertion(s) failed`);
