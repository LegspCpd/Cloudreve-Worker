// src/lib/md5.ts
var K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
}

// src/lib/crypto.ts
var encoder = new TextEncoder();
function bytesToBase64(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}
function base64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// src/lib/encAead.ts
var AEAD_CHUNK_SIZE = 64 * 1024;
var TAG_LEN = 16;
var HEADER_LEN = 4;
var FRAME_OVERHEAD = HEADER_LEN + TAG_LEN;
var MAX_FRAME = AEAD_CHUNK_SIZE + TAG_LEN;
function aeadFrameOffset(blockIndex) {
  return blockIndex * (AEAD_CHUNK_SIZE + FRAME_OVERHEAD);
}
function aeadCipherLength(plainLength) {
  if (plainLength <= 0) return 0;
  return plainLength + FRAME_OVERHEAD * Math.ceil(plainLength / AEAD_CHUNK_SIZE);
}
var IntegrityError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "IntegrityError";
  }
};
function randomAeadMetadata(fileId) {
  const key = new Uint8Array(32);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(key);
  crypto.getRandomValues(iv);
  return {
    algorithm: "aes-256-gcm-chunked" /* Aes256GcmChunked */,
    version: 2,
    file_id: fileId,
    key_plain_text: bytesToBase64(key),
    iv: bytesToBase64(iv)
  };
}
async function importAeadKey(meta, usage) {
  if (meta.algorithm !== "aes-256-gcm-chunked" /* Aes256GcmChunked */ || meta.version !== 2) {
    throw new IntegrityError("Unsupported encryption format");
  }
  const keyBytes = base64ToBytes(meta.key_plain_text ?? "");
  const iv = base64ToBytes(meta.iv);
  if (keyBytes.byteLength !== 32 || iv.byteLength !== 12) {
    throw new IntegrityError("Corrupted encryption metadata");
  }
  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, [usage]);
}
function nonceFor(iv, index) {
  const nonce = new Uint8Array(iv.slice(0, 12));
  let n = BigInt(index);
  for (let i = 11; i >= 4; i -= 1) {
    nonce[i] ^= Number(n & 0xffn);
    n >>= 8n;
  }
  return nonce;
}
function aadFor(fileId, index) {
  return new TextEncoder().encode(`cloudreve-edge/aead/v2|${fileId}|${index}`);
}
function encryptAeadStream(body, key, meta) {
  const iv = base64ToBytes(meta.iv);
  const fileId = meta.file_id ?? "";
  const reader = body.getReader();
  let index = 0;
  let carry = new Uint8Array(0);
  const join = (a, b) => {
    const out = new Uint8Array(a.byteLength + b.byteLength);
    out.set(a, 0);
    out.set(b, a.byteLength);
    return out;
  };
  return new ReadableStream({
    async pull(controller) {
      for (; ; ) {
        const { done, value } = await reader.read();
        const src = value instanceof Uint8Array ? value : new Uint8Array(value ?? []);
        carry = join(carry, src);
        if (!done && carry.byteLength < AEAD_CHUNK_SIZE) continue;
        if (carry.byteLength === 0) {
          controller.close();
          return;
        }
        const chunk = carry.slice(0, AEAD_CHUNK_SIZE);
        carry = carry.slice(AEAD_CHUNK_SIZE);
        const cipher = new Uint8Array(
          await crypto.subtle.encrypt(
            { name: "AES-GCM", iv: nonceFor(iv, index), additionalData: aadFor(fileId, index), tagLength: 128 },
            key,
            chunk
          )
        );
        const header = new Uint8Array(HEADER_LEN);
        new DataView(header.buffer).setUint32(0, cipher.byteLength, true);
        controller.enqueue(join(header, cipher));
        index += 1;
        if (!done) return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    }
  });
}
function decryptAeadStream(body, key, meta, window) {
  const iv = base64ToBytes(meta.iv);
  const fileId = meta.file_id ?? "";
  const reader = body.getReader();
  let index = window?.firstBlock ?? 0;
  let skip = window?.skip ?? 0;
  const want = window?.take ?? Infinity;
  let emitted = 0;
  let buf = new Uint8Array(0);
  const join = (a, b) => {
    const out = new Uint8Array(a.byteLength + b.byteLength);
    out.set(a, 0);
    out.set(b, a.byteLength);
    return out;
  };
  return new ReadableStream({
    async pull(controller) {
      for (; ; ) {
        if (emitted >= want) {
          controller.close();
          return;
        }
        while (buf.byteLength < HEADER_LEN) {
          const { done, value } = await reader.read();
          if (done) {
            if (buf.byteLength > 0) throw new IntegrityError("Truncated encrypted frame header");
            if (want === Infinity) controller.close();
            else throw new IntegrityError("Encrypted stream ended before the requested range");
            return;
          }
          buf = join(buf, value instanceof Uint8Array ? value : new Uint8Array(value));
        }
        const len = new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0, true);
        if (len < TAG_LEN || len > MAX_FRAME) throw new IntegrityError("Invalid encrypted frame size");
        while (buf.byteLength < HEADER_LEN + len) {
          const { done, value } = await reader.read();
          if (done) throw new IntegrityError("Truncated encrypted frame");
          buf = join(buf, value instanceof Uint8Array ? value : new Uint8Array(value));
        }
        const frame = buf.slice(HEADER_LEN, HEADER_LEN + len);
        buf = buf.slice(HEADER_LEN + len);
        let plain;
        try {
          plain = new Uint8Array(
            await crypto.subtle.decrypt(
              { name: "AES-GCM", iv: nonceFor(iv, index), additionalData: aadFor(fileId, index), tagLength: 128 },
              key,
              frame
            )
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
        return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    }
  });
}
export {
  AEAD_CHUNK_SIZE,
  IntegrityError,
  aeadCipherLength,
  aeadFrameOffset,
  decryptAeadStream,
  encryptAeadStream,
  importAeadKey,
  randomAeadMetadata
};
