/**
 * One JSON answer from an OpenAI-compatible chat API.
 *
 * This talks to whatever endpoint is configured - OpenAI, a self-hosted
 * gateway, or any provider exposing /v1/chat/completions. Nothing here is
 * hard-wired to api.openai.com except the default when AI_BASE_URL is unset.
 *
 *   AI_API_KEY      required - key issued by that endpoint (also accepts OPENAI_API_KEY)
 *   AI_BASE_URL     optional - default https://api.openai.com/v1
 *                   accepts a bare host, a trailing slash, or a full
 *                   .../chat/completions URL
 *   AI_MODEL        optional - default gpt-4o-mini
 *   AI_MAX_RETRIES  optional - floor of 20 retries on rate limits / 5xx / flaky JSON
 *
 * With no key the callers skip their AI section entirely: silence is better
 * than a confident answer nobody verified. Every failure returns `{ ok: false }`
 * rather than throwing, because "the model did not answer" must never be read
 * as "no problem found". Upstream error text is sanitised before it reaches
 * a log or an issue comment - in particular, provider docs links and key
 * fragments are never echoed back.
 */

const DEFAULT_BASE = 'https://api.openai.com/v1';
export const MIN_AI_RETRIES = 20;
const DEFAULT_TOTAL_TIMEOUT_MS = 300_000;
const DEFAULT_ATTEMPT_TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 1_200;
const MAX_RETRY_AFTER_MS = 8_000;

function first(...values) {
  for (const v of values) {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s) return s;
  }
  return '';
}

export function normalizeBase(raw) {
  let s = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!s) return DEFAULT_BASE;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s;
}

/** Accept both a base URL and a full chat endpoint without double-appending. */
export function buildEndpoint(base) {
  const b = normalizeBase(base);
  return /\/chat\/completions$/.test(b) ? b : `${b}/chat/completions`;
}

export function resolveAiConfig() {
  const key = first(process.env.AI_API_KEY, process.env.OPENAI_API_KEY);
  const baseRaw = first(
    process.env.AI_BASE_URL,
    process.env.AI_API_BASE_URL,
    process.env.OPENAI_BASE_URL,
    process.env.OPENAI_API_BASE,
  );
  const modelRaw = first(process.env.AI_MODEL, process.env.OPENAI_MODEL);
  const model = modelRaw || 'gpt-4o-mini';
  const base = normalizeBase(baseRaw || DEFAULT_BASE);
  const parsedRetries = Number.parseInt(process.env.AI_MAX_RETRIES ?? '', 10);
  return {
    key, base, endpoint: buildEndpoint(base), model,
    modelExplicit: Boolean(modelRaw), customBase: Boolean(baseRaw),
    retries: Math.max(MIN_AI_RETRIES, Number.isFinite(parsedRetries) ? parsedRetries : MIN_AI_RETRIES),
  };
}

export const aiConfigured = () => Boolean(resolveAiConfig().key);

/** Strip provider documentation links and key material from upstream errors. */
export function scrubUpstream(text) {
  return String(text ?? '')
    .replace(/https?:\/\/(?:platform\.)?openai\.com[^\s"'<>)]*/gi, '[upstream link omitted]')
    .replace(/(Incorrect API key provided:\s*)[^\s,.]+/gi, '$1[redacted]')
    .replace(/\b(?:sk|sk-proj|sk-ant|freellma)[A-Za-z0-9_-]{4,}/gi, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function safeHost(endpoint) {
  try {
    return new URL(endpoint).host;
  } catch {
    return 'configured endpoint';
  }
}

function describeHttp(status, text, endpoint) {
  const host = safeHost(endpoint);
  if (status === 401 || status === 403) {
    return `HTTP ${status} from ${host}: credentials rejected. Check that AI_API_KEY belongs to AI_BASE_URL; api.openai.com is used only when AI_BASE_URL is unset.`;
  }
  return `HTTP ${status} from ${host}: ${scrubUpstream(text)}`;
}

async function postChat(endpoint, key, payload, signal) {
  const res = await fetch(endpoint, {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });
  return { res, text: await res.text(), ctype: res.headers.get('content-type') ?? '' };
}

/** Many self-hosted gateways reject response_format / sampling knobs. Retry minimal. */
function needsMinimalRetry(status, text) {
  return status === 400 && /response_format|json_object|unknown (?:field|parameter)|unsupported parameter|max_tokens|temperature/i.test(text);
}

function isModelUnavailable(status, text) {
  return (status === 400 || status === 404 || status === 503) &&
    /no_providers_configured|provider key is not set|(?:invalid|unknown|unavailable) model|model .*(?:not found|does not exist|not available)/i.test(text);
}

/** Free model gateways rate-limit hard; 429 and 5xx are worth retrying. */
function isRetryableStatus(status) {
  return status === 429 || status >= 500;
}

function parseRetryAfter(raw) {
  const s = String(raw ?? '').trim();
  if (/^\d+(?:\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000);
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? Math.max(0, ts - Date.now()) : 0;
}

function backoffMs(attempt, base, retryAfterMs) {
  if (base === 0) return 0;
  const exp = Math.min(MAX_BACKOFF_MS, base * 2 ** Math.min(attempt, 3));
  const jitter = Math.floor(Math.random() * Math.min(exp, 200));
  return Math.max(exp + jitter, Math.min(retryAfterMs, MAX_RETRY_AFTER_MS));
}

function sleep(ms, signal) {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Gateways such as New API expose the models they actually serve at GET /models.
 * Use that list when the default model has no provider key configured - the
 * user supplied a URL and a key, so a model id should not be another prerequisite.
 */
export async function discoverModels(endpoint, key, signal, retries = 3) {
  const url = `${endpoint.replace(/\/chat\/completions$/, '')}/models`;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) return [];
    try {
      const res = await fetch(url, {
        method: 'GET',
        signal,
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      });
      if (res.ok) {
        const body = JSON.parse(await res.text());
        const ids = Array.isArray(body?.data)
          ? body.data.map((m) => m?.id).filter((id) => typeof id === 'string' && id.trim())
          : [];
        const preferred = /gpt-4o-mini|gpt-4o|gpt-3\.5|deepseek|qwen|claude|gemini|glm|kimi|llama/i;
        return [...new Set(ids)]
          .sort((a, b) => Number(preferred.test(b)) - Number(preferred.test(a)))
          .slice(0, 8);
      }
      if (!isRetryableStatus(res.status)) return [];
    } catch {
      if (signal?.aborted) return [];
    }
    await sleep(backoffMs(attempt, 200, 0), signal);
  }
  return [];
}

function parseAnswer(content) {
  const cleaned = stripFence(String(content));
  try {
    return JSON.parse(cleaned);
  } catch {
    // Some compatible models prepend a sentence before the JSON object.
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch { /* fall through to the explicit failure */ }
    }
    throw new Error(`not JSON: ${cleaned.slice(0, 120)}`);
  }
}

/**
 * Ask for a strict JSON object. Returns { ok, data } or { ok: false, error }.
 *
 * Up to `retries` retries (20 by default, see AI_MAX_RETRIES) on 429, 5xx,
 * network timeouts and malformed completions, with capped exponential backoff
 * and Retry-After support. Fatal configuration errors (401/403, invalid request)
 * fail immediately instead of burning the budget.
 */
export async function askJson(system, user, {
  maxTokens = 800,
  timeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
  attemptTimeoutMs = DEFAULT_ATTEMPT_TIMEOUT_MS,
  retries,
  retryDelayMs = 200,
} = {}) {
  const cfg = resolveAiConfig();
  if (!cfg.key) return { ok: false, error: 'AI_API_KEY is not configured' };
  const totalRetries = Math.max(MIN_AI_RETRIES, retries ?? cfg.retries);

  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  const fullPayload = (model) => ({
    model,
    temperature: 0,
    max_tokens: maxTokens,
    response_format: { type: 'json_object' },
    messages,
  });
  const minimalPayload = (model) => ({ model, messages });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let currentModel = cfg.model;
  let minimal = false;
  let discovered = false;
  const candidates = [];
  let candidateIndex = -1;
  let lastError = 'no answer from AI endpoint';
  let attempts = 0;

  try {
    for (let retry = 0; retry <= totalRetries && !ctrl.signal.aborted; retry++) {
      attempts += 1;
      const payload = minimal ? minimalPayload(currentModel) : fullPayload(currentModel);
      const attemptCtrl = new AbortController();
      const onGlobalAbort = () => attemptCtrl.abort();
      ctrl.signal.addEventListener('abort', onGlobalAbort, { once: true });
      const attemptTimer = setTimeout(() => attemptCtrl.abort(), attemptTimeoutMs);

      let result;
      let retryAfterMs = 0;
      try {
        result = await postChat(cfg.endpoint, cfg.key, payload, attemptCtrl.signal);
        retryAfterMs = parseRetryAfter(result.res.headers.get('retry-after'));
      } catch (e) {
        lastError = `AI endpoint request failed: ${scrubUpstream((e && e.message) || String(e))}`;
        await sleep(backoffMs(retry, retryDelayMs, 0), ctrl.signal);
        continue;
      } finally {
        clearTimeout(attemptTimer);
        ctrl.signal.removeEventListener('abort', onGlobalAbort);
      }

      if (result.res.ok) {
        if (!result.ctype.includes('json')) {
          // Something that is not the API answered (proxy, wrong base URL). Say
          // what, so the job log is diagnosable instead of "invalid JSON".
          const detail = scrubUpstream(result.text).slice(0, 120);
          return { ok: false, error: `HTTP ${result.res.status} ${result.ctype || '(no content-type)'} from ${safeHost(cfg.endpoint)}: ${detail}` };
        }
        try {
          const body = JSON.parse(result.text);
          const content = body?.choices?.[0]?.message?.content;
          if (!content) throw new Error('empty completion');
          return { ok: true, data: parseAnswer(content) };
        } catch (e) {
          lastError = `invalid AI response: ${scrubUpstream((e && e.message) || String(e))}`;
          await sleep(backoffMs(retry, retryDelayMs, 0), ctrl.signal);
          continue;
        }
      }

      const status = result.res.status;
      const modelMissing = isModelUnavailable(status, result.text) && !cfg.modelExplicit;
      const parameterRejected = needsMinimalRetry(status, result.text) && !minimal;
      if (status === 401 || status === 403 ||
          (!isRetryableStatus(status) && !parameterRejected && !modelMissing)) {
        const hint = modelMissing
          ? ` Model ${currentModel} is not served by this endpoint; set AI_MODEL to one it serves.`
          : '';
        return { ok: false, error: describeHttp(status, result.text, cfg.endpoint) + hint };
      }

      lastError = describeHttp(status, result.text, cfg.endpoint);

      if (parameterRejected) {
        minimal = true;
        await sleep(backoffMs(retry, retryDelayMs, retryAfterMs), ctrl.signal);
        continue;
      }

      // A self-hosted gateway may not serve the default model id. Try the models
      // it advertises before giving up - the URL and key should be enough.
      if (modelMissing) {
        if (!discovered) {
          discovered = true;
          const found = await discoverModels(cfg.endpoint, cfg.key, ctrl.signal);
          candidates.push(...found.filter((m) => m !== cfg.model));
        }
        if (candidateIndex < candidates.length - 1) {
          candidateIndex += 1;
          currentModel = candidates[candidateIndex];
          lastError += ` Trying ${currentModel}...`;
          await sleep(backoffMs(retry, retryDelayMs, retryAfterMs), ctrl.signal);
          continue;
        }
        return {
          ok: false,
          error: `${lastError} Model ${currentModel} is not served by this endpoint; set AI_MODEL to one it serves.`,
        };
      }

      await sleep(backoffMs(retry, retryDelayMs, retryAfterMs), ctrl.signal);
    }
  } catch (e) {
    return { ok: false, error: scrubUpstream((e && e.message) || String(e)) };
  } finally {
    clearTimeout(timer);
  }

  const reason = ctrl.signal.aborted ? 'AI request budget exhausted' : lastError;
  return { ok: false, error: `${reason} (${attempts} attempts)` };
}

/** Models occasionally wrap JSON in a markdown fence even with json_object. */
function stripFence(s) {
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  return (m ? m[1] : s).trim();
}
