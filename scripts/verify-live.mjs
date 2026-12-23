#!/usr/bin/env node
// Read-only post-deploy probe. Exits 0 only when the live site answers every
// health check. Used by deploy scripts and as a standalone verification step.
//
// Usage:
//   node scripts/verify-live.mjs https://pan.example.com
//   node scripts/verify-live.mjs https://pan.example.com --attempts 8 --delay 4000
import { checkLiveSite, normalizeBaseUrl, parseHeaderConfig } from './lib/health-check.mjs';

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const base = positional[0] || process.env.DEPLOY_HEALTHCHECK_URL || '';

function flagValue(name, fallback) {
  const idx = args.indexOf(name);
  if (idx === -1 || !args[idx + 1]) return fallback;
  const n = Number(args[idx + 1]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

if (!base) {
  console.error('missing base URL: pass it as an argument or set DEPLOY_HEALTHCHECK_URL');
  process.exit(2);
}

const attempts = flagValue('--attempts', 6);
const delayMs = flagValue('--delay', 5000);

try {
  normalizeBaseUrl(base);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}

let headers;
try {
  headers = parseHeaderConfig(process.env.DEPLOY_HEALTHCHECK_HEADERS || process.env.EO_HEALTHCHECK_HEADERS || '');
} catch (e) {
  console.error(`invalid health-check header config: ${e?.message || e}`);
  process.exit(2);
}

const result = await checkLiveSite(base, { attempts, delayMs, headers });
if (!result.ok) {
  console.error(`health check failed after ${result.attempts} attempts: ${(result.errors || []).join('; ')}`);
  process.exit(1);
}
console.log(`live site OK: ${base}`);
