/**
 * Ogg 容器最小解析器（Vorbis / Opus / FLAC-in-Ogg）。纯 DataView。
 *
 * 页结构：`OggS` + version + header_type + granule position(8) + serial +
 * page sequence + CRC + segment count + segment table + 数据。
 * 首包是 ID header（采样率/声道），第二包是注释头（vorbis comment /
 * OpusTags，含 base64 封面）。时长取**最后一页**的 granule position ——
 * 需要文件尾字节（indexer 已为需要尾部的格式拉 tail）。
 */
import { parseFlacPicture } from './flac';

export interface OggResult {
  /** 流类型：vorbis / opus / flac */
  kind: string;
  channels: number;
  /** 采样率（Hz）；Opus 恒 48000（解码后速率） */
  rate: number;
  tags: Record<string, string>;
  /** stream:* 键（format/duration/bitrate/channels/samplerate） */
  metadata: Record<string, string>;
  cover?: { bytes: Uint8Array; ext: string };
}

/** 从缓冲区读一页头。返回页信息与数据起始偏移；不完整返回 null。 */
function readPage(buf: Uint8Array, start: number): {
  granule: number;
  dataStart: number;
  dataEnd: number;
  pageEnd: number;
} | null {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (start + 27 > buf.byteLength) return null;
  if (buf[start] !== 0x4f || buf[start + 1] !== 0x67 || buf[start + 2] !== 0x67 || buf[start + 3] !== 0x53) {
    return null;
  }
  // granule position：小端 64 位（安全整数控即可）
  const granuleLo = v.getUint32(start + 6, true);
  const granuleHi = v.getUint32(start + 10, true);
  const granule = granuleHi * 0x100000000 + granuleLo;
  const segCount = v.getUint8(start + 26);
  const tableStart = start + 27;
  if (tableStart + segCount > buf.byteLength) return null;
  let bodyLen = 0;
  for (let i = 0; i < segCount; i++) bodyLen += buf[tableStart + i];
  const dataStart = tableStart + segCount;
  return { granule, dataStart, dataEnd: dataStart + bodyLen, pageEnd: dataStart + bodyLen };
}

/** 解析 vorbis comment / OpusTags 公共格式（32LE count + (32LE len + utf8)*）。 */
function parseComments(buf: Uint8Array, p: number, end: number): {
  tags: Record<string, string>;
  cover?: { bytes: Uint8Array; ext: string };
} {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const td = new TextDecoder('utf-8', { fatal: false });
  const tags: Record<string, string> = {};
  let cover: OggResult['cover'];
  if (p + 4 > end) return { tags };
  const count = Math.min(v.getUint32(p, true), 256);
  p += 4;
  for (let i = 0; i < count && p + 4 <= end; i++) {
    const len = v.getUint32(p, true);
    p += 4;
    if (p + len > end) break;
    const entry = td.decode(buf.subarray(p, p + len));
    p += len;
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const key = entry.slice(0, eq).toUpperCase();
    const val = entry.slice(eq + 1);
    if (key === 'METADATA_BLOCK_PICTURE') {
      // base64 的 FLAC PICTURE 块，复用 flac.ts 的解析
      try {
        const bin = Uint8Array.from(atob(val), (ch) => ch.charCodeAt(0));
        const pic = parseFlacPicture(bin);
        if (pic) cover = pic;
      } catch {
        // 非法 base64 / 图片块，忽略
      }
      continue;
    }
    if (val.length > 1000) continue;
    // 常见标签映射到前端侧栏认识的键（对齐 id3.ts 的命名）
    switch (key) {
      case 'TITLE':
        tags['stream:tag_title'] = val;
        break;
      case 'ARTIST':
      case 'ALBUMARTIST':
        tags['stream:tag_artist'] = tags['stream:tag_artist'] ?? val;
        break;
      case 'ALBUM':
        tags['stream:tag_album'] = val;
        break;
      case 'DATE':
        tags['stream:tag_date'] = val;
        break;
      case 'GENRE':
        tags['stream:tag_genre'] = val;
        break;
      case 'TRACKNUMBER':
        tags['stream:tag_track_num'] = val;
        break;
      default:
        break;
    }
  }
  return { tags, cover };
}

/** 首页包类型判定（ID header）。 */
function identify(buf: Uint8Array, dataStart: number, dataEnd: number): {
  kind: string;
  channels: number;
  rate: number;
  commentsAt: number;
} | null {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const td = new TextDecoder('utf-8', { fatal: false });
  if (dataEnd - dataStart < 16) return null;
  const b = buf.subarray(dataStart, dataEnd);
  // Vorbis：\x01vorbis(7) + version(4) + channels(1) + rate(4LE)
  if (b[0] === 0x01 && td.decode(b.subarray(1, 7)) === 'vorbis' && dataEnd - dataStart >= 16) {
    const channels = v.getUint8(dataStart + 11);
    const rate = v.getUint32(dataStart + 12, true);
    // 注释头在下一页，从本页数据结束处找 "OggS" 再定位 \x03vorbis
    return { kind: 'vorbis', channels, rate, commentsAt: -1 };
  }
  // Opus：OpusHead(8) + version(1) + channels(1)
  if (td.decode(b.subarray(0, 8)) === 'OpusHead') {
    const channels = v.getUint8(dataStart + 9);
    return { kind: 'opus', channels, rate: 48000, commentsAt: -1 };
  }
  // FLAC-in-Ogg：\x7fFLAC(5) + header size…后续是 STREAMINFO
  if (b[0] === 0x7f && td.decode(b.subarray(1, 5)) === 'FLAC') {
    return { kind: 'flac', channels: 2, rate: 0, commentsAt: -1 };
  }
  return null;
}

export function parseOgg(
  head: Uint8Array,
  tail: Uint8Array | null,
  totalSize: number,
): OggResult | null {
  const first = readPage(head, 0);
  if (!first) return null;
  const id = identify(head, first.dataStart, first.dataEnd);
  if (!id) return null;

  const tags: Record<string, string> = {};
  let cover: OggResult['cover'];
  const td = new TextDecoder('utf-8', { fatal: false });
  const metadata: Record<string, string> = {
    'stream:format': `ogg (${id.kind})`,
    'stream:formatLong': `Ogg ${id.kind}`,
  };
  if (id.channels > 0) metadata['stream:stream_0_audio_channels'] = String(id.channels);
  if (id.rate > 0) metadata['stream:stream_0_audio_samplerate'] = String(id.rate);

  // 注释头页：从第一页结束处向后找（Vorbis: \x03vorbis；Opus: OpusTags；FLAC: Vorbis comment 块）
  let p = first.pageEnd;
  for (let guard = 0; guard < 8 && p + 40 < head.byteLength; guard++) {
    const page = readPage(head, p);
    if (!page) break;
    const b = head.subarray(page.dataStart, Math.min(page.dataEnd, page.dataStart + 64));
    const isVorbisComment = b[0] === 0x03 && td.decode(b.subarray(1, 7)) === 'vorbis';
    const isOpusTags = td.decode(b.subarray(0, 8)) === 'OpusTags';
    if (isVorbisComment || isOpusTags) {
      const skip = isVorbisComment ? 7 : 8;
      const parsed = parseComments(head, page.dataStart + skip, page.dataEnd);
      Object.assign(tags, parsed.tags);
      if (parsed.cover) cover = parsed.cover;
      break;
    }
    p = page.pageEnd;
  }

  // 时长：尾页 granule position / rate。tail 里最后 2MiB 通常覆盖最后一页。
  if (tail && id.rate > 0) {
    // 从尾往前找最后一个 OggS 页
    for (let off = tail.byteLength - 27; off >= 0; off--) {
      if (tail[off] === 0x4f && tail[off + 1] === 0x67 && tail[off + 2] === 0x67 && tail[off + 3] === 0x53) {
        const page = readPage(tail, off);
        if (page && page.granule > 0) {
          const seconds = page.granule / id.rate;
          if (Number.isFinite(seconds) && seconds > 0 && seconds < 86400 * 7) {
            metadata['stream:duration'] = seconds.toFixed(6);
            metadata['stream:bitrate'] = String(Math.round((totalSize * 8) / seconds));
          }
        }
        break;
      }
    }
  }

  return Object.keys(metadata).length || Object.keys(tags).length || cover
    ? { kind: id.kind, channels: id.channels, rate: id.rate, tags, metadata, ...(cover ? { cover } : {}) }
    : null;
}
