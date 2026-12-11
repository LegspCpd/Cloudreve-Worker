/**
 * One JSON answer from an OpenAI-compatible chat API.
 *
 * GitHub Models was retired on 2026-07-30 (the endpoint now answers a
 * `text/plain: OK` tombstone), so this talks to whatever compatible endpoint is
 * configured instead:
 *
 *   AI_API_KEY   required - any OpenAI-compatible key, set as a repo secret
 *   AI_BASE_URL  optional - default https://api.openai.com/v1
 *   AI_MODEL     optional - default gpt-4o-mini
 *
 * With no key the callers skip their AI section entirely: silence is better
 * than a confident answer nobody verified. Every failure returns `{ ok: false }`
 * rather than throwing, because "the model did not answer" must never be read
 * as "no problem found".
 */

const BASE = (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const MODEL = process.env.AI_MODEL || 'gpt-4o-mini';

export const aiConfigured = () =>
  Boolean((process.env.AI_API_KEY || process.env.OPENAI_API_KEY || '').trim());

/** Ask for a strict JSON object. Returns { ok, data } or { ok: false, error }. */
export async function askJson(system, user, { maxTokens = 800, timeoutMs = 60_000 } = {}) {
  const key = (process.env.AI_API_KEY || process.env.OPENAI_API_KEY || '').trim();
  if (!key) return { ok: false, error: 'AI_API_KEY is not configured' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    const text = await res.text();
    const ctype = res.headers.get('content-type') ?? '';
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
    }
    if (!ctype.includes('json')) {
      // Something that is not the API answered (proxy, wrong base URL). Say
      // what, so the job log is diagnosable instead of "invalid JSON".
      return { ok: false, error: `HTTP ${res.status} ${ctype || '(no content-type)'}: ${text.slice(0, 120)}` };
    }
    const body = JSON.parse(text);
    const content = body?.choices?.[0]?.message?.content;
    if (!content) return { ok: false, error: 'empty completion' };
    try {
      return { ok: true, data: JSON.parse(stripFence(content)) };
    } catch {
      return { ok: false, error: `not JSON: ${String(content).slice(0, 120)}` };
    }
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  } finally {
    clearTimeout(timer);
  }
}

/** Models occasionally wrap JSON in a markdown fence even with json_object. */
function stripFence(s) {
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  return (m ? m[1] : s).trim();
}
