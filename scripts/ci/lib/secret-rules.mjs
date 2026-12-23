// Shared secret-detection rules for scripts/secret-scan.mjs and its contract tests.
// Pure data + pure functions: no filesystem, no network, safe to import anywhere.
//
// Adding a rule here makes it active in both the worktree and full-history scans.
// Prefer fixed provider prefixes over generic high-entropy heuristics: the
// latter drowns maintainers in false positives on a codebase full of hashes.

export const STRICT_RULES = [
  // ---- AI / LLM ----
  { name: 'OpenAI key', re: /\bsk-[A-Za-z0-9]{20,}\b/g },
  { name: 'OpenAI admin key', re: /\bsk-admin-[A-Za-z0-9]{20,}\b/g },
  { name: 'OpenAI project key', re: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'Google OAuth client secret', re: /\bGOCSPX-[A-Za-z0-9_-]{24,}\b/g },
  { name: 'HuggingFace token', re: /\bhf_[A-Za-z0-9]{30,}\b/g },
  { name: 'Groq key', re: /\bgsk_[A-Za-z0-9]{40,}\b/g },
  { name: 'xAI key', re: /\bxai-[A-Za-z0-9]{40,}\b/g },
  { name: 'Replicate token', re: /\br8_[A-Za-z0-9]{30,}\b/g },
  { name: 'Perplexity key', re: /\bpplx-[A-Za-z0-9]{30,}\b/g },
  { name: 'Cohere key', re: /\b[A-Za-z0-9]{40}\b(?=.*cohere)/gi },
  // ---- Code hosting / CI / package registries ----
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { name: 'GitHub fine-grained PAT', re: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/g },
  { name: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { name: 'PyPI token', re: /\bpypi-[A-Za-z0-9_-]{50,}\b/g },
  { name: 'Fly.io token', re: /\bFlyV1 [A-Za-z0-9_-]{40,}\b/g },
  { name: 'Linear API key', re: /\blin_api_[A-Za-z0-9]{40,}\b/g },
  { name: 'Notion integration token', re: /\bsecret_[A-Za-z0-9]{43}\b/g },
  // ---- Cloud providers ----
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'AWS secret (ctx)', re: /aws_?secret_?access_?key\s*[:=]\s*["']?[A-Za-z0-9/+=]{40}\b/gi },
  { name: 'Alibaba Cloud AK', re: /\bLTAI[0-9A-Za-z]{12,}\b/g },
  { name: 'Tencent Cloud AK', re: /\bAKID[0-9A-Za-z]{32}\b/g },
  { name: 'Cloudflare global key', re: /\bv1\.0-[A-Za-z0-9_-]{40,}\b/g },
  { name: 'Azure storage account key', re: /\bAccountKey=[A-Za-z0-9+/=]{40,}/gi },
  { name: 'DigitalOcean token', re: /\bdop_v1_[a-f0-9]{64}\b/g },
  // ---- Payment / messaging ----
  { name: 'Stripe live key', re: /\b[sr]k_live_[A-Za-z0-9]{20,}\b/g },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'SendGrid key', re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
  { name: 'Discord bot token', re: /\b[MN][A-Za-z\d]{23,}\.[\w-]{6}\.[\w-]{27}\b/g },
  { name: 'Telegram bot token', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g },
  // ---- Database ----
  { name: 'Neon API key', re: /\bnpg_[A-Za-z0-9]{16,}\b/g },
  { name: 'Postgres URI with password', re: /postgres(?:ql)?:\/\/[^\s'"`:@]{2,}:[^\s'"`@]{6,}@[^\s'"`]+/g },
  { name: 'MySQL URI with password', re: /mysql:\/\/[^\s'"`:@]{2,}:[^\s'"`@]{6,}@[^\s'"`]+/g },
  { name: 'Redis URI with password', re: /rediss?:\/\/[^\s:@]{0,32}:[^\s'"`@]{6,}@[^\s'"`]+/g },
  // ---- Private key / certificate ----
  { name: 'Private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY-----/g },
  // ---- Generic JWT (long enough to be real; short values are fixtures) ----
  { name: 'JWT (long)', re: /\beyJ[A-Za-z0-9_-]{16,}\.eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g },
];

/** Report-only heuristics: legitimate in docs/examples, reserved for review. */
export const HEURISTIC_RULES = [
  { name: 'possible hardcoded password', re: /(?:password|passwd|pwd)\s*[:=]\s*["'][^"'{}<>$\s]{8,}["']/gi },
  { name: 'possible hardcoded secret', re: /(?:secret|token|api_?key|access_?key)\s*[:=]\s*["'][A-Za-z0-9_\-+/=]{16,}["']/gi },
  { name: 'possible credential env assignment', re: /(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY)\s*[:=]\s*["'][A-Za-z0-9_\-+/=]{24,}["']/gi },
];

/** Placeholders, examples and obvious fakes. Add only with a reason. */
export const BENIGN = [
  /REPLACE_WITH/i,
  /your[-_]?(?:token|key|secret|password)/i,
  /example\.(?:com|invalid|org)/i,
  /(?:xxx+|X{4,}|\*{6,}|\.\.\.)/,
  /ep-test\d+/i,
  /ep-(?:xxx|cool-name|example|random|sample|your)/i,
  /:\s*(?:pass|password|pwd|secret|AbCdEf\d*|[xX]+)@/,
  /\$\{\{?\s*[A-Z_]+\s*\}?\}/,
  /process\.env\./,
  /<[A-Z_]+>/,
];

export function matchLine(text, index) {
  const start = text.lastIndexOf('\n', index) + 1;
  const end = text.indexOf('\n', index);
  return text.slice(start, end === -1 ? text.length : end);
}

export function isBenign(match) {
  return BENIGN.some((re) => re.test(match));
}

/** Scan a text blob. Returns [{ kind, rule, value, line }]. */
export function scanText(text) {
  const hits = [];
  for (const [kind, rules] of [['strict', STRICT_RULES], ['heuristic', HEURISTIC_RULES]]) {
    for (const rule of rules) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(text)) !== null) {
        const line = matchLine(text, m.index);
        const benign = kind === 'strict' ? !isBenign(m[0]) : !isBenign(m[0]) && !isBenign(line);
        if (benign && !line.includes('secret-scan:allow')) {
          hits.push({ kind, rule: rule.name, value: m[0], line });
        }
        if (m[0].length === 0) break;
      }
    }
  }
  return hits;
}
