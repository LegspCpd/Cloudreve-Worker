/**
 * 媒体元数据提取编排（纯 JS，Workers 可用）。
 *
 * 上游靠 ffprobe/exiftool 等本机程序；Workers 里没有，这里用最小字节解析
 * 覆盖前端 MediaInfo 实际消费的字段。目标不是复刻 ffprobe 全部输出，而是
 * 「打开视频/音乐/图片时侧栏有信息、封面能显示」。
 *
 * 读取策略（见 indexer.ts）：头 256 KiB + 尾 2 MiB，避开整文件下载。
 */
import { parseMp4, mp4Metadata } from './mp4';
import { parseId3 } from './id3';
import { parseExif } from './exif';
import { parseFlac } from './flac';
import { parseImageMeta } from './imageMeta';
import { parseOgg } from './ogg';
import { parseMatroska, matroskaMetadata } from './matroska';

export interface ExtractInput {
  name: string;
  /** 文件头字节（0-256KiB） */
  head: Uint8Array;
  /** 文件尾字节（最后 2MiB），用于 ID3v1 与非 faststart 的 MP4 moov */
  tail: Uint8Array | null;
  /** 文件总大小，用于估算码率 */
  totalSize: number;
  /** 各开关，默认全关；由 settings 的 media_meta_* 决定 */
  enabled: { exif?: boolean; music?: boolean; ffprobe?: boolean };
}

export interface ExtractOutput {
  metadata: Record<string, string>;
  cover?: { bytes: Uint8Array; ext: string };
}

const MP4_EXT = new Set(['mp4', 'm4v', 'mov', '3gp', '3g2']);
const M4A_EXT = new Set(['m4a', 'mp4', 'aac', 'alac']);
const MP3_EXT = new Set(['mp3']);
const FLAC_EXT = new Set(['flac']);
const EXIF_EXT = new Set(['jpg', 'jpeg']);
// 新增覆盖（审计 v5 #9）：图片尺寸/EXIF 扩展、Ogg 音频、MKV/WebM/AVI 视频
const IMAGE_EXT = new Set(['png', 'webp', 'heic', 'heif', 'avif', 'hif']);
const OGG_EXT = new Set(['ogg', 'oga', 'opus', 'ogv']);
const MKV_EXT = new Set(['mkv', 'webm']);
/** AVI（RIFF）：只有 avih 头的宽高/帧数，单独处理 */
const AVI_EXT = new Set(['avi']);

function extOf(name: string): string {
  return name.split('.').pop()?.toLowerCase() ?? '';
}

/** 头+尾拼成一块连续字节供 MP4 解析器遍历（moov 在尾部的场景）。 */
function concat(head: Uint8Array, tail: Uint8Array | null): Uint8Array {
  if (!tail || tail.byteLength === 0) return head;
  const out = new Uint8Array(head.byteLength + tail.byteLength);
  out.set(head, 0);
  out.set(tail, head.byteLength);
  return out;
}

export function extractMediaMeta(input: ExtractInput): ExtractOutput | null {
  const ext = extOf(input.name);
  const metadata: Record<string, string> = {};
  let cover: ExtractOutput['cover'];

  // MP4/MOV：时长、分辨率、编码、多流（ffprobe 开关）
  if (input.enabled.ffprobe && MP4_EXT.has(ext)) {
    const buf = concat(input.head, input.tail);
    const parsed = parseMp4(buf, input.totalSize);
    if (parsed) Object.assign(metadata, mp4Metadata(parsed, input.totalSize));
  }

  // M4A/M4B：ilst 标签 + covr 封面（music 开关；与 ffprobe 独立，避免重复写 stream:*）
  if (input.enabled.music && M4A_EXT.has(ext)) {
    const buf = concat(input.head, input.tail);
    const parsed = parseMp4(buf, input.totalSize);
    if (parsed) {
      Object.assign(metadata, parsed.tags);
      if (parsed.cover) cover = parsed.cover;
    }
  }

  // MP3：ID3v2/v1 标签 + APIC 封面
  if (input.enabled.music && MP3_EXT.has(ext)) {
    const parsed = parseId3(input.head, input.tail);
    if (parsed) {
      Object.assign(metadata, parsed.tags);
      if (parsed.cover) cover = parsed.cover;
    }
  }

  // FLAC：STREAMINFO（采样率/位深/时长）+ Vorbis comment + PICTURE 封面。
  // 元数据块全在文件开头，不需要拼尾部。
  if (input.enabled.music && FLAC_EXT.has(ext)) {
    const parsed = parseFlac(input.head);
    if (parsed) {
      Object.assign(metadata, parsed.tags);
      if (parsed.cover) cover = parsed.cover;
    }
  }

  // JPEG EXIF
  if (input.enabled.exif && EXIF_EXT.has(ext)) {
    const parsed = parseExif(input.head);
    if (parsed) Object.assign(metadata, parsed.tags);
  }

  // PNG / WebP / HEIF / AVIF：尺寸 + 容器内 EXIF（exif 开关，与 jpg 同路）
  if (input.enabled.exif && IMAGE_EXT.has(ext)) {
    const parsed = parseImageMeta(ext, input.head);
    if (parsed) Object.assign(metadata, parsed);
  }

  // Ogg（vorbis / opus / flac-in-ogg）：流参数 + 注释头 + 尾页时长（music 开关）
  if (input.enabled.music && OGG_EXT.has(ext)) {
    const parsed = parseOgg(input.head, input.tail, input.totalSize);
    if (parsed) {
      Object.assign(metadata, parsed.metadata, parsed.tags);
      if (parsed.cover) cover = parsed.cover;
    }
  }

  // MKV / WebM：EBML Info/Tracks（ffprobe 开关）
  if (input.enabled.ffprobe && MKV_EXT.has(ext)) {
    const parsed = parseMatroska(concat(input.head, input.tail), input.totalSize);
    if (parsed) Object.assign(metadata, matroskaMetadata(parsed, input.totalSize));
  }

  // AVI：RIFF 'avih' 主头（宽高 + 微秒/帧）；帧数不可靠时只给尺寸
  if (input.enabled.ffprobe && AVI_EXT.has(ext)) {
    const parsed = parseAvi(input.head);
    if (parsed) Object.assign(metadata, parsed);
  }

  return Object.keys(metadata).length || cover ? { metadata, cover } : null;
}

/** RIFF AVI：avih 主头（dwMicroSecPerFrame / dwWidth / dwHeight / dwTotalFrames）。 */
function parseAvi(head: Uint8Array): Record<string, string> | null {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.byteLength < 64) return null;
  if (v.getUint32(0) !== 0x52494646 || v.getUint32(8) !== 0x41564920) return null; // RIFF/AVI
  // 在 LIST hdrl 里找 avih
  let p = 12;
  while (p + 8 <= head.byteLength) {
    const id = v.getUint32(p);
    const size = v.getUint32(p + 4);
    if (p + 8 + size > head.byteLength) break;
    if (id === 0x4c495354 && v.getUint32(p + 8) === 0x6864726c) {
      // 'LIST'/'hdrl'
      const q = p + 12;
      if (q + 8 <= head.byteLength && v.getUint32(q) === 0x61766968) {
        const out: Record<string, string> = {
          'stream:format': 'avi',
          'stream:formatLong': 'Audio Video Interleave',
        };
        const usecPerFrame = v.getUint32(q + 4 + 0, true);
        const width = v.getUint32(q + 4 + 32, true);
        const height = v.getUint32(q + 4 + 36, true);
        const totalFrames = v.getUint32(q + 4 + 24, true);
        if (width > 0) out['stream:stream_0_video_width'] = String(width);
        if (height > 0) out['stream:stream_0_video_height'] = String(height);
        if (usecPerFrame > 0 && totalFrames > 0) {
          const seconds = (usecPerFrame * totalFrames) / 1e6;
          if (seconds > 0 && seconds < 86400 * 7) {
            out['stream:duration'] = seconds.toFixed(6);
            out['stream:bitrate'] = String(Math.round((head.byteLength * 8) / seconds));
          }
        }
        return out;
      }
    }
    p += 8 + size + (size % 2);
    if (id === 0x4d4f5649) break; // 'movi' 数据块开始，元数据不会再出现
  }
  return null;
}
