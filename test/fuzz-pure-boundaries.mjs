// Deterministic fuzz over pure functions that sit on untrusted HTTP input.
// Complements the targeted contract tests: random boundary strings must never
// throw, leak CRLF into headers, or violate the documented return invariants.
// Fixed seed keeps any failure reproducible.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.tmpbuild', 'purefuzz');
mkdirSync(OUT, { recursive: true });

async function load(entry, name) {
  const outfile = path.join(OUT, name + '.mjs');
  await build({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile,
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}

const disposition = await load('src/lib/disposition.ts', 'disposition');
const clientIp = await load('src/lib/clientIp.ts', 'clientIp');
const shareRules = await load('src/services/share-rules.ts', 'shareRules');

let seed = 0x5eed1234;
const rnd = () => {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5;  seed >>>= 0;
  return seed;
};
const pick = (arr) => arr[rnd() % arr.length];
const ALPHABET = 'abcABC019 ._-/\\"\'\r\n\t:;,=<>()[]{}%\x00\x1f~中文';
const randStr = (max) => {
  const n = rnd() % (max + 1);
  let s = '';
  for (let i = 0; i < n; i += 1) s += pick(ALPHABET);
  return s;
};
const MIME = [
  undefined, '', 'application/octet-stream', 'text/html', 'image/svg+xml',
  'application/pdf', 'text/plain; charset=utf-8', 'video/mp4', 'application/xml',
];

const ROUNDS = 600;
let assertions = 0;
const check = (ok, msg) => {
  assertions += 1;
  assert.ok(ok, msg);
};

for (let i = 0; i < ROUNDS; i += 1) {
  const raw = pick(MIME);
  const name = randStr(80);

  const ct = disposition.safeContentType(raw, name);
  check(typeof ct.contentType === 'string' && ct.contentType.length > 0, `contentType for ${JSON.stringify([raw, name])}`);
  check(!/[\r\n]/.test(ct.contentType), `CRLF in contentType for ${JSON.stringify(name)}`);
  check(ct.extraHeaders && typeof ct.extraHeaders === 'object', 'extraHeaders shape');
  if (ct.forceAttachment) {
    check(ct.contentType === 'text/plain; charset=utf-8', 'executable downgraded to plain text');
  }

  const disp = disposition.attachmentDisposition(name);
  check(disp.startsWith('attachment; filename="'), 'disposition prefix');
  check(!/[\r\n]/.test(disp), `CRLF in disposition for ${JSON.stringify(name)}`);
  const quoted = disp.slice('attachment; filename="'.length).split('"; filename*=')[0].replace(/"$/, '');
  check(!quoted.includes('"'), 'quoted filename has no quote');
  check(!quoted.includes('\\'), 'quoted filename has no backslash');

  const headers = {
    'CF-Connecting-IP': rnd() % 3 === 0 ? randStr(60) : undefined,
    'X-Forwarded-For': rnd() % 2 === 0 ? randStr(80) : undefined,
    'X-Real-IP': randStr(40),
  };
  const ip = clientIp.clientIpFromHeaders((k) => headers[k], rnd() % 2 ? 'X-Real-IP' : undefined);
  check(typeof ip === 'string', 'clientIp returns string');
  if (headers['CF-Connecting-IP']) check(ip === headers['CF-Connecting-IP'].trim(), 'CF-Connecting-IP wins');
  const bucket = clientIp.normalizeRateLimitId(ip);
  check(typeof bucket === 'string' && bucket.length > 0, 'rate limit bucket is a non-empty string');
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) check(bucket.endsWith('.0/24'), 'IPv4 normalized to /24');

  const note = shareRules.sanitizeShareNote(rnd() % 5 === 0 ? randStr(130) : randStr(40));
  check(note === undefined || note === null || (typeof note === 'string' && !/[\r\n]/.test(note) && note.length <= 100 && note === note.trim()), 'share note invariant');

  const acl = shareRules.normalizeShareAcl({
    users: [randStr(10), rnd() % 100, -rnd() % 10, 1.5],
    groups: [rnd() % 100, 0],
  });
  check(acl === undefined || (Array.isArray(acl.users) && Array.isArray(acl.groups) && [...acl.users, ...acl.groups].every((n) => Number.isInteger(n) && n > 0)), 'share ACL invariant');
}

// Targeted boundary: an empty MIME string must fall back like undefined.
check(disposition.safeContentType('', 'unknown.zzzzz').contentType === 'application/octet-stream', 'empty MIME falls back to octet-stream');

console.log(`fuzz: ${ROUNDS} rounds, ${assertions} assertions passed`);
