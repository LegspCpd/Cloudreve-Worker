// Decide whether a deployment should carry the built-in R2 binding.
//
// R2 is optional: an account with no R2 enabled must still be able to deploy.
// A [[r2_buckets]] entry naming a bucket that does not exist is fatal to
// `wrangler deploy` (code 10085), so the binding may only be present when the
// bucket is usable. This module keeps that decision pure so it can be tested
// without touching wrangler or the real account.

export const R2_BUCKET = 'cloudreve-worker';

/**
 * @param {object} args
 * @param {''|'0'|'1'} args.mode  R2_BIND env value
 * @param {boolean} args.bucketExists  authoritative result of `r2 bucket list`
 * @param {boolean} args.createSucceeded  whether `r2 bucket create` succeeded
 * @param {string} [args.createOutput]  combined create output, for 10041 detection
 * @returns {{ bind: boolean, error?: string }}
 */
export function decideR2Binding({ mode, bucketExists, createSucceeded, createOutput = '' }) {
  if (mode === '0') return { bind: false };

  const exists = bucketExists || createSucceeded || /already exists|10041/i.test(createOutput);

  if (exists) return { bind: true };

  // R2_BIND=1 explicitly asked for R2; do not silently deploy differently.
  if (mode === '1') {
    return { bind: false, error: 'R2_BIND=1 but the bucket is unavailable; cannot deploy with R2 bound.' };
  }

  // auto (unset): no usable bucket on this account -> deploy without R2.
  return { bind: false };
}

/**
 * Strip the [[r2_buckets]] table from wrangler.toml text.
 *
 * Line-based on purpose: a regex like `[^[]*(?=\n\[)` stops early on a `[` in
 * a comment (`# [vars]`), which is exactly what the real config has right after
 * the R2 block — so it silently matched nothing and the fatal binding survived.
 */
export function stripR2Binding(toml) {
  const nl = toml.includes('\r\n') ? '\r\n' : '\n';
  const lines = toml.split(/\r?\n/);
  const out = [];
  let skipping = false;
  for (const line of lines) {
    if (/^\s*\[\[r2_buckets\]\]\s*$/.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping) {
      // The block's fields are `binding` and `bucket_name` followed by a blank
      // line. Stop there — the lines after are unrelated comments/config that
      // must survive (they include the multi-kv markers setup-kv.mjs relies on).
      if (/^\s*$/.test(line) || /^\s*\[{1,2}[^\]]+\]{1,2}\s*$/.test(line)) skipping = false;
      else continue; // drop binding fields only
    }
    out.push(line);
  }
  return out.join(nl);
}

/** Append a [[r2_buckets]] block if one is not already present. */
export function addR2Binding(toml, bucket = R2_BUCKET) {
  if (/^\[\[r2_buckets\]\]/m.test(toml)) return toml;
  return `${toml.trimEnd()}\n\n[[r2_buckets]]\nbinding = "R2"\nbucket_name = "${bucket}"\n`;
}
