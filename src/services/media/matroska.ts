/**
 * Matroska（MKV / WebM）最小 EBML 解析器。纯 DataView。
 *
 * 只抽前端 MediaInfo 显示需要的字段：
 *   Segment > Info    : TimecodeScale（默认 1ms）、Duration（float）→ 时长/码率
 *   Segment > Tracks  : TrackType / CodecID / PixelWidth / PixelHeight
 *
 * EBML 元素头 = ID（vint，保留 marker 位）+ size（vint，剥 marker 位）。
 * vint 读取函数见下；ID 不做剥位（直接按字节比对字面量）。
 *
 * mkv 的 Info/Tracks 几乎总在文件头部（顺序写），256 KiB 头字节足够；
 * 超长首簇的极端文件读不到就返回 null，不影响上传。
 */

export interface MatroskaTrack {
  index: number;
  type: 'video' | 'audio' | 'other';
  codec?: string;
  width?: number;
  height?: number;
}

export interface MatroskaResult {
  /** 秒 */
  duration?: number;
  timecodeScaleNs: number;
  tracks: MatroskaTrack[];
}

/** EBML vint：返回 [值, 消耗字节数]。sizeVint=false 时保留 marker 位（读 ID 用）。 */
function readVint(buf: Uint8Array, off: number, sizeVint: boolean): [number, number] {
  if (off >= buf.byteLength) return [-1, 0];
  const first = buf[off];
  if (first === 0) return [-1, 0];
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && !(first & mask)) {
    mask >>= 1;
    len++;
  }
  if (len > 8 || off + len > buf.byteLength) return [-1, 0];
  let value = sizeVint ? first & (mask - 1) : first;
  for (let i = 1; i < len; i++) value = value * 0x100 + buf[off + i];
  return [value, len];
}

const td = new TextDecoder('utf-8', { fatal: false });

/** 迭代子元素。返回 {id, dataStart, dataSize, next}；越界返回 null。 */
function* children(
  buf: Uint8Array,
  start: number,
  end: number,
): Generator<{ id: number; dataStart: number; dataSize: number; next: number }> {
  let p = start;
  while (p < end) {
    const [id, idLen] = readVint(buf, p, false);
    if (id < 0) return;
    const [size, sizeLen] = readVint(buf, p + idLen, true);
    if (size < 0) return;
    const dataStart = p + idLen + sizeLen;
    // 未知长度（全 1）按剩余空间处理
    const dataSize = size === (1 << (7 * (sizeLen))) - 1 ? end - dataStart : size;
    if (dataStart + dataSize > end) return;
    yield { id, dataStart, dataSize, next: dataStart + dataSize };
    p = dataStart + dataSize;
  }
}

/** CodecID → ffprobe 风格短名（MediaInfo 侧栏展示用）。 */
const CODEC_MAP: Record<string, string> = {
  V_VP9: 'vp9',
  V_VP8: 'vp8',
  V_AV1: 'av1',
  V_MPEG4_ISO_AVC: 'h264',
  V_MPEGH_HEVC: 'h265',
  V_MPEG1: 'mpeg1video',
  V_MPEG2: 'mpeg2video',
  V_REAL_RV40: 'rv40',
  V_PRORES: 'prores',
  A_OPUS: 'opus',
  A_VORBIS: 'vorbis',
  A_AAC: 'aac',
  A_MPEG_L3: 'mp3',
  A_MPEG_L2: 'mp2',
  A_FLAC: 'flac',
  A_AC3: 'ac3',
  A_EAC3: 'eac3',
  A_DTS: 'dts',
  A_PCM_INT_LIT: 'pcm_s16le',
};

function u32be(buf: Uint8Array, off: number): number {
  return (
    buf[off] * 0x1000000 + buf[off + 1] * 0x10000 + buf[off + 2] * 0x100 + buf[off + 3]
  );
}

export function parseMatroska(head: Uint8Array, totalSize: number): MatroskaResult | null {
  // EBML 头（0x1A45DFA3）必须存在
  if (head.byteLength < 16) return null;
  if (u32be(head, 0) !== 0x1a45dfa3) return null;

  const result: MatroskaResult = { timecodeScaleNs: 1_000_000, tracks: [] };
  let duration = -1;

  // 顶层：找 Segment（0x18538067）
  const top = children(head, 0, head.byteLength);
  for (const el of top) {
    if (el.id !== 0x18538067) continue;
    const segStart = el.dataStart;
    const segEnd = Math.min(el.dataStart + el.dataSize, head.byteLength);
    for (const sub of children(head, segStart, segEnd)) {
      // Info（0x1549A966）
      if (sub.id === 0x1549a966) {
        const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
        for (const leaf of children(head, sub.dataStart, sub.dataStart + sub.dataSize)) {
          if (leaf.id === 0x2ad7b1 && leaf.dataSize <= 4) {
            // TimecodeScale：无符号，纳秒
            let scale = 0;
            for (let i = 0; i < leaf.dataSize; i++) {
              scale = scale * 0x100 + head[leaf.dataStart + i];
            }
            if (scale > 0) result.timecodeScaleNs = scale;
          } else if (leaf.id === 0x4489 && leaf.dataSize === 4) {
            // Duration：IEEE float32
            duration = v.getFloat32(leaf.dataStart);
          } else if (leaf.id === 0x4489 && leaf.dataSize === 8) {
            duration = v.getFloat64(leaf.dataStart);
          } else if (leaf.id === 0x4484) {
            // MuxingApp / WritingApp 之前的 Title（0x7BA9）也可拿
          }
        }
      }
      // Tracks（0x1654AE6B）
      if (sub.id === 0x1654ae6b) {
        let trackIndex = 0;
        for (const entry of children(head, sub.dataStart, sub.dataStart + sub.dataSize)) {
          if (entry.id !== 0xae) continue;
          const track: MatroskaTrack = { index: trackIndex, type: 'other' };
          for (const leaf of children(head, entry.dataStart, entry.dataStart + entry.dataSize)) {
            switch (leaf.id) {
              case 0x83: {
                // TrackType：1=video 2=audio
                const t = head[leaf.dataStart];
                track.type = t === 1 ? 'video' : t === 2 ? 'audio' : 'other';
                break;
              }
              case 0x86: {
                const cid = td.decode(head.subarray(leaf.dataStart, leaf.dataStart + leaf.dataSize));
                track.codec = CODEC_MAP[cid] ?? cid.toLowerCase();
                break;
              }
              case 0xe0: {
                for (const vleaf of children(head, leaf.dataStart, leaf.dataStart + leaf.dataSize)) {
                  if (vleaf.id === 0xb0 && vleaf.dataSize <= 4) {
                    let w = 0;
                    for (let i = 0; i < vleaf.dataSize; i++) w = w * 0x100 + head[vleaf.dataStart + i];
                    track.width = w;
                  } else if (vleaf.id === 0xba && vleaf.dataSize <= 4) {
                    let h = 0;
                    for (let i = 0; i < vleaf.dataSize; i++) h = h * 0x100 + head[vleaf.dataStart + i];
                    track.height = h;
                  }
                }
                break;
              }
              default:
                break;
            }
          }
          result.tracks.push(track);
          trackIndex++;
        }
      }
      // 只处理前两个顶层子元素（Info/Tracks 通常在前）；见到 Cluster（0x1F43B675）就停
      if (sub.id === 0x1f43b675) break;
    }
    break;
  }

  if (duration > 0) {
    const seconds = (duration * result.timecodeScaleNs) / 1e9;
    if (Number.isFinite(seconds) && seconds > 0 && seconds < 86400 * 7) {
      result.duration = seconds;
    }
  }
  if (result.tracks.length === 0 && !result.duration) return null;
  if (totalSize > 0 && result.duration && result.duration > 0) {
    // bitrate 由 extract.ts 统一算
  }
  return result;
}

/** 转成前端 MediaInfo 读的 metadata 键（与 mp4Metadata 同款命名）。 */
export function matroskaMetadata(r: MatroskaResult, totalSize = 0): Record<string, string> {
  const out: Record<string, string> = {
    'stream:format': 'matroska,webm',
    'stream:formatLong': 'Matroska / WebM',
  };
  if (r.duration && Number.isFinite(r.duration)) {
    out['stream:duration'] = r.duration.toFixed(6);
    if (totalSize > 0) out['stream:bitrate'] = String(Math.round((totalSize * 8) / r.duration));
  }
  for (const t of r.tracks) {
    const prefix = `stream:stream_${t.index}_${t.type}`;
    if (t.codec) out[`${prefix}_codec`] = t.codec;
    if (t.width) out[`${prefix}_width`] = String(t.width);
    if (t.height) out[`${prefix}_height`] = String(t.height);
  }
  return out;
}
