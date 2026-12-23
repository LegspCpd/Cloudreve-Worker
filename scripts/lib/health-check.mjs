// Shared post-deploy health probe used by the deploy scripts and workflows.
//
// Read-only on purpose: it never registers users or mutates any data. It only
// verifies that the live site is serving the HTML shell and that the public
// Worker API still answers with the standard envelope, so a deploy that broke
// routing, the database binding or the asset bundle is caught immediately.
//
// Adaptive headers:
//   - Every probe sends a per-endpoint `accept` plus a descriptive `user-agent`;
//     validation does not depend on the response carrying a specific
//     content-type, so a site that answers with or without those headers passes.
//   - Callers may supply extra request headers (e.g. behind an access proxy).
//     When they are configured, each probe first tries with them and falls back
//     to the plain header set if that fails - so configured and unconfigured
//     runs both work without editing the checks.

const USER_AGENT = 'Cloudreve-HealthCheck/1.0 (read-only)';

/** Strip trailing slashes from a base URL. */
export function normalizeBaseUrl(input) {
  // Accept what people actually paste into a Secret/Variable: surrounding
  // whitespace or quotes, a bare host without scheme, or a trailing slash.
  let base = String(input ?? '')
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
  if (!base) throw new Error('invalid health-check base URL: empty value');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(base)) base = `https://${base}`;
  base = base.replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    throw new Error(`invalid health-check base URL: ${JSON.stringify(input)}`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    throw new Error(`invalid health-check base URL: ${JSON.stringify(input)}`);
  }
  return base;
}

const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

function addHeader(out, rawName, rawValue) {
  const name = String(rawName ?? '').trim();
  if (!HEADER_NAME_RE.test(name)) throw new Error(`invalid header name: ${JSON.stringify(name)}`);
  const value = String(rawValue ?? '').trim();
  if (/[\r\n]/.test(value)) throw new Error(`header ${name} contains a line break`);
  out[name] = value;
}

/**
 * Parse optional custom probe headers. Accepts either JSON
 * (`{"Authorization":"Bearer x"}`) or newline-separated `Name: value` lines.
 * Empty input yields `{}`.
 * @param {string|Record<string,string>|null|undefined} raw
 * @returns {Record<string,string>}
 */
export function parseHeaderConfig(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const out = {};
    for (const [k, v] of Object.entries(raw)) addHeader(out, k, v);
    return out;
  }
  const text = String(raw ?? '').trim();
  if (!text) return {};
  const out = {};
  if (text.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new Error(`invalid JSON header config: ${e?.message || e}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('header config must be a JSON object of name/value pairs');
    }
    for (const [k, v] of Object.entries(parsed)) addHeader(out, k, v);
    return out;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf(':');
    if (idx <= 0) throw new Error(`invalid header line (expected "Name: value"): ${JSON.stringify(line)}`);
    addHeader(out, line.slice(0, idx), line.slice(idx + 1));
  }
  return out;
}

/** @returns {true|string} true when valid, otherwise the reason it failed. */
async function validateIndex(res) {
  if (res.status !== 200) return `HTTP ${res.status}`;
  const type = res.headers.get('content-type') || 'none';
  const body = await res.text();
  if (!/<html[\s>]/i.test(body)) return `body is not an HTML document (content-type: ${type})`;
  return true;
}

async function validatePing(res) {
  if (res.status !== 200) return `HTTP ${res.status}`;
  const json = await res.json().catch(() => null);
  if (!json) return 'response is not JSON';
  if (json.code !== 0 || typeof json.data !== 'string' || json.data.length === 0) {
    return `unexpected ping envelope (code ${JSON.stringify(json.code)})`;
  }
  return true;
}

async function validateManifest(res) {
  if (res.status !== 200) return `HTTP ${res.status}`;
  const json = await res.json().catch(() => null);
  if (!json) return 'response is not JSON';
  if (typeof json.name !== 'string' || !Array.isArray(json.icons)) return 'unexpected manifest shape';
  return true;
}

export const HEALTH_CHECKS = [
  { name: 'index', path: '/', accept: 'text/html,application/xhtml+xml', validate: validateIndex },
  { name: 'ping', path: '/api/v4/site/ping', accept: 'application/json', validate: validatePing },
  { name: 'manifest', path: '/manifest.json', accept: 'application/json', validate: validateManifest },
];

function probeHeaderVariants(probe, custom) {
  const base = {
    'user-agent': USER_AGENT,
    'cache-control': 'no-cache',
    accept: probe.accept || '*/*',
  };
  const customNames = custom ? Object.keys(custom) : [];
  if (customNames.length === 0) return [base];
  return [{ ...base, ...custom }, base];
}

/**
 * Poll a deployed site until every read-only probe passes or attempts run out.
 * @param {string} baseUrl
 * @param {{ fetchImpl?: typeof fetch, attempts?: number, delayMs?: number, log?: Function, sleep?: Function, headers?: string|Record<string,string> }} [opts]
 * @returns {Promise<{ok: boolean, attempts: number, errors?: string[], usedHeaders?: string[]}>}
 */
export async function checkLiveSite(
  baseUrl,
  { fetchImpl = fetch, attempts = 6, delayMs = 5000, log = console.log, sleep, headers } = {},
) {
  const base = normalizeBaseUrl(baseUrl);
  const custom = parseHeaderConfig(headers);
  const customNames = Object.keys(custom);
  const wait = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let errors = [];
  let usedHeaders = [];
  let fallbackNoted = false;

  if (customNames.length > 0) {
    log(`health check: sending ${customNames.length} custom header(s): ${customNames.join(', ')}`);
  }

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    errors = [];
    usedHeaders = [];
    for (const probe of HEALTH_CHECKS) {
      const variants = probeHeaderVariants(probe, custom);
      let lastError = '';
      let passed = false;
      for (let i = 0; i < variants.length; i += 1) {
        try {
          const res = await fetchImpl(`${base}${probe.path}`, {
            redirect: 'manual',
            headers: variants[i],
          });
          const verdict = await probe.validate(res);
          if (verdict === true) {
            passed = true;
            if (i > 0) {
              usedHeaders.push(probe.name);
              if (!fallbackNoted) {
                fallbackNoted = true;
                log('health check: custom headers were rejected by the site - continuing without them');
              }
            }
            break;
          }
          lastError = `${probe.name}: unexpected response - ${verdict}`;
        } catch (e) {
          lastError = `${probe.name}: ${e?.message || e}`;
        }
      }
      if (!passed) errors.push(lastError || `${probe.name}: unexpected response`);
    }
    if (errors.length === 0) {
      log(`health check passed (${base}) on attempt ${attempt}/${attempts}`);
      return { ok: true, attempts: attempt, usedHeaders };
    }
    log(`health check attempt ${attempt}/${attempts} failed: ${errors.join('; ')}`);
    if (attempt < attempts) await wait(delayMs);
  }
  return { ok: false, attempts, errors, usedHeaders };
}
