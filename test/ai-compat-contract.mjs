// Contract tests for the CI model client: a self-hosted OpenAI-compatible
// endpoint must actually be used, and upstream errors must not tell a user to
// visit OpenAI's developer site for a key issued elsewhere.
//
// No network calls: fetch is replaced with a recorder. CI runs every file in
// test/ via the `for f in test/*.mjs` loop in checks.yml.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MIN_AI_RETRIES, aiConfigured, askJson, buildEndpoint, discoverModels, normalizeBase, resolveAiConfig, scrubUpstream,
} from '../scripts/ci/lib/ai.mjs';

const ENV_KEYS = [
  'AI_API_KEY', 'OPENAI_API_KEY', 'AI_BASE_URL', 'AI_API_BASE_URL',
  'OPENAI_BASE_URL', 'OPENAI_API_BASE', 'AI_MODEL', 'OPENAI_MODEL',
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const originalFetch = globalThis.fetch;
const KEY = 'freellma-selfhosted-key-487';

function setEnv(values = {}) {
  for (const k of ENV_KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(values)) process.env[k] = v;
}

function mockFetch(responses) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    const next = responses.shift();
    if (typeof next === 'function') return next();
    return next;
  };
  return calls;
}

function reply(body, status = 200, ctype = 'application/json') {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': ctype },
  });
}

function message(content) {
  return reply({ choices: [{ message: { content } }] });
}

function rateLimited(retryAfter) {
  return new Response(JSON.stringify({ error: { message: 'Rate limit reached for free tier' } }), {
    status: 429,
    headers: { 'content-type': 'application/json', ...(retryAfter ? { 'retry-after': retryAfter } : {}) },
  });
}

function mockRepeat(fn, maxCalls = 100) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    if (calls.length >= maxCalls) throw new Error('call limit exceeded');
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    return fn(calls.length);
  };
  return calls;
}

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`  FAIL  ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

console.log('AI compatibility contract:');

await check('base URL with /v1 and trailing slash is not doubled', () => {
  assert.equal(buildEndpoint('https://pan.example.top/v1/'), 'https://pan.example.top/v1/chat/completions');
  assert.equal(normalizeBase('https://pan.example.top/v1///'), 'https://pan.example.top/v1');
});

await check('full chat endpoint is accepted as-is', () => {
  assert.equal(buildEndpoint('https://pan.example.top/v1/chat/completions'), 'https://pan.example.top/v1/chat/completions');
});

await check('bare host gets https and /v1/chat/completions', () => {
  assert.equal(buildEndpoint('pan.example.top/v1'), 'https://pan.example.top/v1/chat/completions');
  assert.equal(buildEndpoint('https://pan.example.top'), 'https://pan.example.top/chat/completions');
});

await check('OPENAI_* aliases resolve to the self-hosted config', () => {
  setEnv({ OPENAI_API_KEY: KEY, OPENAI_BASE_URL: 'https://pan.example.top/v1', OPENAI_MODEL: 'my-model' });
  const cfg = resolveAiConfig();
  assert.equal(cfg.key, KEY);
  assert.equal(cfg.endpoint, 'https://pan.example.top/v1/chat/completions');
  assert.equal(cfg.model, 'my-model');
  assert.equal(cfg.customBase, true);
  assert.equal(aiConfigured(), true);
});

await check('no key means no AI verdict', () => {
  setEnv({ AI_BASE_URL: 'https://pan.example.top/v1' });
  assert.equal(aiConfigured(), false);
});

await check('upstream key fragments and OpenAI doc links are scrubbed', () => {
  const raw = `Incorrect API key provided: ${KEY}. You can find your API key at https://platform.openai.com/account/api-keys.`;
  const clean = scrubUpstream(raw);
  assert.ok(!clean.includes('platform.openai.com'));
  assert.ok(!clean.includes(KEY));
  assert.ok(clean.includes('[redacted]'));
});

await check('workflow reads base URL and model from variables OR secrets', () => {
  const wf = readFileSync(new URL('../.github/workflows/checks.yml', import.meta.url), 'utf8');
  for (const name of ['AI_BASE_URL', 'AI_MODEL']) {
    const hits = wf.match(new RegExp(`vars\\.${name} \\|\\| secrets\\.${name}`, 'g')) ?? [];
    assert.ok(hits.length >= 2, `${name} must be read in both guard and triage jobs`);
  }
});

await check('custom endpoint receives the key and configured model', async () => {
  setEnv({ AI_API_KEY: KEY, AI_BASE_URL: 'https://pan.example.top/v1/', AI_MODEL: 'qwen-test' });
  const calls = mockFetch([message('{"real":true,"confidence":"high"}')]);
  try {
    const got = await askJson('sys', 'user');
    assert.equal(got.ok, true);
    assert.equal(got.data.real, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://pan.example.top/v1/chat/completions');
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(calls[0].body.model, 'qwen-test');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await check('401 never echoes the OpenAI docs link or the key', async () => {
  setEnv({ AI_API_KEY: KEY, AI_BASE_URL: 'https://pan.example.top/v1' });
  mockFetch([reply({ error: { message: `Incorrect API key provided: ${KEY}. Get one at https://platform.openai.com/account/api-keys` } }, 401)]);
  try {
    const got = await askJson('sys', 'user');
    assert.equal(got.ok, false);
    assert.match(got.error, /credentials rejected/);
    assert.match(got.error, /pan\.example\.top/);
    assert.ok(!got.error.includes('platform.openai.com'));
    assert.ok(!got.error.includes(KEY));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await check('gateway rejecting response_format gets one minimal retry', async () => {
  setEnv({ AI_API_KEY: KEY, AI_BASE_URL: 'https://pan.example.top/v1' });
  const calls = mockFetch([
    reply({ error: { message: 'Unknown parameter: response_format' } }, 400),
    message('```json\n{"issues":[]}\n```'),
  ]);
  try {
    const got = await askJson('sys', 'user');
    assert.equal(got.ok, true);
    assert.deepEqual(got.data, { issues: [] });
    assert.equal(calls.length, 2);
    assert.ok(calls[0].body.response_format);
    assert.equal(calls[1].body.response_format, undefined);
    assert.equal(calls[1].body.max_tokens, undefined);
    assert.equal(calls[1].body.messages.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await check('JSON with leading prose is still parsed', async () => {
  setEnv({ AI_API_KEY: KEY, AI_BASE_URL: 'https://pan.example.top/v1' });
  mockFetch([message('Here is the verdict: {"real":false} hope this helps')]);
  try {
    const got = await askJson('sys', 'user');
    assert.equal(got.ok, true);
    assert.equal(got.data.real, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await check('model discovery reads the endpoint model list', async () => {
  const calls = mockFetch([reply({ data: [{ id: 'gpt-4o-mini' }, { id: 'my-model-x' }, { id: 'qwen-plus' }] })]);
  try {
    const models = await discoverModels('https://pan.example.top/v1/chat/completions', KEY);
    assert.deepEqual(models, ['gpt-4o-mini', 'qwen-plus', 'my-model-x']);
    assert.equal(calls[0].url, 'https://pan.example.top/v1/models');
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await check('503 with no provider key auto-discovers a served model', async () => {
  setEnv({ AI_API_KEY: KEY, AI_BASE_URL: 'https://pan.example.top/v1' });
  const calls = mockFetch([
    reply({ error: { message: 'No provider key is set up for any provider that has this model.', code: 'no_providers_configured' } }, 503),
    reply({ data: [{ id: 'gpt-4o-mini' }, { id: 'deepseek-chat' }] }),
    message('{"real":true}'),
  ]);
  try {
    const got = await askJson('sys', 'user');
    assert.equal(got.ok, true);
    assert.equal(calls.length, 3);
    assert.equal(calls[1].url, 'https://pan.example.top/v1/models');
    assert.equal(calls[2].body.model, 'deepseek-chat');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await check('retry floor is at least 20 and cannot be lowered below it', () => {
  assert.equal(MIN_AI_RETRIES, 20);
  setEnv({ AI_API_KEY: KEY, AI_MAX_RETRIES: '3' });
  assert.equal(resolveAiConfig().retries, 20);
  setEnv({ AI_API_KEY: KEY, AI_MAX_RETRIES: '40' });
  assert.equal(resolveAiConfig().retries, 40);
  setEnv({ AI_API_KEY: KEY });
});

await check('429 rate limit is retried until the free model answers', async () => {
  setEnv({ AI_API_KEY: KEY, AI_BASE_URL: 'https://pan.example.top/v1', AI_MAX_RETRIES: '20' });
  const responses = Array.from({ length: 19 }, () => rateLimited('2'));
  responses.push(message('{"real":true}'));
  const calls = mockFetch(responses);
  try {
    const got = await askJson('sys', 'user', { retryDelayMs: 0 });
    assert.equal(got.ok, true);
    assert.equal(got.data.real, true);
    assert.equal(calls.length, 20);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await check('persistent 429 exhausts at least 20 retries', async () => {
  setEnv({ AI_API_KEY: KEY, AI_BASE_URL: 'https://pan.example.top/v1', AI_MAX_RETRIES: '20' });
  const calls = mockRepeat(() => rateLimited(), 40);
  try {
    const got = await askJson('sys', 'user', { retryDelayMs: 0 });
    assert.equal(got.ok, false);
    assert.equal(calls.length, 21);
    assert.match(got.error, /429/);
    assert.match(got.error, /21 attempts/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await check('401 fails fast without burning retries', async () => {
  setEnv({ AI_API_KEY: KEY, AI_BASE_URL: 'https://pan.example.top/v1' });
  const calls = mockRepeat(() => reply({ error: { message: 'Invalid key' } }, 401), 40);
  try {
    const got = await askJson('sys', 'user', { retryDelayMs: 0 });
    assert.equal(got.ok, false);
    assert.match(got.error, /credentials rejected/);
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await check('malformed completion is retried', async () => {
  setEnv({ AI_API_KEY: KEY, AI_BASE_URL: 'https://pan.example.top/v1' });
  const calls = mockFetch([
    message('sorry, I cannot do that'),
    reply({ choices: [{ message: { content: '' } }] }),
    message('{"issues":[]}'),
  ]);
  try {
    const got = await askJson('sys', 'user', { retryDelayMs: 0 });
    assert.equal(got.ok, true);
    assert.deepEqual(got.data, { issues: [] });
    assert.equal(calls.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

for (const k of ENV_KEYS) {
  if (savedEnv[k] === undefined) delete process.env[k];
  else process.env[k] = savedEnv[k];
}
globalThis.fetch = originalFetch;

console.log(`\n${passed} AI compatibility checks passed`);
