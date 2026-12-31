/**
 * 文件客户端加密的对称原语（AES-256-CTR）。
 *
 * 与上游前端 `component/Uploader/core/uploader/encrypt/blob.ts` 的 EncryptedBlob
 * 完全对称：
 *   - 密钥由服务端生成（每文件随机 32 字节），IV 16 字节；
 *   - 加密按“块”推进计数器（每 16 字节 +1），与前端一致；
 *   - 由于 AES-CTR 的密钥流只取决于「counter_base + floor(offset/16)」，
 *     与分片边界无关，所以上传端按分片加密、下载端按任意流块解密都能对齐。
 *
 * 这里只处理「从对象起点」的加解密（offset 0）；Range 请求由调用方先解全量再切片。
 */
import { EncryptionCipher, type EncryptMetadata } from '../db/types';
import { base64ToBytes, bytesToBase64 } from './crypto';

/**
 * 站点级「文件密钥主密钥」。
 *
 * 优先读部署环境变量 ENCRYPTION_MASTER_KEY（不入库）。没配时回落到站点
 * secret_key 派生 —— 至少不再把每文件 AES 密钥明文摊在库里，但要真正
 * 做到「库泄露 ≠ 文件泄露」必须配这个独立变量。
 *
 * ⚠️ 主密钥必须长期固定：换 ENCRYPTION_MASTER_KEY（或依赖的 secret_key）
 * 会让已经 wrap 过的历史文件解不开。轮换前得先用旧密钥批量重加密。
 */
export async function deriveFileMasterKey(
  env: { ENCRYPTION_MASTER_KEY?: string },
  fallbackSecret: string,
): Promise<CryptoKey> {
  const master = env.ENCRYPTION_MASTER_KEY?.trim() || fallbackSecret;
  return masterKeyFromMaterial(master);
}

/**
 * 当前 + 上一把主密钥（轮换过渡期用）。
 *
 * 部署同时持有 `ENCRYPTION_MASTER_KEY` 与 `ENCRYPTION_MASTER_KEY_PREVIOUS` 时，
 * 读 enc_meta 既认新信封也认旧信封，这样跑 `rotate-master-key.mjs` 重加密存量
 * 记录期间不用停机：旧记录还没轮到就仍用旧密钥解，轮到的已经用新密钥封。
 * 过渡结束去掉 PREVIOUS 即可。
 */
export interface MasterKeySet {
  primary: CryptoKey;
  previous?: CryptoKey;
}
export type MasterKeyInput = CryptoKey | MasterKeySet | undefined;

/** 把单把密钥或集合归一成 { primary, previous }。 */
function resolveMasterKey(
  input?: MasterKeyInput,
): { primary?: CryptoKey; previous?: CryptoKey } {
  if (!input) return {};
  if (input instanceof CryptoKey) return { primary: input };
  return { primary: input.primary, previous: input.previous };
}

export async function deriveFileMasterKeys(
  env: { ENCRYPTION_MASTER_KEY?: string; ENCRYPTION_MASTER_KEY_PREVIOUS?: string },
  fallbackSecret: string,
): Promise<MasterKeySet> {
  const primary = await deriveFileMasterKey(env, fallbackSecret);
  const prev = env.ENCRYPTION_MASTER_KEY_PREVIOUS?.trim();
  if (!prev) return { primary };
  // 上一把密钥是显式给定值，没有 secret_key 兜底这一说。
  return { primary, previous: await masterKeyFromMaterial(prev) };
}

/** 把明文主密钥材料派生为 AES-GCM 密钥（所有运行环境一致的实现，避开 HKDF 差异）。 */
async function masterKeyFromMaterial(master: string): Promise<CryptoKey> {
  if (!master) throw new Error('Encryption master key is unavailable');
  // 刻意不用 HKDF：CF Workers / ESA 的 WebCrypto 对 deriveKey(HKDF) 支持
  // 不一致，而 digest(SHA-256) + importKey(AES-GCM) 是所有实现必有的。
  // 加固定域分隔前缀，避免与别的用途派生出同一把密钥。
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode('cloudreve-edge/file-key/v1:' + master),
  );
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

/** 把明文文件密钥信封加密成可落库的形态。 */
export async function wrapEncryptMetadata(
  meta: EncryptMetadata,
  masterKey: CryptoKey,
): Promise<EncryptMetadata> {
  if (meta.key_wrapped) return meta;
  if (!meta.key_plain_text) throw new Error('Missing file encryption key');
  const wrapIv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: wrapIv }, masterKey, base64ToBytes(meta.key_plain_text),
  );
  const out: EncryptMetadata = {
    ...meta,
    key_wrapped: bytesToBase64(new Uint8Array(wrapped)),
    wrap_iv: bytesToBase64(wrapIv),
    wrap_version: 1,
  };
  delete out.key_plain_text;
  return out;
}

/** 解开信封，还原成含 key_plain_text 的元数据（仅内存中使用）。可带上一把主密钥做过渡回退。 */
export async function unwrapEncryptMetadata(
  meta: EncryptMetadata,
  masterKey: CryptoKey,
  previousMasterKey?: CryptoKey,
): Promise<EncryptMetadata> {
  if (!meta.key_wrapped || !meta.wrap_iv) {
    throw new Error('Corrupted wrapped encryption metadata');
  }
  try {
    return await doUnwrap(meta, masterKey);
  } catch (e) {
    if (previousMasterKey) {
      // 过渡期：旧主密钥信封的记录先用上一把密钥试。
      return await doUnwrap(meta, previousMasterKey);
    }
    throw e;
  }
}

async function doUnwrap(
  meta: EncryptMetadata,
  key: CryptoKey,
): Promise<EncryptMetadata> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(meta.wrap_iv!) },
    key,
    base64ToBytes(meta.key_wrapped!),
  );
  // 保留完整元数据：v2 AEAD 的 AAD 绑定 version/file_id，且 importAeadKey
  // 要求 version=2。只重建 algorithm/iv/key 会让所有被信封加密的
  // AES-GCM-chunked 文件在解密前就被判为“不支持的格式”。
  const out: EncryptMetadata = {
    ...meta,
    key_plain_text: bytesToBase64(new Uint8Array(plain)),
  };
  delete out.key_wrapped;
  delete out.wrap_iv;
  return out;
}

/** AES-CTR 计数器按块递增（16 字节大端）。 */
export function incrementCounter(
  counter: Uint8Array<ArrayBuffer>,
  blocks: number,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(counter);
  let carry = blocks;
  for (let i = out.length - 1; i >= 0 && carry > 0; i--) {
    const sum = out[i] + carry;
    out[i] = sum & 0xff;
    carry = sum >>> 8;
  }
  return out;
}

/** 生成一份随机的每文件加密元数据。 */
export function randomEncryptMetadata(): EncryptMetadata {
  const keyBytes = new Uint8Array(32);
  const ivBytes = new Uint8Array(16);
  crypto.getRandomValues(keyBytes);
  crypto.getRandomValues(ivBytes);
  return {
    algorithm: EncryptionCipher.Aes256Ctr,
    key_plain_text: bytesToBase64(keyBytes),
    iv: bytesToBase64(ivBytes),
  };
}

/** 校验并导入 AES-CTR 密钥。masterKey 可传单把密钥或「当前+上一把」集合（轮换过渡期）。 */
export async function importCtrKey(
  meta: EncryptMetadata,
  usage: 'encrypt' | 'decrypt',
  masterKey?: MasterKeyInput,
): Promise<{ key: CryptoKey; iv: Uint8Array<ArrayBuffer> }> {
  if (meta.algorithm !== EncryptionCipher.Aes256Ctr) {
    throw new Error(`Unsupported encryption algorithm: ${meta.algorithm}`);
  }
  // 历史记录是 key_plain_text；新记录落库前已信封加密，读时解封。
  // 解封需要主密钥，缺了就明确报错，绝不退回「拿密文当密钥」。
  let effective = meta;
  if (meta.key_wrapped) {
    const set = resolveMasterKey(masterKey);
    if (!set.primary) throw new Error('Wrapped file key requires the encryption master key');
    effective = await unwrapEncryptMetadata(meta, set.primary, set.previous);
  }
  const keyBytes = base64ToBytes(effective.key_plain_text ?? '');
  const iv = base64ToBytes(meta.iv);
  if (keyBytes.byteLength !== 32 || iv.byteLength !== 16) {
    throw new Error('Corrupted encryption metadata');
  }
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CTR' }, false, [usage]);
  return { key, iv };
}

/** 拼接两段字节（保证结果有独立 ArrayBuffer，可直接交给 Web Crypto）。 */
function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

/**
 * AES-CTR 的密钥流按 16 字节块推进，**每次 crypto.subtle 调用都必须从块边界开始**，
 * 否则块内偏移会错位（上游 EncryptedBlob 的 partial-block 处理就是为此存在）。
 * 上传时前端按 chunk_size（恒为 16 的倍数）切片，密文等价于单流 AES-CTR；
 * 下载时 HTTP 流的块边界任意，所以这里把不足 16 字节的尾巴缓冲到下一次，
 * 保证每次调用的起点都是块边界。尾部不足一块时由 Web Crypto 按部分块处理。
 */
function transformBlocks(
  body: ReadableStream<Uint8Array>,
  key: CryptoKey,
  iv: Uint8Array<ArrayBuffer>,
  mode: 'encrypt' | 'decrypt',
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let counter: Uint8Array<ArrayBuffer> = new Uint8Array(iv);
  let carry: Uint8Array<ArrayBuffer> = new Uint8Array(0);

  const run = async (data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> => {
    const algorithm = { name: 'AES-CTR', counter, length: 128 } as const;
    const out =
      mode === 'encrypt'
        ? await crypto.subtle.encrypt(algorithm, key, data)
        : await crypto.subtle.decrypt(algorithm, key, data);
    return new Uint8Array(out);
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          if (carry.byteLength > 0) {
            // 最后一段不足 16 字节：Web Crypto 会按部分块产出对应字节
            controller.enqueue(await run(carry));
            carry = new Uint8Array(0);
          }
          controller.close();
          return;
        }
        const src = value instanceof Uint8Array ? value : new Uint8Array(value);
        const data = concatBytes(carry, src);
        const aligned = data.byteLength - (data.byteLength % 16);
        if (aligned === 0) {
          // 还凑不满一个块，继续读
          carry = data;
          continue;
        }
        const blocks = data.slice(0, aligned);
        controller.enqueue(await run(blocks));
        counter = incrementCounter(counter, aligned / 16);
        carry = data.slice(aligned);
        return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

/** 把明文流加密成密文流（从对象起点，counter 从 IV 开始）。 */
export function encryptStream(
  body: ReadableStream<Uint8Array>,
  key: CryptoKey,
  iv: Uint8Array<ArrayBuffer>,
): ReadableStream<Uint8Array> {
  return transformBlocks(body, key, iv, 'encrypt');
}

/** 把密文流解密成明文流（从对象起点，counter 从 IV 开始）。 */
export function decryptStream(
  body: ReadableStream<Uint8Array>,
  key: CryptoKey,
  iv: Uint8Array<ArrayBuffer>,
): ReadableStream<Uint8Array> {
  return transformBlocks(body, key, iv, 'decrypt');
}

/** 把整段密文一次性解密（Range 请求用）。 */
export async function decryptFull(
  body: ReadableStream<Uint8Array>,
  key: CryptoKey,
  iv: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const buf = await new Response(body).arrayBuffer();
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-CTR', counter: new Uint8Array(iv), length: 128 },
    key,
    buf,
  );
  return new Uint8Array(plain);
}

/**
 * 流式截取：丢弃前 `skip` 字节，最多透传 `take` 字节后 cancel 上游。
 *
 * CTR Range 下载用它替代「arrayBuffer 整段进内存」—— 尊重 Range 的驱动
 * skip=0、take=目标长度；忽略 Range 回整个对象的驱动 skip=密文前导、
 * take=目标长度。输出长度恒等于 take，上游多余的字节在 take 满后取消，
 * 不会把 4GB 对象读进 128MB 的 isolate。
 */
export function sliceCipherStream(
  body: ReadableStream<Uint8Array>,
  skip: number,
  take: number,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let toSkip = Math.max(0, skip);
  let toTake = Math.max(0, take);
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (toTake <= 0) {
        controller.close();
        await reader.cancel().catch(() => undefined);
        return;
      }
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        const src = value instanceof Uint8Array ? value : new Uint8Array(value);
        if (toSkip > 0) {
          if (src.byteLength <= toSkip) {
            toSkip -= src.byteLength;
            continue;
          }
          const rest = src.subarray(toSkip);
          toSkip = 0;
          const out = rest.byteLength > toTake ? rest.subarray(0, toTake) : rest;
          toTake -= out.byteLength;
          controller.enqueue(out);
          return;
        }
        const out = src.byteLength > toTake ? src.subarray(0, toTake) : src;
        toTake -= out.byteLength;
        controller.enqueue(out);
        return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

// ---------------------------------------------------------------------------
// 统一密钥解析（v1 CTR / v2 分块 AEAD）
// ---------------------------------------------------------------------------

import { EncryptionCipher as _EncryptionCipher } from '../db/types';
import { importAeadKey, randomAeadMetadata } from './encAead';

/** 当前策略下新建的加密元数据：v2 默认开启（旧文件仍按 v1 只读兼容）。 */
export function newEncryptMetadata(fileId: string, preferAead = true): EncryptMetadata {
  return preferAead ? randomAeadMetadata(fileId) : randomEncryptMetadata();
}

/** 按元数据里的算法导入文件密钥；信封解封与 v1 完全共用。 */
export async function resolveFileKey(
  meta: EncryptMetadata,
  usage: 'encrypt' | 'decrypt',
  masterKey?: MasterKeyInput,
): Promise<
  | { kind: 'ctr'; key: CryptoKey; iv: Uint8Array<ArrayBuffer> }
  | { kind: 'aead'; key: CryptoKey; meta: EncryptMetadata }
> {
  if (meta.algorithm === _EncryptionCipher.Aes256GcmChunked) {
    const set = resolveMasterKey(masterKey);
    let effective = meta;
    if (meta.key_wrapped) {
      if (!set.primary) throw new Error('Wrapped file key requires the encryption master key');
      effective = await unwrapEncryptMetadata(meta, set.primary, set.previous);
    }
    return { kind: 'aead', key: await importAeadKey(effective, usage), meta: effective };
  }
  const { key, iv } = await importCtrKey(meta, usage, masterKey);
  return { kind: 'ctr', key, iv };
}
