// Contract test for safeRedirectUrl (CWE-601): every redirect destination
// must be an absolute http(s) URL without control characters.
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, '.tmpbuild', 'safe-redirect');
mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, 'redirect.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/redirect.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
});
const { safeRedirectUrl } = await import(pathToFileURL(outfile).href);

assert.equal(safeRedirectUrl('https://example.com/home?path=a%20b'), 'https://example.com/home?path=a%20b');
assert.equal(safeRedirectUrl('http://127.0.0.1:8787/api/v4/file/content/a/b'), 'http://127.0.0.1:8787/api/v4/file/content/a/b');
for (const bad of [
  'javascript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'https://example.com/\r\nLocation: https://evil.test',
  '/relative/path',
  '',
]) {
  assert.throws(() => safeRedirectUrl(bad), /Unsafe redirect/, `must reject ${JSON.stringify(bad)}`);
}
console.log('safe redirect: 7 assertions passed');
