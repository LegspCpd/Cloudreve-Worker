/**
 * One JSON answer from an OpenAI-compatible chat API.
 *
 * This talks to whatever endpoint is configured - OpenAI, a self-hosted
 * gateway, or any provider exposing /v1/chat/completions. Nothing here is
 * hard-wired to api.openai.com except the default when AI_BASE_URL is unset.
 *
 *   AI_API_KEY   required - key issued by that endpoint (also accepts OPENAI_API_KEY)
 *   AI_BASE_URL  optional - default https://api.openai.com/v1
 *                accepts a bare host, a trailing slash, or a full
 *                .../chat/completions URL
 *   AI_MODEL     optional - default gpt-4o-mini
 *
 * With no key the callers skip their AI section entirely: silence is better
 * than a confident answer nobody verified. Every failure returns `{ ok: false }`
 * rather than throwing, because "the model did not answer" must never be read
 * as "no problem found". Upstream error text is sanitised before it reaches
 * a log or an issue comment - in particular, provider docs links and key
 * fragments are never echoed back.
 */

const DEFAULT_BASE = 'https://api.openai.com/v1';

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
  return {
    key, base, endpoint: buildEndpoint(base), model,
    modelExplicit: Boolean(modelRaw), customBase: Boolean(baseRaw),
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
    /model|provider|no_providers_configured/i.test(text);
}

/**
 * Gateways such as New API expose the models they actually serve at GET /models.
 * Use that list when the default model has no provider key configured - the
 * user supplied a URL and a key, so a model id should not be another prerequisite.
 */
export async function discoverModels(endpoint, key, signal) {
  const url = `${endpoint.replace(/\/chat\/completions$/, '')}/models`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal,
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const body = JSON.parse(await res.text());
    const ids = Array.isArray(body?.data)
      ? body.data.map((m) => m?.id).filter((id) => typeof id === 'string' && id.trim())
      : [];
    const preferred = /gpt-4o-mini|gpt-4o|gpt-3\.5|deepseek|qwen|claude|gemini|glm|kimi|llama/i;
    return [...new Set(ids)]
      .sort((a, b) => Number(preferred.test(b)) - Number(preferred.test(a)))
      .slice(0, 8);
  } catch {
    return [];
  }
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

/** Ask for a strict JSON object. Returns { ok, data } or { ok: false, error }. */
export async function askJson(system, user, { maxTokens = 800, timeoutMs = 60_000 } = {}) {
  const cfg = resolveAiConfig();
  if (!cfg.key) return { ok: false, error: 'AI_API_KEY is not configured' };

  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  const full = {
    model: cfg.model,
    temperature: 0,
    max_tokens: maxTokens,
    response_format: { type: 'json_object' },
    messages,
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let currentModel = cfg.model;
    let result = await postChat(cfg.endpoint, cfg.key, full, ctrl.signal);

    // A self-hosted gateway may not serve the default model id. Try the models
    // it advertises before giving up - the URL and key should be enough.
    if (!result.res.ok && !cfg.modelExplicit && isModelUnavailable(result.res.status, result.text)) {
      const candidates = await discoverModels(cfg.endpoint, cfg.key, ctrl.signal);
      for (const model of candidates.filter((m) => m !== cfg.model).slice(0, 3)) {
        currentModel = model;
        result = await postChat(cfg.endpoint, cfg.key, { ...full, model }, ctrl.signal);
        if (result.res.ok) break;
      }
    }

    if (needsMinimalRetry(result.res.status, result.text)) {
      result = await postChat(cfg.endpoint, cfg.key, { model: currentModel, messages }, ctrl.signal);
    }

    if (!result.res.ok) {
      const hint = isModelUnavailable(result.res.status, result.text) && !cfg.modelExplicit
        ? ` Model ${currentModel} is not served by this endpoint; set AI_MODEL to one it serves.`
        : '';
      return { ok: false, error: describeHttp(result.res.status, result.text, cfg.endpoint) + hint };
    }
    if (!result.ctype.includes('json')) {
      // Something that is not the API answered (proxy, wrong base URL). Say
      // what, so the job log is diagnosable instead of "invalid JSON".
      const detail = scrubUpstream(result.text).slice(0, 120);
      return { ok: false, error: `HTTP ${result.res.status} ${result.ctype || '(no content-type)'} from ${safeHost(cfg.endpoint)}: ${detail}` };
    }

    const body = JSON.parse(result.text);
    const content = body?.choices?.[0]?.message?.content;
    if (!content) return { ok: false, error: 'empty completion' };
    return { ok: true, data: parseAnswer(content) };
  } catch (e) {
    return { ok: false, error: scrubUpstream((e && e.message) || String(e)) };
  } finally {
    clearTimeout(timer);
  }
}

/** Models occasionally wrap JSON in a markdown fence even with json_object. */
function stripFence(s) {
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  return (m ? m[1] : s).trim();
}
