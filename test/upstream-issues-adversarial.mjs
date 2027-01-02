// Adversarial checks distilled from upstream cloudreve/Cloudreve issues up to
// 2027-01-02 that apply to the edge implementation:
//   #3649 server-side ZIP must not emit a CRC-valid archive with truncated entries
//   #3627 outbound HTTP response bodies must be read with a size cap
//   #3648 upload retries after a committed upload must not re-run completion
//   #3657 OIDC scope must be whitespace-normalised
//
// ZIP and body-limit assertions execute the production modules bundled from
// src/; the rest are static pins because they live inside request handlers
// whose DB/storage deps are not available offline.
//
// 跑法：node test/upstream-issues-adversarial.mjs
import { build } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = path.join(ROOT, '.tmpbuild', 'upstream-issues', 'prod.mjs');
mkdirSync(path.dirname(bundlePath), { recursive: true });
await build({
  stdin: {
    contents: `
      export * from './src/lib/zip';
      export * from './src/lib/bodyLimit';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  packages: 'external',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { createZipStream, readResponseTextLimited, readResponseJsonLimited } = await import(
  pathToFileURL(bundlePath).href
);
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

let passed = 0;
let failed = 0;
const check = (label, ok, detail) => {
  if (ok) {
    passed += 1;
    console.log('ok   ' + label);
  } else {
    failed += 1;
    console.log('FAIL ' + label + (detail ? ' :: ' + detail : ''));
  }
};

function streamOf(bytes) {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
  return new ReadableStream({
    start(c) {
      if (data.length > 0) c.enqueue(data);
      c.close();
    },
  });
}

async function collect(stream) {
  const reader = stream.getReader();
  const parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const hasEocd = (bytes) =>
  bytes.some((b, i) => b === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06);

// --- #3649: truncated source must fail the stream, not produce a valid zip ---
{
  const entries = [{ name: 'a.txt', data: () => Promise.resolve(streamOf('0123')), size: 10 }];
  let failedWith = null;
  let got = new Uint8Array(0);
  try {
    got = await collect(createZipStream(entries));
  } catch (e) {
    failedWith = e;
  }
  check(
    'ZIP: short source (4 of declared 10 bytes) errors the stream',
    failedWith !== null && /truncated/.test(String(failedWith?.message)),
    failedWith ? String(failedWith?.message) : `completed with ${got.length} bytes`,
  );
  check('ZIP: truncated archive carries no EOCD trailer', !hasEocd(got));
}

{
  const entries = [{ name: 'a.txt', data: () => Promise.resolve(streamOf('0123')), size: 4 }];
  const got = await collect(createZipStream(entries));
  check('ZIP: exact-size entry completes and carries EOCD', hasEocd(got) && got.length > 22);
}

{
  const entries = [{ name: 'empty.txt', data: () => Promise.resolve(streamOf('')), size: 0 }];
  const got = await collect(createZipStream(entries));
  check('ZIP: legitimate zero-byte file still succeeds', hasEocd(got));
}

{
  const entries = [
    { name: 'ok.txt', data: () => Promise.resolve(streamOf('hello')), size: 5 },
    { name: 'bad.txt', data: () => Promise.resolve(streamOf('ab')), size: 5 },
  ];
  let failedWith = null;
  try {
    await collect(createZipStream(entries));
  } catch (e) {
    failedWith = e;
  }
  check(
    'ZIP: second entry short-read also fails the stream',
    failedWith !== null && /bad\.txt/.test(String(failedWith?.message)),
    failedWith ? String(failedWith?.message) : 'completed',
  );
}

{
  const entries = [
    { name: 'dir/', data: null, size: 0 },
    { name: 'f.txt', data: () => Promise.resolve(streamOf('x')), size: 1 },
  ];
  const got = await collect(createZipStream(entries));
  check('ZIP: directory entry + file entry still packages cleanly', hasEocd(got));
}

// --- #3627: outbound response bodies read with a cap ---
{
  const big = new Response('x'.repeat(5000));
  let threw = false;
  try {
    await readResponseTextLimited(big, 1000);
  } catch (e) {
    threw = /exceeds 1000/.test(String(e?.message));
  }
  check('bodyLimit: oversized streamed response is rejected', threw);

  const declared = new Response('ok', { headers: { 'Content-Length': '100000000' } });
  let declaredThrew = false;
  try {
    await readResponseTextLimited(declared, 1000);
  } catch (e) {
    declaredThrew = /exceeds 1000/.test(String(e?.message));
  }
  check('bodyLimit: forged oversized Content-Length is rejected before reading', declaredThrew);

  const small = new Response(JSON.stringify({ ok: true }));
  const parsed = await readResponseJsonLimited(small, 1000);
  check('bodyLimit: normal JSON response still parses', parsed.ok === true);
}

// --- static pins for the request-path fixes ---
{
  const workflow = read('src/services/workflow.ts');
  check(
    'workflow: archive entries declare their size for truncation checks',
    (workflow.match(/size: item\.isDir \? 0 : Number\(item\.file\.size\)/g) || []).length === 2,
  );
}
{
  const upload = read('src/services/upload.ts');
  check('upload: completed-session retry short-circuits before writeChunk', /isUploadDone\(/.test(upload));
  check(
    'upload: completion marker written as soon as commitUpload succeeds',
    /if \(result === 'ok' \|\| result === 'duplicate'\) \{[\s\S]{0,320}uploadKv\.put\(doneKey/.test(upload),
  );
}
{
  const oidc = read('src/services/oidc.ts');
  check('oidc: scope whitespace normalised before authorize URL', /normalizeOidcScopes/.test(oidc));
}
{
  const search = read('src/services/search.ts');
  check(
    'search: Tika / Meilisearch responses read through the capped helper',
    !/await res\.text\(\)/.test(search) && !/await res\.json\(\)/.test(search) && /readResponseJsonLimited/.test(search),
  );
  const social = read('src/services/social.ts');
  check(
    'social: QQ OAuth responses read through the capped helper',
    !/tokenRes\.json\(\)|meRes\.json\(\)|infoRes\.json\(\)/.test(social) && /readResponseJsonLimited/.test(social),
  );
  const resend = read('src/services/resend.ts');
  check('resend: error body read with cap', /readResponseTextLimited/.test(resend) && !/res\.text\(\)/.test(resend));
  const site = read('src/routes/site.ts');
  check('captcha: verification response read with cap', /readResponseJsonLimited/.test(site) && !/await res\.json\(\)/.test(site));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
