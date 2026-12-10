/**
 * v2 文件加密：分块 AES-256-GCM（AEAD），带密文完整性。
 *
 * 格式（每块独立，可随机访问 + Range）：
 *   [u32 LE 密文长度][AES-GCM 密文 + 16 字节 tag]
 *   明文块 64KiB；IV 由文件 12 字节 IV 与 8 字节大端块序号异或得到；
 *   AAD = `cloudreve-edge/aead/v2|fileId|blockIndex`，所以密文跨文件、
 *   跨块搬运都会被检测出来。
 *
 * 兼容策略：
 *   - v1（AES-256-CTR + 上游前端）保持**只读**，不再用于新文件；
 *   - v2 只由服务端生成 meta 时使用；官方前端目前仍以 v1 加密上传，
 *     因此新格式默认关闭，需显式选择（encryption_algorithm=aes-256-gcm-chunked）；
 *   - 完整性失败一律抛 `IntegrityError`，绝不把损坏明文当正常文件返回。
 */
import { EncryptionCipher, type EncryptMetadata } from '../db/types';
import { base64ToBytes, bytesToBase64 } from './crypto';

export const AEAD_CHUNK_SIZE = 64 * 1024;
const TAG_LEN = 16;
const HEADER_LEN = 4;
const MAX_FRAME = AEAD_CHUNK_SIZE + TAG_LEN;

export class IntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrityError';
  }
}

/** 为 v2 生成元数据（12 字节随机 IV）。 */
export function randomAeadMetadata(fileId: string): EncryptMetadata {
  const key = new Uint8Array(32);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(key);
  crypto.getRandomValues(iv);
  return {
    algorithm: EncryptionCipher.Aes256GcmChunked,
    version: 2,
    file_id: fileId,
    key_plain_text: bytesToBase64(key),
    iv: bytesToBase64(iv),
  };
}

export async function importAeadKey(
  meta: EncryptMetadata,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  if (meta.algorithm !== EncryptionCipher.Aes256GcmChunked || meta.version !== 2) {
    throw new IntegrityError('Unsupported encryption format');
  }
  const keyBytes = base64ToBytes(meta.key_plain_text ?? '');
  const iv = base64ToBytes(meta.iv);
  if (keyBytes.byteLength !== 32 || iv.byteLength !== 12) {
    throw new IntegrityError('Corrupted encryption metadata');
  }
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [usage]);
}

function nonceFor(iv: Uint8Array<ArrayBuffer>, index: number): Uint8Array<ArrayBuffer> {
  const nonce = new Uint8Array(iv.slice(0, 12)) as Uint8Array<ArrayBuffer>;
  let n = BigInt(index);
  for (let i = 11; i >= 4; i -= 1) {
    nonce[i] ^= Number(n & 0xffn);
    n >>= 8n;
  }
  return nonce;
}

function aadFor(fileId: string, index: number): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`cloudreve-edge/aead/v2|${fileId}|${index}`) as Uint8Array<ArrayBuffer>;
}

/** 明文流 → 带标签的密文帧流（不整包入内存）。 */
export function encryptAeadStream(
  body: ReadableStream<Uint8Array>,
  key: CryptoKey,
  meta: EncryptMetadata,
): ReadableStream<Uint8Array> {
  const iv = base64ToBytes(meta.iv) as Uint8Array<ArrayBuffer>;
  const fileId = meta.file_id ?? '';
  const reader = body.getReader();
  let index = 0;
  let carry = new Uint8Array(0) as Uint8Array<ArrayBuffer>;
  const join = (a: Uint8Array, b: Uint8Array) => {
    const out = new Uint8Array(a.byteLength + b.byteLength) as Uint8Array<ArrayBuffer>;
    out.set(a, 0); out.set(b, a.byteLength); return out;
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const { done, value } = await reader.read();
        const src = value instanceof Uint8Array ? value : new Uint8Array(value ?? []);
        carry = join(carry, src);
        if (!done && carry.byteLength < AEAD_CHUNK_SIZE) continue;
        if (carry.byteLength === 0) { controller.close(); return; }
        const chunk = carry.slice(0, AEAD_CHUNK_SIZE);
        carry = carry.slice(AEAD_CHUNK_SIZE);
        const cipher = new Uint8Array(
          await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: nonceFor(iv, index), additionalData: aadFor(fileId, index), tagLength: 128 },
            key, chunk,
          ),
        ) as Uint8Array<ArrayBuffer>;
        const header = new Uint8Array(HEADER_LEN) as Uint8Array<ArrayBuffer>;
        new DataView(header.buffer).setUint32(0, cipher.byteLength, true);
        controller.enqueue(join(header, cipher));
        index += 1;
        // 一次 pull 只产出一块，保持背压
        if (!done) return;
      }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}

/**
 * 密文帧流 → 明文流；任意字节区间可由 startByte/endByte 指定，
 * 只读取覆盖区间的帧（Range 不需要整文件）。
 * tag 校验失败立即抛 IntegrityError。
 */
export function decryptAeadStream(
  body: ReadableStream<Uint8Array>,
  key: CryptoKey,
  meta: EncryptMetadata,
  range?: { start: number; end?: number },
): ReadableStream<Uint8Array> {
  const iv = base64ToBytes(meta.iv) as Uint8Array<ArrayBuffer>;
  const fileId = meta.file_id ?? '';
  const reader = body.getReader();
  let index = Math.floor((range?.start ?? 0) / AEAD_CHUNK_SIZE);
  let skip = (range?.start ?? 0) % AEAD_CHUNK_SIZE;
  let emitted = 0;
  let buf = new Uint8Array(0) as Uint8Array<ArrayBuffer>;
  const join = (a: Uint8Array, b: Uint8Array) => {
    const out = new Uint8Array(a.byteLength + b.byteLength) as Uint8Array<ArrayBuffer>;
    out.set(a, 0); out.set(b, a.byteLength); return out;
  };
  const want = range ? (range.end === undefined ? Infinity : range.end - range.start + 1) : Infinity;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (emitted < want) {
        while (buf.byteLength < HEADER_LEN) {
          const { done, value } = await reader.read();
          if (done) {
            if (buf.byteLength > 0) throw new IntegrityError('Truncated encrypted frame header');
            controller.close(); return;
          }
          buf = join(buf, value instanceof Uint8Array ? value : new Uint8Array(value));
        }
        const len = new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0, true);
        if (len < TAG_LEN || len > MAX_FRAME) throw new IntegrityError('Invalid encrypted frame size');
        while (buf.byteLength < HEADER_LEN + len) {
          const { done, value } = await reader.read();
          if (done) throw new IntegrityError('Truncated encrypted frame');
          buf = join(buf, value instanceof Uint8Array ? value : new Uint8Array(value));
        }
        const frame = buf.slice(HEADER_LEN, HEADER_LEN + len);
        buf = buf.slice(HEADER_LEN + len);
        let plain: Uint8Array;
        try {
          plain = new Uint8Array(
            await crypto.subtle.decrypt(
              { name: 'AES-GCM', iv: nonceFor(iv, index), additionalData: aadFor(fileId, index), tagLength: 128 },
              key, frame,
            ),
          );
        } catch {
          throw new IntegrityError(`Encrypted data failed integrity verification (block ${index})`);
        }
        index += 1;
        const take = plain.slice(skip, Math.min(plain.byteLength, skip + (want - emitted)));
        skip = 0;
        if (take.byteLength > 0) { controller.enqueue(take); emitted += take.byteLength; }
        if (take.byteLength < plain.byteLength - (emitted === want ? 0 : 0) && emitted >= want) controller.close();
        return;
      }
      controller.close();
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}
