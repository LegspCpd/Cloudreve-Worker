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
/** 每帧固定开销：4 字节长度头 + 16 字节认证标签。 */
const FRAME_OVERHEAD = HEADER_LEN + TAG_LEN;
const MAX_FRAME = AEAD_CHUNK_SIZE + TAG_LEN;

/**
 * 明文块序号 → 该块密文帧在对象里的起始字节偏移。
 *
 * 依赖一个事实：除最后一块外所有块都是满 64KiB，所以第 i 帧的偏移恒为
 * `i * (64KiB + 20)`，与前面各块实际明文长度无关。
 *
 * ⚠️ 这里绝不能用明文偏移去算存 Range —— 密文每块比明文多 20 字节，
 * 从第二块开始就错位了（曾这样写过，导致非首块的 Range 必然验签失败）。
 */
export function aeadFrameOffset(blockIndex: number): number {
  return blockIndex * (AEAD_CHUNK_SIZE + FRAME_OVERHEAD);
}

/** 明文总长度 → 密文总长度（用于把 Range 右端钳到对象末尾）。 */
export function aeadCipherLength(plainLength: number): number {
  if (plainLength <= 0) return 0;
  return plainLength + FRAME_OVERHEAD * Math.ceil(plainLength / AEAD_CHUNK_SIZE);
}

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
 * 解密窗口。**块序号必须由调用方显式给出**，不能从流内相对偏移反推：
 * Range 请求只把「覆盖区间」那几帧的密文喂进来，流里第一帧并不是文件第 0 块。
 */
export interface AeadReadWindow {
  /** 流中第一帧对应的明文块序号。 */
  firstBlock: number;
  /** 从第一帧解密出的明文里丢弃多少字节（对齐 Range 起点）。 */
  skip: number;
  /** 需要的明文总字节数；`Infinity` 表示读到流末。 */
  take: number;
}

/**
 * 密文帧流 → 明文流。不传 `window` 就是整文件解密。
 *
 * tag 校验失败立即抛 IntegrityError；流提前结束但还差字节时也抛错
 * （截断不能被当成正常 EOF，否则上层会把残缺内容当完整文件返回）。
 */
export function decryptAeadStream(
  body: ReadableStream<Uint8Array>,
  key: CryptoKey,
  meta: EncryptMetadata,
  window?: AeadReadWindow,
  /**
   * 整文件解密时已知的明文总长度（S17）。
   *
   * 帧格式本身没有「最后一帧」标记：密文恰好在帧边界被截断时，读完最后一帧
   * 就是 EOF，与正常结尾无法区分。传入期望长度后，EOF 时校验实际解出的明文
   * 字节数必须相等，少一段立即抛 IntegrityError，不能当完整文件返回。
   */
  expectedSize?: number,
): ReadableStream<Uint8Array> {
  const iv = base64ToBytes(meta.iv) as Uint8Array<ArrayBuffer>;
  const fileId = meta.file_id ?? '';
  const reader = body.getReader();

  let index = window?.firstBlock ?? 0;
  let skip = window?.skip ?? 0;
  const want = window?.take ?? Infinity;
  let emitted = 0;
  let buf = new Uint8Array(0) as Uint8Array<ArrayBuffer>;
  const join = (a: Uint8Array, b: Uint8Array) => {
    const out = new Uint8Array(a.byteLength + b.byteLength) as Uint8Array<ArrayBuffer>;
    out.set(a, 0);
    out.set(b, a.byteLength);
    return out;
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (emitted >= want) {
          controller.close();
          return;
        }
        while (buf.byteLength < HEADER_LEN) {
          const { done, value } = await reader.read();
          if (done) {
            // 整文件读取：正常 EOF（但帧边界截断与正常结尾同形，下面按
            // expectedSize 校验）；带 take 的窗口：帧头都没凑齐 = 截断
            if (buf.byteLength > 0) throw new IntegrityError('Truncated encrypted frame header');
            if (want === Infinity) {
              if (expectedSize !== undefined && emitted !== expectedSize) {
                throw new IntegrityError(
                  `Encrypted stream ended early: expected ${expectedSize} bytes, got ${emitted}`,
                );
              }
              controller.close();
            } else throw new IntegrityError('Encrypted stream ended before the requested range');
            return;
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
              key,
              frame,
            ),
          );
        } catch {
          throw new IntegrityError(`Encrypted data failed integrity verification (block ${index})`);
        }
        index += 1;

        const take = Math.min(plain.byteLength - skip, want - emitted);
        if (take > 0) {
          controller.enqueue(plain.slice(skip, skip + take));
          emitted += take;
        }
        skip = 0;
        // 一次 pull 只产出一块，保持背压
        return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
