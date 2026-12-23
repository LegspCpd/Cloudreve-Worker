// Shared post-deploy health probe used by the deploy scripts and workflows.
//
// Read-only on purpose: it never registers users or mutates any data. It only
// verifies that the live site is serving the HTML shell and that the public
// Worker API still answers with the standard envelope, so a deploy that broke
// routing, the database binding or the asset bundle is caught immediately.

/** Strip trailing slashes from a base URL. */
export function normalizeBaseUrl(input) {
  const base = String(input ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/i.test(base)) {
    throw new Error(`invalid health-check base URL: ${JSON.stringify(input)}`);
  }
  return base;
}

function defaultValidateIndex(res) {
  return (async () => {
    if (res.status !== 200) return false;
    const type = res.headers.get('content-type') || '';
    const body = await res.text();
    return /text\/html/i.test(type) && /<html[\s>]/i.test(body);
  })();
}

async function defaultValidatePing(res) {
  if (res.status !== 200) return false;
  const json = await res.json().catch(() => null);
  return !!json && json.code === 0 && typeof json.data === 'string' && json.data.length > 0;
}

async function defaultValidateManifest(res) {
  if (res.status !== 200) return false;
  const json = await res.json().catch(() => null);
  return !!json && typeof json.name === 'string' && Array.isArray(json.icons);
}

export const HEALTH_CHECKS = [
  { name: 'index', path: '/', validate: defaultValidateIndex },
  { name: 'ping', path: '/api/v4/site/ping', validate: defaultValidatePing },
  { name: 'manifest', path: '/manifest.json', validate: defaultValidateManifest },
];

/**
 * Poll a deployed site until every read-only probe passes or attempts run out.
 * @returns {Promise<{ok: boolean, attempts: number, errors?: string[]}>}
 */
export async function checkLiveSite(
  baseUrl,
  { fetchImpl = fetch, attempts = 6, delayMs = 5000, log = console.log, sleep } = {},
) {
  const base = normalizeBaseUrl(baseUrl);
  const wait = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let errors = [];

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    errors = [];
    for (const probe of HEALTH_CHECKS) {
      try {
        const res = await fetchImpl(`${base}${probe.path}`, {
          redirect: 'manual',
          headers: { 'cache-control': 'no-cache' },
        });
        const passed = await probe.validate(res);
        if (!passed) errors.push(`${probe.name}: unexpected response (HTTP ${res.status})`);
      } catch (e) {
        errors.push(`${probe.name}: ${e?.message || e}`);
      }
    }
    if (errors.length === 0) {
      log(`health check passed (${base}) on attempt ${attempt}/${attempts}`);
      return { ok: true, attempts: attempt };
    }
    log(`health check attempt ${attempt}/${attempts} failed: ${errors.join('; ')}`);
    if (attempt < attempts) await wait(delayMs);
  }
  return { ok: false, attempts, errors };
}
