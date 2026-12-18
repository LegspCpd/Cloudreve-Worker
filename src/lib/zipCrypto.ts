/**
 * 传统 PKWARE ZipCrypto 解密（审计 v5 #7）。
 *
 * PKWARE APPNOTE §6.1 / 7-zip `ZipCryptograph.cpp` 的流式算法：
 *   三个 32 位密钥由密码初始化，每解一个字节前派生一字节密钥流；
 *   12 字节加密头（其中 11 字节随机）末字节用于密码校验：
 *     - bit3 (0x08) 未置位：校验 (CRC32 >> 24) & 0xff；
 *     - 置位（数据描述符模式）：校验 (dosTime >> 8) & 0xff。
 *
 * 解密输出仍是 store / deflate 载荷，调用方拿去走原有解压路径。
 * 注意：ZipCrypto 加密时先压缩后加密，所以解密在前。
 */
import { ZipError } from './zipread';

let crcTable: Uint32Array | null = null;
function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  crcTable = table;
  return table;
}

class ZipCryptoState {
  private key0 = 0x12345678;
  private key1 = 0x23456789;
  private key2 = 0x34567890;

  constructor(password: string) {
    const bytes = new TextEncoder().encode(password);
    for (const b of bytes) this.updateKeys(b);
  }

  private updateKeys(byte: number): void {
    const table = getCrcTable();
    this.key0 = (table[(this.key0 ^ byte) & 0xff]! ^ (this.key0 >>> 8)) >>> 0;
    this.key1 = (this.key1 + (this.key0 & 0xff)) >>> 0;
    this.key1 = Math.imul(this.key1, 134775816) + 1 >>> 0;
    this.key2 = (table[(this.key2 ^ (this.key1 >>> 24)) & 0xff]! ^ (this.key2 >>> 8)) >>> 0;
  }

  private streamByte(): number {
    const temp = (this.key2 | 2) >>> 0;
    return ((Math.imul(temp, temp ^ 1) >>> 8) & 0xff) >>> 0;
  }

  /** 解一个密文字节：plain = cipher ^ keystream，密钥流用**明文**字节推进（APPNOTE §6.1）。 */
  decryptByte(c: number): number {
    const plain = (c ^ this.streamByte()) & 0xff;
    this.updateKeys(plain);
    return plain;
  }
}

/**
 * 解密一个加密条目。`raw` 是「本地头后的加密字节」（12 字节头 + 数据），
 * `checkByte` 由调用方按 APPNOTE 规则算好（CRC 高字节或 dosTime 高字节）。
 * 密码错时抛 ZipError（校验字节不匹配）。
 */
export function decryptZipCrypto(
  raw: Uint8Array,
  password: string,
  checkByte: number,
): Uint8Array {
  if (raw.length <= 12) throw new ZipError('ZipCrypto header truncated');
  const st = new ZipCryptoState(password);
  let verify = 0;
  for (let i = 0; i < 12; i += 1) {
    verify = st.decryptByte(raw[i]!);
  }
  if (verify !== checkByte) {
    throw new ZipError('Wrong password for encrypted zip entry');
  }
  const out = new Uint8Array(raw.length - 12);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = st.decryptByte(raw[12 + i]!);
  }
  return out;
}
