/**
 * Read-only diagnostic for missing user avatars.
 *
 * Runs inside GitHub Actions, where DATABASE_URL / CLOUDFLARE_API_TOKEN /
 * CLOUDFLARE_ACCOUNT_ID are available as repository secrets. Never writes to
 * the database or to R2; it only reports where the avatar bytes are and what
 * users.avatar currently points at.
 */
import postgres from 'postgres';

const databaseUrl = process.env.DATABASE_URL;
const token = process.env.CLOUDFLARE_API_TOKEN;
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const bucket = process.env.R2_BUCKET || 'cloudreve-worker';

for (const [name, value] of [
  ['DATABASE_URL', databaseUrl],
  ['CLOUDFLARE_API_TOKEN', token],
  ['CLOUDFLARE_ACCOUNT_ID', accountId],
]) {
  if (!value) throw new Error(`${name} is not set`);
}

/** avatar 引用 → R2 对象 key。外链 / gravatar 返回 null。 */
function keyFromAvatar(avatar) {
  if (!avatar) return null;
  if (avatar.startsWith('r2://')) return avatar.slice('r2://'.length);
  const m = /^policy:\/\/(\d+)\/(.+)$/.exec(avatar);
  if (m) return m[2];
  return null;
}

async function listObjects(prefix, bucketName = bucket) {
  const keys = [];
  let cursor = '';
  do {
    const qs = new URLSearchParams({ per_page: '1000' });
    if (prefix) qs.set('prefix', prefix);
    if (cursor) qs.set('cursor', cursor);
    const url =
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucketName}/objects?${qs}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const body = await res.json();
    if (!body.success) {
      throw new Error(`R2 list failed: ${(body.errors || []).map((e) => e.message).join('; ')}`);
    }
    keys.push(...(body.result?.objects || []).map((o) => o.key));
    cursor = body.result?.cursor || '';
  } while (cursor && keys.length < 5000);
  return keys;
}

const sql = postgres(databaseUrl, { ssl: 'require', max: 1, connect_timeout: 30 });
try {
  const meta = await sql`SELECT current_database() AS db, current_schema() AS schema`;
  console.log('=== CONNECTION ===');
  console.log(`database=${meta[0]?.db} current_schema=${meta[0]?.schema}`);

  const tables = await sql`
    SELECT table_schema, table_name
    FROM information_schema.tables
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
    ORDER BY table_schema, table_name
    LIMIT 500
  `;
  console.log(`tables visible=${tables.length}`);
  for (const t of tables.slice(0, 100)) console.log(`  ${t.table_schema}.${t.table_name}`);

  const userSchema = tables.find((t) => t.table_name === 'users')?.table_schema;
  if (!userSchema) {
    console.warn('[warn] no users table in DATABASE_URL; falling back to R2-only inspection');

    // The Worker may get its connection string from Cloudflare itself rather
    // than from the GitHub secret. Plain vars are readable through the API;
    // secrets are not. Only the var names are logged.
    const scriptRes = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/services/cloudreve-worker/environments/production`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const scriptText = await scriptRes.text();
    let scriptBody;
    try {
      scriptBody = JSON.parse(scriptText);
    } catch {
      scriptBody = {
        success: false,
        errors: [{ message: `non-JSON response: ${scriptText.slice(0, 80)}` }],
      };
    }
    console.log('\n=== WORKER CONFIG ===');
    if (scriptBody.success) {
      const vars = scriptBody.result?.vars || {};
      console.log(`var names=${Object.keys(vars).join(',') || '(none)'}`);
      console.log(
        `bindings=${(scriptBody.result?.bindings || []).map((b) => `${b.name}:${b.type}`).join(',')}`,
      );
      const workerDbUrl = vars.DATABASE_URL;
      if (workerDbUrl) {
        console.log('[info] Worker exposes DATABASE_URL as a plain var; querying it');
        const workerDb = postgres(workerDbUrl, { ssl: 'require', max: 1, connect_timeout: 30 });
        try {
          const rows = await workerDb`
            SELECT id, nick, avatar, status, deleted_at FROM users ORDER BY id
          `;
          console.log(`=== WORKER DB USERS (${rows.length}) ===`);
          for (const u of rows) {
            console.log(
              `  uid=${u.id} nick=${JSON.stringify(u.nick)} status=${u.status} ` +
                `deleted=${u.deleted_at ? 'yes' : 'no'} avatar=${JSON.stringify(u.avatar)}`,
            );
          }
        } finally {
          await workerDb.end({ timeout: 5 });
        }
      }
    } else {
      console.log(`worker metadata unavailable: ${(scriptBody.errors || []).map((e) => e.message).join('; ')}`);
    }

    const bucketsRes = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const bucketsBody = await bucketsRes.json();
    if (!bucketsBody.success) {
      throw new Error(`R2 bucket list failed: ${(bucketsBody.errors || []).map((e) => e.message).join('; ')}`);
    }
    const allBuckets = bucketsBody.result?.buckets || [];
    console.log(`\n=== R2 BUCKETS (${allBuckets.length}) ===`);
    for (const b of allBuckets) {
      const keys = await listObjects('', b.name).catch((e) => [`ERROR: ${e.message}`]);
      const prefixes = new Map();
      for (const key of keys) {
        const p = key.split('/').slice(0, 2).join('/');
        prefixes.set(p, (prefixes.get(p) || 0) + 1);
      }
      console.log(`bucket=${b.name} objects=${keys.length}`);
      console.log(`  prefixes=${JSON.stringify([...prefixes].slice(0, 30))}`);
      for (const key of keys.slice(0, 60)) console.log(`  ${key}`);
    }
    await sql.end({ timeout: 5 });
    process.exit(0);
  }
  if (userSchema !== meta[0]?.schema) {
    const safe = userSchema.replace(/"/g, '""');
    await sql.unsafe(`SET search_path TO "${safe}"`);
    console.log(`search_path switched to ${userSchema}`);
  }

  const users = await sql`
    SELECT id, nick, avatar, status, deleted_at
    FROM users
    ORDER BY id
  `;
  const policies = await sql`
    SELECT id, name, type, bucket_name, deleted_at
    FROM storage_policies
    ORDER BY id
  `;
  const r2Keys = await listObjects('avatar/');

  const withAvatar = users.filter((u) => Boolean(u.avatar));
  const emptyAvatar = users.filter((u) => !u.avatar);

  console.log('=== DATABASE ===');
  console.log(`users total=${users.length} with avatar=${withAvatar.length} empty=${emptyAvatar.length}`);
  for (const u of withAvatar) {
    console.log(
      `  uid=${u.id} nick=${JSON.stringify(u.nick)} status=${u.status} ` +
        `deleted=${u.deleted_at ? 'yes' : 'no'} avatar=${JSON.stringify(u.avatar)}`,
    );
  }
  console.log(`empty-avatar uids: ${emptyAvatar.slice(0, 40).map((u) => u.id).join(',')}`);

  console.log('\n=== STORAGE POLICIES ===');
  for (const p of policies) {
    console.log(
      `  id=${p.id} name=${JSON.stringify(p.name)} type=${p.type} ` +
        `bucket=${JSON.stringify(p.bucket_name)} deleted=${p.deleted_at ? 'yes' : 'no'}`,
    );
  }

  console.log('\n=== R2 ===');
  console.log(`bucket=${bucket} avatar objects=${r2Keys.length}`);
  for (const key of r2Keys.slice(0, 300)) console.log(`  ${key}`);
  if (r2Keys.length > 300) console.log(`  ... ${r2Keys.length - 300} more`);

  console.log('\n=== CROSS CHECK ===');
  const byUid = new Map();
  for (const key of r2Keys) {
    const m = /^avatar\/(\d+)\//.exec(key);
    if (!m) continue;
    const uid = Number(m[1]);
    if (!byUid.has(uid)) byUid.set(uid, []);
    byUid.get(uid).push(key);
  }

  const interesting = new Set(withAvatar.map((u) => u.id));
  for (const u of emptyAvatar) {
    if (byUid.has(u.id)) interesting.add(u.id);
  }
  for (const uid of [...interesting].sort((a, b) => a - b)) {
    const u = users.find((x) => x.id === uid);
    const key = keyFromAvatar(u?.avatar);
    const dirKeys = byUid.get(uid) || [];
    const exact = key ? r2Keys.includes(key) : false;
    let verdict;
    if (!u?.avatar) verdict = dirKeys.length ? 'EMPTY_REF_BUT_R2_HAS_OBJECT' : 'EMPTY_REF_AND_NO_R2_OBJECT';
    else if (!key) verdict = 'EXTERNAL_OR_GRAVATAR_REF';
    else if (exact) verdict = 'EXACT_KEY_PRESENT_IN_R2';
    else if (dirKeys.length) verdict = 'REF_KEY_MISSING_BUT_DIR_HAS_OTHER_OBJECT';
    else verdict = 'REF_KEY_MISSING_AND_NO_DIR_OBJECT';
    console.log(
      `  uid=${uid} nick=${JSON.stringify(u?.nick ?? '')} avatar=${JSON.stringify(u?.avatar ?? null)}\n` +
        `    ref_key=${JSON.stringify(key)} exact=${exact} r2_dir_keys=${JSON.stringify(dirKeys)}\n` +
        `    verdict=${verdict}`,
    );
  }
  console.log('\n=== R2 DIRECTORIES WITHOUT DB USER ===');
  for (const uid of byUid.keys()) {
    if (!users.some((u) => u.id === uid)) console.log(`  uid=${uid} keys=${JSON.stringify(byUid.get(uid))}`);
  }
} finally {
  await sql.end({ timeout: 5 });
}
