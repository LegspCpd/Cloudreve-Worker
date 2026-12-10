/**
 * 验证备份快照可解密、可 gunzip（不打印内容，避免密钥/密码进日志）。
 * 用法：BACKUP_ENCRYPTION_KEY=xxx node scripts/verify-backup.mjs backups/2026-12-10/snapshot.cbe1
 */
import { readFileSync } from 'node:fs';
import { createHash, createDecipheriv } from 'node:crypto';

const file = process.argv[2];
const secret = process.env.BACKUP_ENCRYPTION_KEY;
if (!file || !secret) {
  console.error('usage: BACKUP_ENCRYPTION_KEY=... node scripts/verify-backup.mjs <snapshot.cbe1>');
  process.exit(2);
}
const raw = readFileSync(file);
const day = /backups\/(\d{4}-\d{2}-\d{2})\//.exec(file.replace(/\\/g, '/'))?.[1] ?? '';
if (raw.subarray(0, 4).toString() !== 'CBE1') throw new Error('Invalid backup magic');
const key = createHash('sha256').update('cloudreve-edge/backup/v1:' + secret).digest();
const iv = raw.subarray(4, 16);
const tag = raw.subarray(raw.length - 16);
const decipher = createDecipheriv('aes-256-gcm', key, iv);
decipher.setAuthTag(tag);
decipher.setAAD(Buffer.from(`cloudreve-edge/backup/v1|${day}`));
const gz = Buffer.concat([decipher.update(raw.subarray(16, raw.length - 16)), decipher.final()]);
const { gunzipSync } = await import('node:zlib');
const json = JSON.parse(gunzipSync(gz).toString('utf8'));
console.log(`ok: ${file}`);
console.log(`  day=${day} takenAt=${json.takenAt} tables=${Object.keys(json.tables ?? {}).length}`);
console.log(`  format=${json.format} truncated=${Object.entries(json.tables ?? {}).filter(([, v]) => v.truncated).length}`);
