/**
 * 备份快照应用层加密（独立密钥，不依赖「R2 没公开访问」）。
 *
 * 格式：magic "CBE1" | IV(12) | AES-GCM(gzip bytes)，AAD = 日期 + 格式版本。
 * 密钥取自 BACKUP_ENCRYPTION_KEY，与 ENCRYPTION_MASTER_KEY / secret_key 分离；
 * 没配就拒绝写明文快照（fail closed）。
 */
const MAGIC = new TextEncoder().encode('CBE1');
const IV_LEN = 12;

async function backupKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode('cloudreve-edge/backup/v1:' + secret),
  );
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptBackup(plain: ArrayBuffer, secret: string, day: string): Promise<ArrayBuffer> {
  if (!secret) throw new Error('BACKUP_ENCRYPTION_KEY is required for encrypted backups');
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
  const cipher = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM', iv, tagLength: 128,
      additionalData: new TextEncoder().encode(`cloudreve-edge/backup/v1|${day}`),
    },
    await backupKey(secret), plain,
  );
  const out = new Uint8Array(MAGIC.length + IV_LEN + cipher.byteLength);
  out.set(MAGIC, 0); out.set(iv, MAGIC.length); out.set(new Uint8Array(cipher), MAGIC.length + IV_LEN);
  return out.buffer;
}

export async function decryptBackup(
  wrapped: ArrayBuffer, secret: string, day: string,
): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(wrapped);
  if (bytes.byteLength < MAGIC.length + IV_LEN + 16 ||
      !MAGIC.every((v, i) => bytes[i] === v)) {
    throw new Error('Invalid encrypted backup envelope');
  }
  return crypto.subtle.decrypt(
    {
      name: 'AES-GCM', iv: bytes.slice(MAGIC.length, MAGIC.length + IV_LEN), tagLength: 128,
      additionalData: new TextEncoder().encode(`cloudreve-edge/backup/v1|${day}`),
    },
    await backupKey(secret), bytes.slice(MAGIC.length + IV_LEN),
  );
}
