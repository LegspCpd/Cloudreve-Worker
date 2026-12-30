// Contract tests for the Resend HTTPS mail transport and MailService routing.
// Pure checks with a mocked fetch: no network, no build.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
let pass = 0;
let fail = 0;

async function check(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`PASS ${name}`);
  } catch (e) {
    fail += 1;
    console.error(`FAIL ${name} - ${e.message}`);
  }
}

const outfile = path.join(ROOT, '.tmpbuild', 'resend-contract.mjs');
await build({
  stdin: {
    resolveDir: ROOT,
    contents: `export { resendConfigFromEnv, sendResendMail, ResendError } from './src/services/resend';`,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outfile,
  logLevel: 'silent',
});
const { resendConfigFromEnv, sendResendMail, ResendError } = await import(pathToFileURL(outfile));

await check('R2 config resolution prefers RESEND_FROM, falls back to MAIL_FROM', () => {
  assert.equal(resendConfigFromEnv({}), null);
  assert.equal(resendConfigFromEnv({ RESEND_API_KEY: '   ' }), null);
  assert.deepEqual(resendConfigFromEnv({ RESEND_API_KEY: 'key' }), { apiKey: 'key', from: '' });
  assert.deepEqual(
    resendConfigFromEnv({ RESEND_API_KEY: 'key', RESEND_FROM: 'a@example.invalid', MAIL_FROM: 'b@example.invalid' }),
    { apiKey: 'key', from: 'a@example.invalid' },
  );
  assert.deepEqual(
    resendConfigFromEnv({ RESEND_API_KEY: 'key', MAIL_FROM: 'b@example.invalid' }),
    { apiKey: 'key', from: 'b@example.invalid' },
  );
});

await check('R3 sendResendMail posts JSON to the official endpoint', async () => {
  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(JSON.stringify({ id: 'email-1' }), { status: 200 });
  };
  try {
    await sendResendMail(
      { apiKey: 'test-key', from: 'noreply@example.invalid' },
      { from: 'Cloudreve <noreply@example.invalid>', to: 'u@example.invalid', subject: 'Verify', html: '<b>Hi</b>', replyTo: 'reply@example.invalid' },
    );
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(captured.url, 'https://api.resend.com/emails');
  assert.equal(captured.init.method, 'POST');
  assert.equal(captured.init.headers.Authorization, 'Bearer test-key');
  assert.deepEqual(JSON.parse(captured.init.body), {
    from: 'Cloudreve <noreply@example.invalid>',
    to: ['u@example.invalid'],
    subject: 'Verify',
    html: '<b>Hi</b>',
    reply_to: 'reply@example.invalid',
  });
});

await check('R4 API errors surface as ResendError', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ message: 'domain not verified' }), { status: 403 });
  try {
    await assert.rejects(
      sendResendMail(
        { apiKey: 'test-key', from: 'a@example.invalid' },
        { from: 'a@example.invalid', to: 'u@example.invalid', subject: 'Verify', html: 'Hi' },
      ),
      (e) => e instanceof ResendError && /403/.test(e.message) && /domain not verified/.test(e.message),
    );
  } finally {
    globalThis.fetch = original;
  }
});

await check('R5 MailService chooses Resend first and keeps SMTP fallback', () => {
  const mail = read('src/services/mail.ts');
  assert.ok(mail.includes("import { resendConfigFromEnv, sendResendMail } from './resend'"));
  assert.ok(mail.includes('const resend = resendConfigFromEnv(this.ctx.env);'));
  assert.ok(mail.includes('await sendResendMail(resend,'));
  assert.ok(mail.includes('if (resendConfigFromEnv(this.ctx.env) && !settings.smtpHost)'));
  assert.ok(mail.includes('await sendSmtpMail('));
  assert.ok(mail.includes('resendConfigFromEnv(this.ctx.env) !== null'));
  assert.ok(read('DEPLOY.md').includes('RESEND_API_KEY'));
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
