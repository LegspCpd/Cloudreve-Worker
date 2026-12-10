/**
 * XZ 容器解析（纯 JS，Workers 可用）。
 *
 * 上游用 Go 的 `ulikunitz/xz`；xz 的压缩算法就是 **LZMA2**，而这个仓库的
 * `sevenzip.ts` 里已经有一份完整的 LZMA2 解码器（用于 7z 的压缩文件表与
 * 数据区）。所以这里只做**容器层**：解析 stream header / block header，
 * 取出 LZMA2 的字典大小与未压缩长度，把数据段交给同一个解码器。
 *
 * 覆盖范围：
 *   - 单 block / 多 block 的顺序拼接（xz 只在显式指定 block size 时才多 block）
 *   - filter 只支持 LZMA2（id 0x21）；BCJ 等前置滤镜明确报错
 *   - 需要 block header 带 uncompressed size（xz / 7z 默认都会写）
 *
 * 不做的：CRC 校验（省代码，损坏的压缩流本来就会在解码时报错）、
 * 增量解压（xz 不支持随机访问，必须整段读入）。
 */
import { ZipError } from './zipread';
import { decodeLzma2ForXz } from './sevenzip';

/** xz 流魔数：FD 37 7A 58 5A 00 */
const XZ_MAGIC = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];

/** filter id：LZMA2。其余（x86 BCJ、Delta、ARM64…）都不支持。 */
const FILTER_LZMA2 = 0x21;

/** 解压后允许占用的最大字节数（xz 必须整段进内存，给太大会 OOM）。 */
export const MAX_XZ_EXTRACT_BYTES = 64 * 1024 * 1024;

/** 变长整数（LEB128，低 7 位有效，最高位为续位）。 */
function readVli(buf: Uint8Array, start: number): { value: number; next: number } {
  let value = 0;
  let shift = 1;
  let pos = start;
  for (let i = 0; i < 9; i += 1) {
    if (pos >= buf.length) throw new ZipError('Truncated xz header');
    const byte = buf[pos++]!;
    value += (byte & 0x7f) * shift;
    if ((byte & 0x80) === 0) return { value, next: pos };
    shift *= 128;
  }
  throw new ZipError('Corrupt xz variable-length integer');
}

/** check 类型 → 该字段的字节数（stream flags 第 2 字节）。 */
function checkSize(checkType: number): number {
  switch (checkType) {
    case 0x00:
      return 0; // none
    case 0x01:
      return 4; // CRC32
    case 0x04:
      return 8; // CRC64
    case 0x0a:
      return 32; // SHA-256
    default:
      throw new ZipError(`Unsupported xz check type ${checkType}`);
  }
}

/**
 * 解析一个 block header，返回数据段信息。
 *
 * 布局（xz spec 5.1）：header size(1) + flags(1) + [compressed size vli]
 * + [uncompressed size vli] + filter flags + padding + CRC32(4)。
 */
function readBlockHeader(
  buf: Uint8Array,
  start: number,
): { dataStart: number; compressedSize: number | null; uncompressedSize: number | null; dictByte: number } {
  if (start >= buf.length) throw new ZipError('Truncated xz block header');
  const sizeByte = buf[start]!;
  const headerSize = (sizeByte + 1) * 4;
  if (headerSize < 8 || start + headerSize > buf.length) {
    throw new ZipError('Corrupt xz block header size');
  }

  let pos = start + 1;
  const flags = buf[pos++]!;
  if (flags & 0x3c) throw new ZipError('Corrupt xz block flags');

  let compressedSize: number | null = null;
  let uncompressedSize: number | null = null;
  if (flags & 0x40) {
    const r = readVli(buf, pos);
    compressedSize = r.value;
    pos = r.next;
  }
  if (flags & 0x80) {
    const r = readVli(buf, pos);
    uncompressedSize = r.value;
    pos = r.next;
  }

  // filter count = (flags & 0x03) + 1；只有单个 LZMA2 才能解
  const filterCount = (flags & 0x03) + 1;
  let dictByte = -1;
  for (let i = 0; i < filterCount; i += 1) {
    const id = readVli(buf, pos);
    pos = id.next;
    const propSize = readVli(buf, pos);
    pos = propSize.next;
    if (pos + propSize.value > start + headerSize) throw new ZipError('Corrupt xz filter flags');
    if (id.value !== FILTER_LZMA2) {
      throw new ZipError(
        `This xz file uses filter ${id.value} (BCJ / Delta), which the edge runtime cannot decode`,
      );
    }
    if (propSize.value < 1) throw new ZipError('Corrupt xz LZMA2 properties');
    if (filterCount > 1) {
      throw new ZipError('xz files with a filter chain are not supported');
    }
    dictByte = buf[pos]!;
    pos += propSize.value;
  }
  if (dictByte < 0) throw new ZipError('Corrupt xz block (no LZMA2 filter)');

  return { dataStart: start + headerSize, compressedSize, uncompressedSize, dictByte };
}

/**
 * 解一个 xz 文件的全部内容。
 *
 * `input` 是完整文件字节（xz 无法随机访问，必须整段读）。
 */
export function extractXz(input: Uint8Array, maxOut = MAX_XZ_EXTRACT_BYTES): Uint8Array {
  if (input.length < 24) throw new ZipError('File is too small to be an xz archive');
  for (let i = 0; i < XZ_MAGIC.length; i += 1) {
    if (input[i] !== XZ_MAGIC[i]) throw new ZipError('Not an xz archive');
  }
  const checkType = input[7]!;
  const checkLen = checkSize(checkType);

  const parts: Uint8Array[] = [];
  let total = 0;
  let pos = 12; // stream header

  for (;;) {
    if (pos >= input.length) throw new ZipError('Truncated xz stream (no index)');
    // Index 以 0x00 开头；走到这里说明 block 已经读完
    if (input[pos] === 0x00) break;

    const header = readBlockHeader(input, pos);
    // uncompressed size 是可选的（7-Zip 与 xz 命令行默认都不写）。写了就
    // 先按它卡上限，省得解到一半才因为超限失败。
    if (header.uncompressedSize !== null && header.uncompressedSize > maxOut) {
      throw new ZipError(
        `xz block expands to ${header.uncompressedSize} bytes, exceeding the ${maxOut} byte in-memory limit`,
      );
    }

    // 压缩数据长度：header 里给了就用，没给就交给 LZMA2 自己按 end marker 停，
    // 这里把「剩余全部」传进去 —— 解码器遇到 control=0 就结束，多余字节不读。
    const dataStart = header.dataStart;
    let dataEnd: number;
    if (header.compressedSize !== null) {
      dataEnd = dataStart + header.compressedSize;
      if (dataEnd > input.length) throw new ZipError('Corrupt xz block (compressed size)');
    } else {
      dataEnd = input.length;
    }

    const { bytes: decoded, consumed } = decodeLzma2ForXz(
      header.dictByte,
      input.subarray(dataStart, dataEnd),
      maxOut,
    );
    parts.push(decoded);
    total += decoded.length;
    if (total > maxOut) throw new ZipError('xz content exceeds the in-memory limit');

    // 跳到下一个 block：block padding（对齐到 4 字节）+ check 字段
    let next = dataStart + consumed;
    const pad = (4 - (next % 4)) % 4;
    next += pad + checkLen;
    pos = next;
  }

  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
