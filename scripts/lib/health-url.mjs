// Resolve which post-deploy health-check URL applies to one EdgeOne deploy.
//
// Three URL variables exist because a project can host a China site and an
// international site with different domains:
//   EO_CN_HEALTHCHECK_URL   China site (edgeone.cloud.tencent.com)
//   EO_GOL_HEALTHCHECK_URL  International site (pages.edgeone.ai)
//   EO_HEALTHCHECK_URL      shared fallback for either site
//
// Only one of the three may be configured. Resolution order:
//   1. DEPLOY_HEALTHCHECK_URL          explicit override (manual runs, tests)
//   2. site-specific variable          EO_CN_* for china, EO_GOL_* otherwise
//   3. EO_HEALTHCHECK_URL              shared value
//   4. exactly one of the three set    use it for whichever target is deploying
//   5. EDGEONE_HEALTHCHECK_URL         legacy variable name
//
// Step 4 is what keeps a single configured variable useful: when only one of
// the three is present it is applied to the site actually being deployed
// instead of silently skipping the probe because the other two are empty.
//
// Pure function, no network and no side effects so it is contract-testable.

const EO_URL_VARS = ['EO_CN_HEALTHCHECK_URL', 'EO_GOL_HEALTHCHECK_URL', 'EO_HEALTHCHECK_URL'];

/**
 * @param {string} region 'china' | 'global' (or anything not 'china')
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ url: string, source: string }}
 */
export function resolveEdgeOneHealthUrl(region, env = process.env) {
  const read = (name) => String(env[name] ?? '').trim();
  const isChina = String(region ?? '').trim().toLowerCase() === 'china';

  const explicit = read('DEPLOY_HEALTHCHECK_URL');
  if (explicit) return { url: explicit, source: 'DEPLOY_HEALTHCHECK_URL' };

  const siteVar = isChina ? 'EO_CN_HEALTHCHECK_URL' : 'EO_GOL_HEALTHCHECK_URL';
  const site = read(siteVar);
  if (site) return { url: site, source: siteVar };

  const shared = read('EO_HEALTHCHECK_URL');
  if (shared) return { url: shared, source: 'EO_HEALTHCHECK_URL' };

  const configured = EO_URL_VARS.map((name) => ({ name, value: read(name) })).filter((x) => x.value);
  if (configured.length === 1) {
    return { url: configured[0].value, source: `${configured[0].name} (only EO health URL configured)` };
  }

  const legacy = read('EDGEONE_HEALTHCHECK_URL');
  if (legacy) return { url: legacy, source: 'EDGEONE_HEALTHCHECK_URL' };

  return { url: '', source: '' };
}

/**
 * Human-readable note when the resolved URL came from a different site's
 * variable than the one being deployed, or when several were set (ambiguity).
 */
export function describeHealthUrlChoice(region, env = process.env) {
  const isChina = String(region ?? '').trim().toLowerCase() === 'china';
  const read = (name) => String(env[name] ?? '').trim();
  const siteVar = isChina ? 'EO_CN_HEALTHCHECK_URL' : 'EO_GOL_HEALTHCHECK_URL';
  const chosen = resolveEdgeOneHealthUrl(region, env);
  if (!chosen.url) return 'no EO health-check URL configured';
  if (chosen.source.startsWith(siteVar)) return `using ${chosen.source}`;
  const total = EO_URL_VARS.filter((n) => read(n)).length;
  if (total === 1 && !chosen.source.startsWith('DEPLOY_HEALTHCHECK_URL')) {
    return `only ${chosen.source.split(' ')[0]} is set; using it for the ${isChina ? 'China' : 'international'} site`;
  }
  if (chosen.source === 'EO_HEALTHCHECK_URL') return 'using shared EO_HEALTHCHECK_URL';
  return `using ${chosen.source}`;
}
