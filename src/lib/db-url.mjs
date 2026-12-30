/**
 * Database connection-string helpers shared by the Worker and the CLI scripts.
 *
 * Single source of truth for:
 *   - URL normalization (quotes / missing scheme / ORM-only params / sslmode);
 *   - driver selection by hostname (Neon HTTP vs standard PostgreSQL wire);
 *   - runtime-specific URL adaptation (Cloudflare Workers sockets cannot do
 *     ALPN or read certificate files, so those params are dropped there).
 *
 * Pure module (no node:* imports) so it can be bundled into the Worker and
 * imported directly by scripts/migrate.mjs, scripts/seed.mjs and
 * scripts/rotate-master-key.mjs.
 */

/**
 * Query parameters used only by ORMs / platform helpers. postgres.js forwards
 * every unrecognized query parameter as a PostgreSQL startup parameter, where
 * the server rejects it with "unrecognized configuration parameter".
 *
 * - schema / pgbouncer / connection_limit / pool_timeout / statement_cache_size
 *   / directconnection / relationmode / uselibpqcompat: Prisma & Supabase
 *   dashboard copy-paste strings.
 * - supabase: Prisma's Supabase shorthand.
 * - workaround: Supabase's `?workaround=supabase-pooler.vercel` suffix from
 *   their Vercel/edge guide (meant for their own client, not the server).
 */
const ORM_ONLY_PARAMS = new Set([
  'schema',
  'pgbouncer',
  'supabase',
  'connection_limit',
  'pool_timeout',
  'statement_cache_size',
  'directconnection',
  'relationmode',
  'uselibpqcompat',
  'workaround',
]);

/**
 * Normalize a connection string coming from env / dashboards.
 *
 * - trims whitespace, BOM and accidental wrapping quotes;
 * - adds `postgres://` when the scheme was omitted;
 * - strips ORM-only query parameters (Prisma/Supabase copy-paste) that
 *   postgres.js would forward to the server as unknown startup parameters;
 * - maps libpq-only sslmode values postgres.js does not special-case
 *   (`no-verify`, `verify-ca`) to a supported mode.
 *
 * Returns the original trimmed string when nothing needs to change, so
 * existing equality checks and logs keep their exact value.
 */
export function normalizeDbUrl(raw) {
  let value = (raw ?? '').toString().replace(/^\uFEFF/, '').trim();
  if (!value) return '';
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }
  let addedScheme = false;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    value = `postgres://${value}`;
    addedScheme = true;
  }
  let u;
  try {
    u = new URL(value);
  } catch {
    return value;
  }
  if (!/^postgres(?:ql)?:$/i.test(u.protocol)) return value;
  let changed = addedScheme;
  for (const key of [...u.searchParams.keys()]) {
    if (ORM_ONLY_PARAMS.has(key.toLowerCase())) {
      u.searchParams.delete(key);
      changed = true;
    }
  }
  const sslmode = u.searchParams.get('sslmode');
  if (sslmode) {
    const lower = sslmode.toLowerCase();
    if (lower === 'no-verify' || lower === 'verify-ca') {
      u.searchParams.set('sslmode', 'require');
      changed = true;
    }
  }
  return changed ? u.toString() : value;
}

/**
 * Validate that a normalized URL actually uses the PostgreSQL protocol.
 * Catches dashboard mistakes early with an actionable message instead of a
 * confusing driver error (`prisma+postgres://`, `mysql://`, ...).
 */
export function assertPostgresUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    // Static message on purpose: error messages are logged by callers, and a
    // connection string (or part of one) must never end up in logs.
    throw new Error('数据库连接串格式无效：需要 postgresql://user:pass@host:5432/db 形式');
  }
  if (!/^postgres(?:ql)?:$/i.test(u.protocol)) {
    if (/prisma/i.test(u.protocol)) {
      throw new Error(
        '不支持的数据库连接串协议：Prisma Accelerate 的 prisma+postgres:// 不支持，请改用 Prisma Postgres 控制台的 pooled.db.prisma.io / db.prisma.io 连接串',
      );
    }
    throw new Error('不支持的数据库连接串协议：仅支持 postgresql://（或 postgres://）');
  }
  return u;
}

/**
 * Guess the driver from the hostname: Neon HTTP for Neon hosts, standard
 * PostgreSQL wire protocol for everything else.
 *
 * Neon's docs moved to neon.com while connection endpoints still use
 * `*.neon.tech`; both are matched so a future hostname switch keeps working.
 */
export function providerOfUrl(url) {
  return /neon\.tech|neon\.build|neon\.com/i.test(url) ? 'neon' : 'postgres';
}

/** Explicit `DB_PROVIDER` value (`neon` / `postgres` / `postgresql` / `pg`). */
export function explicitProvider(value) {
  const v = (value ?? '').toString().trim().replace(/^['"]|['"]$/g, '').toLowerCase();
  if (v === 'neon') return 'neon';
  if (v === 'postgres' || v === 'postgresql' || v === 'pg') return 'postgres';
  return null;
}

/**
 * Hosts where TLS negotiation may be unavailable (local dev, Docker service
 * names, Cloudflare Hyperdrive's local endpoint).
 */
export function isLocalDbHost(hostname) {
  const h = String(hostname ?? '').replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h === '') return true;
  return h.endsWith('.local') || h.includes('hyperdrive') || !h.includes('.');
}

/**
 * Default TLS mode for postgres.js when the connection string has no explicit
 * sslmode/ssl parameter: remote managed providers require TLS, so negotiate it
 * with `prefer` (TLS when offered, plaintext fallback for self-hosted servers
 * without TLS). Local / Hyperdrive endpoints keep postgres.js's plain default.
 */
export function defaultPgSsl(url) {
  try {
    const parsed = new URL(url);
    if (/(?:^|[?&])(?:sslmode|ssl)=/i.test(url)) return undefined;
    return isLocalDbHost(parsed.hostname) ? undefined : 'prefer';
  } catch {
    return undefined;
  }
}

/**
 * Whether two connection strings point at the same logical database.
 *
 * Used to avoid treating a pooled / direct spelling of one database as two
 * separate databases: a domain DB that is really the primary would make
 * `copyAndPurge` delete the rows it just copied, and a "backup" on the same
 * database would TRUNCATE the primary during replication.
 *
 * Handles:
 *   - identical host + database name;
 *   - Neon `-pooler` label suffix (pooled vs direct endpoint of one compute);
 *   - Supabase direct `db.<ref>.supabase.co` vs shared pooler
 *     `aws-*.pooler.supabase.com` with `postgres.<ref>` user for the same ref.
 */
export function sameDatabaseTarget(a, b) {
  if (a === b) return true;
  let ua;
  let ub;
  try {
    ua = new URL(a);
    ub = new URL(b);
  } catch {
    return false;
  }
  if (!/^postgres(?:ql)?:$/i.test(ua.protocol) || !/^postgres(?:ql)?:$/i.test(ub.protocol)) return false;
  const dbName = (u) => {
    try {
      return decodeURIComponent(u.pathname.replace(/^\/+/, '')) || '';
    } catch {
      return u.pathname.replace(/^\/+/, '');
    }
  };
  if (dbName(ua) !== dbName(ub)) return false;
  const canonHost = (h) => h.toLowerCase().replace(/-pooler(?=\.)/, '');
  if (canonHost(ua.hostname) === canonHost(ub.hostname)) return true;
  const supaRef = (u) => {
    const host = u.hostname.toLowerCase();
    const direct = /^db\.([a-z0-9]+)\.supabase\.co$/.exec(host);
    if (direct) return direct[1];
    if (!host.endsWith('.pooler.supabase.com')) return null;
    let user = u.username || '';
    try {
      user = decodeURIComponent(user);
    } catch {
      /* keep raw */
    }
    const m = /^postgres\.([a-z0-9]+)$/.exec(user);
    return m ? m[1] : null;
  };
  const ra = supaRef(ua);
  return Boolean(ra) && ra === supaRef(ub);
}

/**
 * Adapt a postgres.js connection string to runtime limitations.
 *
 * Cloudflare Workers sockets (`cloudflare:sockets`) have two gaps:
 *   - no ALPN, so postgres.js's `sslnegotiation=direct` (PlanetScale's default
 *     dashboard string) throws SSL_NEGOTIATION_NOT_SUPPORTED; drop it so the
 *     driver falls back to the standard SSLRequest upgrade;
 *   - no `getPeerCertificate()`, so the peer certificate cannot be hashed for
 *     SCRAM-SHA-256-PLUS; `channel_binding=require` (Neon's default string)
 *     then fails with CHANNEL_BINDING_REQUIRED. Callers downgrade the driver
 *     option to `prefer` while keeping TLS; this helper reports the flag.
 *   - no filesystem, so client-certificate files (`sslcert`, `sslkey`,
 *     `sslrootcert=<path>`) cannot be read; only `sslrootcert=system` is
 *     supported (postgres.js maps it to verify-full without reading a file).
 *
 * Node runtimes (EdgeOne Pages / Vercel) keep the URL untouched.
 */
export function adaptPgUrlForRuntime(url, options = {}) {
  const workers = options.workers === true;
  const channelBindingRequired = /(?:^|[?&])channel_binding=require(?:&|$)/i.test(url);
  if (!workers) return { url, adjustments: [], channelBindingRequired };
  let u;
  try {
    u = new URL(url);
  } catch {
    return { url, adjustments: [], channelBindingRequired };
  }
  const adjustments = [];
  for (const key of ['sslnegotiation', 'sslcert', 'sslkey']) {
    if (u.searchParams.has(key)) {
      u.searchParams.delete(key);
      adjustments.push(key);
    }
  }
  if (u.searchParams.has('sslrootcert')) {
    const root = (u.searchParams.get('sslrootcert') ?? '').toLowerCase();
    if (root !== 'system') {
      u.searchParams.delete('sslrootcert');
      adjustments.push('sslrootcert');
    }
  }
  return {
    url: adjustments.length > 0 ? u.toString() : url,
    adjustments,
    channelBindingRequired,
  };
}
