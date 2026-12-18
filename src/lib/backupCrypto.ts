/**
 * 备份快照应用层加密（独立密钥，不依赖「R2 没公开访问」）。
 *
 * 格式 v2（当前写格式）：
 *   magic "CBE2" | salt(16) | IV(12) | AES-GCM(gzip bytes)
 *   密钥 = PBKDF2-HMAC-SHA256(BACKUP_ENCRYPTION_KEY, salt, 100000 次, 32 字节)
 *   AAD = `cloudreve-edge/backup/v2|<day>`
 *
 * v1 只保留读取（历史快照）：
 *   magic "CBE1" | IV(12) | AES-GCM(gzip bytes)
 *   密钥 = SHA-256(`cloudreve-edge/backup/v1:` + secret)（单次无盐摘要，离线爆破
 *   零成本，S16）。新快照不再写 v1。
 *
 * 密钥取自 BACKUP_ENCRYPTION_KEY，与 ENCRYPTION_MASTER_KEY / secret_key 分离；
 * 没配就拒绝写明文快照（fail closed）。
 */
const MAGIC_V1 = new TextEncoder().encode('CBE1');
const MAGIC_V2 = new TextEncoder().encode('CBE2');
const IV_LEN = 12;
const SALT_LEN = 16;
/** Cloudflare Workers 的 PBKDF2 迭代上限是 100000。 */
const PBKDF2_ITERATIONS = 100_000;

async function backupKeyV1(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode('cloudreve-edge/backup/v1:' + secret),
  );
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function backupKeyV2(secret: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptBackup(plain: ArrayBuffer, secret: string, day: string): Promise<ArrayBuffer> {
  if (!secret) throw new Error('BACKUP_ENCRYPTION_KEY is required for encrypted backups');
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN)) as Uint8Array<ArrayBuffer>;
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN)) as Uint8Array<ArrayBuffer>;
  const cipher = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      tagLength: 128,
      additionalData: new TextEncoder().encode(`cloudreve-edge/backup/v2|${day}`),
    },
    await backupKeyV2(secret, salt),
    plain,
  );
  const out = new Uint8Array(MAGIC_V2.length + SALT_LEN + IV_LEN + cipher.byteLength);
  out.set(MAGIC_V2, 0);
  out.set(salt, MAGIC_V2.length);
  out.set(iv, MAGIC_V2.length + SALT_LEN);
  out.set(new Uint8Array(cipher), MAGIC_V2.length + SALT_LEN + IV_LEN);
  return out.buffer;
}

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  if (bytes.byteLength < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) if (bytes[i] !== prefix[i]) return false;
  return true;
}

export async function decryptBackup(
  wrapped: ArrayBuffer,
  secret: string,
  day: string,
): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(wrapped);
  if (startsWith(bytes, MAGIC_V2)) {
    const header = MAGIC_V2.length + SALT_LEN + IV_LEN;
    if (bytes.byteLength < header + 16) throw new Error('Invalid encrypted backup envelope');
    const salt = bytes.slice(MAGIC_V2.length, MAGIC_V2.length + SALT_LEN) as Uint8Array<ArrayBuffer>;
    const iv = bytes.slice(MAGIC_V2.length + SALT_LEN, header) as Uint8Array<ArrayBuffer>;
    return crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        tagLength: 128,
        additionalData: new TextEncoder().encode(`cloudreve-edge/backup/v2|${day}`),
      },
      await backupKeyV2(secret, salt),
      bytes.slice(header),
    );
  }
  if (startsWith(bytes, MAGIC_V1) && bytes.byteLength >= MAGIC_V1.length + IV_LEN + 16) {
    return crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: bytes.slice(MAGIC_V1.length, MAGIC_V1.length + IV_LEN),
        tagLength: 128,
        additionalData: new TextEncoder().encode(`cloudreve-edge/backup/v1|${day}`),
      },
      await backupKeyV1(secret),
      bytes.slice(MAGIC_V1.length + IV_LEN),
    );
  }
  throw new Error('Invalid encrypted backup envelope');
}
