/**
 * GitHub Models helper: one JSON answer from an LLM using the workflow token.
 *
 * No extra secret is required - Actions can call models.github.ai with the
 * built-in token as long as the job grants `models: read`.
 *
 * Every failure returns `{ ok: false }` instead of throwing: callers must treat
 * "the model did not answer" as "no verdict", never as "no problem". A silent
 * green here would be worse than no automation at all.
 */

const ENDPOINT = 'https://models.github.ai/inference/chat/completions';
const MODEL = process.env.AI_MODEL || 'openai/gpt-4o-mini';

/** Ask for a strict JSON object. Returns { ok, data } or { ok: false, error }. */
export async function askJson(system, user, { maxTokens = 800, timeoutMs = 45_000 } = {}) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return { ok: false, error: 'GITHUB_TOKEN is not set' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${token}`,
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
    // A 200 with a non-JSON body means something answered that is not the model
    // API (proxy, policy block, wrong endpoint). Report the status and type so
    // the failure is diagnosable from the job log instead of "invalid JSON".
    if (!ctype.includes('json')) {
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
