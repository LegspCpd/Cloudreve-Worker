/**
 * 图片尺寸/EXIF 最小解析器（纯 DataView，Workers 可用）。
 *
 * 上游 mediameta 用 exiftool 覆盖 jpg/png/heic/heif/tiff/avif/webp/RAW；
 * Workers 没有本机程序，这里按容器逐个手写：
 *   - PNG：IHDR 尺寸 + eXIf / tEXt / iTXt 元数据；
 *   - WebP：VP8X/VP8/VP8L 尺寸 + EXIF chunk（TIFF 复用 exif.ts 的 IFD 解析）；
 *   - HEIF/AVIF：ftyp 品牌 + ispe 尺寸（EXIF item 需要 iloc 全量遍历，暂缺）。
 *
 * 尺寸统一写 `exif:x` / `exif:y`（前端 MediaInfo 侧栏读这两个键，与 EXIF
 * ImageWidth/ImageLength 同键，图片类文件的展示路径一致）。
 */
import { parseExifAt } from './exif';

const td = new TextDecoder('utf-8', { fatal: false });

function be32(v: DataView, off: number): number {
  return v.getUint32(off);
}

/** 公共出口：把宽高写进 exif:x/exif:y，附容器格式名。 */
function withDims(
  metadata: Record<string, string>,
  width: number,
  height: number,
  format: string,
  formatLong: string,
): void {
  if (width > 0) metadata['exif:x'] = String(width);
  if (height > 0) metadata['exif:y'] = String(height);
  metadata['stream:format'] = format;
  metadata['stream:formatLong'] = formatLong;
}

// ---------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------

export function parsePng(head: Uint8Array): Record<string, string> | null {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.byteLength < 24) return null;
  // \x89PNG\r\n\x1a\n
  if (be32(v, 0) !== 0x89504e47 || be32(v, 4) !== 0x0d0a1a0a) return null;

  const metadata: Record<string, string> = {};
  let p = 8;
  while (p + 8 <= v.byteLength) {
    const len = be32(v, p);
    const type = td.decode(head.subarray(p + 4, p + 8));
    const dataStart = p + 8;
    if (dataStart + len > v.byteLength) break; // 头截断，剩余 chunk 不完整
    if (type === 'IHDR' && len >= 13) {
      const width = be32(v, dataStart);
      const height = be32(v, dataStart + 4);
      withDims(metadata, width, height, 'png', 'Portable Network Graphics');
    } else if (type === 'eXIf' && len > 8) {
      const exif = parseExifAt(head, dataStart);
      if (exif) Object.assign(metadata, exif.tags);
    } else if (type === 'tEXt' && len > 6) {
      // "keyword\0text"，常见 title/author/description/software
      const nul = head.indexOf(0, dataStart);
      if (nul > dataStart && nul < dataStart + len) {
        const key = td.decode(head.subarray(dataStart, nul)).trim().toLowerCase();
        const val = td.decode(head.subarray(nul + 1, dataStart + len)).trim();
        if (key && val) metadata[`png:${key}`] = val.slice(0, 500);
      }
    } else if (type === 'IDAT' || type === 'IEND') {
      // IHDR 在最前，遇到数据块还没拿到尺寸说明不是标准 PNG —— 止损
      if (!metadata['exif:x']) break;
    }
    p = dataStart + len + 4; // 跳过 CRC
    if (type === 'IEND') break;
  }
  return metadata['exif:x'] ? metadata : null;
}

// ---------------------------------------------------------------------------
// WebP
// ---------------------------------------------------------------------------

export function parseWebp(head: Uint8Array): Record<string, string> | null {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.byteLength < 30) return null;
  if (td.decode(head.subarray(0, 4)) !== 'RIFF' || td.decode(head.subarray(8, 12)) !== 'WEBP') {
    return null;
  }

  const metadata: Record<string, string> = {};
  let width = 0;
  let height = 0;
  let p = 12;
  while (p + 8 <= v.byteLength) {
    const fourcc = td.decode(head.subarray(p, p + 4));
    const len = be32(v, p + 4);
    const dataStart = p + 8;
    if (dataStart + len > v.byteLength) break;
    if (fourcc === 'VP8X' && len >= 10) {
      // canvas-width-1 / canvas-height-1：24 位 LE
      width = v.getUint8(dataStart + 4) | (v.getUint8(dataStart + 5) << 8) | (v.getUint8(dataStart + 6) << 16);
      height = v.getUint8(dataStart + 7) | (v.getUint8(dataStart + 8) << 8) | (v.getUint8(dataStart + 9) << 16);
      width++;
      height++;
    } else if (fourcc === 'VP8' && len >= 10) {
      // 关键帧头：3 字节 frame tag 后是 0x9d 0x01 0x2a 起始码 + 14bit w/h
      if (
        v.getUint8(dataStart + 3) === 0x9d &&
        v.getUint8(dataStart + 4) === 0x01 &&
        v.getUint8(dataStart + 5) === 0x2a
      ) {
        width = v.getUint16(dataStart + 6, true) & 0x3fff;
        height = v.getUint16(dataStart + 8, true) & 0x3fff;
      }
    } else if (fourcc === 'VP8L' && len >= 5) {
      // VP8L 位流签名 0x2f，随后 14+14 bits 的 (h-1)/(w-1)
      if (v.getUint8(dataStart) === 0x2f) {
        const bits = v.getUint32(dataStart + 1, true);
        height = (bits & 0x3fff) + 1;
        width = ((bits >> 14) & 0x3fff) + 1;
      }
    } else if (fourcc === 'EXIF' && len > 8) {
      // TIFF 头紧跟 chunk（"II"/"MM"），EXIF chunk 内 TIFF 前可能有 2 字节
      // 端序无关的偏移占位 —— 两种布局都试。
      const tryOffs = [dataStart, dataStart + 2];
      for (const off of tryOffs) {
        if (off + 4 > v.byteLength) continue;
        const b0 = v.getUint8(off);
        const b1 = v.getUint8(off + 1);
        if ((b0 === 0x49 && b1 === 0x49) || (b0 === 0x4d && b1 === 0x4d)) {
          const exif = parseExifAt(head, off);
          if (exif) Object.assign(metadata, exif.tags);
          break;
        }
      }
    }
    p = dataStart + len + (len % 2); // chunk 按 2 字节对齐
    if (width > 0 && height > 0 && metadata['stream:format']) break;
  }
  if (width > 0) withDims(metadata, width, height, 'webp', 'WebP');
  return metadata['exif:x'] ? metadata : null;
}

// ---------------------------------------------------------------------------
// HEIF / AVIF（ISO BMFF）
// ---------------------------------------------------------------------------

export function parseHeif(head: Uint8Array): Record<string, string> | null {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.byteLength < 24) return null;
  if (be32(v, 4) !== 0x66747970) return null; // 'ftyp'
  const brand = td.decode(head.subarray(8, 12)).toLowerCase();
  const isHeif = /^(hei[cfvx]|mif1|msf1|hevm|hevx)/.test(brand);
  const isAvif = /^(avif|avis)/.test(brand);
  if (!isHeif && !isAvif) return null;
  const format = isAvif ? 'avif' : 'heif';
  const formatLong = isAvif ? 'AV1 Image File Format' : 'High Efficiency Image File Format';

  // 找 meta box（full box：4 字节 version/flags），取第一个 ispe 的宽高。
  // 主 item 的 ispe 才准确，但 iinf/ipma 全量映射在 256KiB 头里通常可读，
  // 取第一个 ispe 对绝大多数单图 HEIC 就是主 item。
  const metadata: Record<string, string> = {};
  const findBox = (
    start: number,
    end: number,
    name: string,
    skipFullBoxHeader = false,
  ): number => {
    let p = start;
    while (p + 8 <= end) {
      let size = be32(v, p);
      const type = td.decode(head.subarray(p + 4, p + 8));
      let hdr = 8;
      if (size === 1 && p + 16 <= end) {
        // 64 位 largesize（取低 32 位足够，头就 256KiB）
        size = be32(v, p + 12);
        hdr = 16;
      } else if (size === 0) {
        size = end - p;
      }
      if (size < hdr || p + size > end) return -1;
      if (type === name) return p + hdr + (skipFullBoxHeader ? 4 : 0);
      p += size;
    }
    return -1;
  };

  const metaPayload = findBox(0, head.byteLength, 'meta', true);
  if (metaPayload < 0) return null;
  const iprp = findBox(metaPayload, head.byteLength, 'iprp');
  if (iprp < 0) return null;
  const ipco = findBox(iprp, head.byteLength, 'ipco');
  if (ipco < 0) return null;
  // ispe（full box）：version/flags 4B + width/height 各 4B
  let p = ipco;
  while (p + 8 <= head.byteLength) {
    const size = be32(v, p);
    const type = td.decode(head.subarray(p + 4, p + 8));
    if (size < 8 || p + size > head.byteLength) break;
    if (type === 'ispe' && size >= 20) {
      const width = be32(v, p + 12);
      const height = be32(v, p + 16);
      withDims(metadata, width, height, format, formatLong);
      break;
    }
    p += size;
  }
  return metadata['exif:x'] ? metadata : null;
}

/** 分发入口：按扩展名试对应容器；返回 null 表示不是该格式。 */
export function parseImageMeta(ext: string, head: Uint8Array): Record<string, string> | null {
  switch (ext) {
    case 'png':
      return parsePng(head);
    case 'webp':
      return parseWebp(head);
    case 'heic':
    case 'heif':
    case 'avif':
    case 'hif':
      return parseHeif(head);
    default:
      return null;
  }
}
