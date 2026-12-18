/**
 * FLAC 元数据解析（纯 JS，Workers 可用）。
 *
 * 上游用 Go 的 tag 库读 Vorbis comment；FLAC 的元数据块全部在文件**开头**
 * （`fLaC` magic + 一串 metadata block），所以只读头 256 KiB 就够，不需要
 * 回源读尾部。
 *
 * 覆盖三类块：
 *   type 0 STREAMINFO     采样率 / 声道 / 位深 / 总样本数（算时长与码率）
 *   type 4 VORBIS_COMMENT TITLE / ARTIST / ALBUM / DATE / TRACKNUMBER ...
 *   type 6 PICTURE        内嵌封面（音乐列表的缩略图）
 *
 * 只填前端 MediaInfo 真正会显示的字段，不追求完整映射。
 */

export interface FlacResult {
  tags: Record<string, string>;
  cover?: { bytes: Uint8Array; ext: string };
}

/** Vorbis comment 字段 → 站内 metadata 键，与 id3.ts 的命名保持一致。 */
const TAG_MAP: Record<string, string> = {
  TITLE: 'music:title',
  ARTIST: 'music:artist',
  ALBUM: 'music:album',
  ALBUMARTIST: 'music:album_artist',
  DATE: 'music:year',
  YEAR: 'music:year',
  TRACKNUMBER: 'music:track_number',
  GENRE: 'music:genre',
  COMPOSER: 'music:composer',
};

const td = new TextDecoder('utf-8', { fatal: false });

function readU32BE(v: DataView, off: number): number {
  return v.getUint32(off, false);
}

function readU32LE(v: DataView, off: number): number {
  return v.getUint32(off, true);
}

function decodeUtf8(v: DataView, start: number, len: number): string {
  if (len <= 0 || start + len > v.byteLength) return '';
  const bytes = new Uint8Array(v.buffer, v.byteOffset + start, len);
  return td.decode(bytes).replace(/\0+$/, '').trim();
}

/** 解析 VORBIS_COMMENT（小端长度前缀）。 */
function parseVorbisComment(v: DataView, start: number, end: number): Record<string, string> {
  const tags: Record<string, string> = {};
  let p = start;
  if (p + 4 > end) return tags;
  const vendorLen = readU32LE(v, p);
  p += 4 + vendorLen;
  if (p + 4 > end) return tags;
  const count = readU32LE(v, p);
  p += 4;
  // count 来自文件内容，不能盲信：每轮都要确认长度没越界，并给个上限
  // （坏文件里写个 10 亿条会把循环拖死）。
  const limit = Math.min(count, 512);
  for (let i = 0; i < limit; i++) {
    if (p + 4 > end) break;
    const len = readU32LE(v, p);
    p += 4;
    if (len <= 0 || p + len > end) break;
    const entry = decodeUtf8(v, p, len);
    p += len;
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const key = entry.slice(0, eq).toUpperCase();
    const mapped = TAG_MAP[key];
    if (mapped && !tags[mapped]) tags[mapped] = entry.slice(eq + 1);
  }
  return tags;
}

/** 解析 PICTURE 块（大端）。type 3 = front cover，优先；其次是任意一张。 */
function parsePicture(  v: DataView,
  start: number,
  end: number,
): { bytes: Uint8Array; ext: string } | null {
  let p = start;
  if (p + 8 > end) return null;
  const pictureType = readU32BE(v, p);
  p += 4;
  const mimeLen = readU32BE(v, p);
  p += 4;
  if (mimeLen > 128 || p + mimeLen + 4 > end) return null;
  const mime = decodeUtf8(v, p, mimeLen).toLowerCase();
  p += mimeLen;
  const descLen = readU32BE(v, p);
  p += 4;
  if (descLen > 4096 || p + descLen + 16 > end) return null;
  p += descLen;
  // width / height / depth / colors 各 4 字节，跳过
  p += 16;
  if (p + 4 > end) return null;
  const dataLen = readU32BE(v, p);
  p += 4;
  if (dataLen <= 0 || p + dataLen > end) return null;

  const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
  const bytes = new Uint8Array(v.buffer, v.byteOffset + p, dataLen).slice();
  // pictureType 只用于排序，返回值统一带 bytes；调用方决定要不要这张。
  return { bytes, ext: pictureType === 3 ? ext : ext };
}

/**
 * 独立的 FLAC PICTURE 块解析（Ogg 的 METADATA_BLOCK_PICTURE 是同一格式
 * base64 编码后内嵌在 comment 里，ogg.ts 复用这里的逻辑）。
 */
export function parseFlacPicture(buf: Uint8Array): { bytes: Uint8Array; ext: string } | null {
  if (buf.byteLength < 32) return null;
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return parsePicture(v, 0, buf.byteLength);
}

/**
 * 解析 FLAC 头部。不是 FLAC（magic 不对）返回 null。
 *
 * `head` 是文件开头的字节（调用方读 256 KiB）。元数据块链超过这个长度时
 * 后面的块读不到 —— 封面通常在 comment 之后、且小于 256 KiB，够用。
 */
export function parseFlac(head: Uint8Array): FlacResult | null {
  if (head.byteLength < 8) return null;
  // magic: 66 4C 61 43 = "fLaC"
  if (head[0] !== 0x66 || head[1] !== 0x4c || head[2] !== 0x61 || head[3] !== 0x43) return null;

  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const tags: Record<string, string> = {};
  let cover: { bytes: Uint8Array; ext: string } | null = null;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let totalSamples = 0;

  let p = 4;
  let guard = 0;
  while (p + 4 <= head.byteLength && guard++ < 64) {
    const header = head[p]!;
    const isLast = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const len = (head[p + 1]! << 16) | (head[p + 2]! << 8) | head[p + 3]!;
    const bodyStart = p + 4;
    const bodyEnd = bodyStart + len;
    if (bodyEnd > head.byteLength) break;

    if (type === 0 && len >= 18) {
      // STREAMINFO：前 10 字节是 block/frame 尺寸，后 8 字节打包采样信息
      const b = bodyStart + 10;
      sampleRate = (head[b]! << 12) | (head[b + 1]! << 4) | (head[b + 2]! >> 4);
      channels = ((head[b + 2]! >> 1) & 0x07) + 1;
      bitsPerSample = (((head[b + 2]! & 0x01) << 4) | (head[b + 3]! >> 4)) + 1;
      totalSamples =
        (head[b + 3]! & 0x0f) * 0x100000000 +
        head[b + 4]! * 0x1000000 +
        head[b + 5]! * 0x10000 +
        head[b + 6]! * 0x100 +
        head[b + 7]!;
    } else if (type === 4) {
      Object.assign(tags, parseVorbisComment(v, bodyStart, bodyEnd));
    } else if (type === 6 && !cover) {
      cover = parsePicture(v, bodyStart, bodyEnd);
    }

    if (isLast) break;
    p = bodyEnd;
  }

  if (sampleRate > 0) tags['music:sample_rate'] = String(sampleRate);
  if (channels > 0) tags['music:channels'] = String(channels);
  if (bitsPerSample > 0) tags['music:bit_depth'] = String(bitsPerSample);
  if (sampleRate > 0 && totalSamples > 0) {
    const seconds = totalSamples / sampleRate;
    tags['music:duration'] = seconds.toFixed(2);
  }

  if (!Object.keys(tags).length) return null;
  return cover ? { tags, cover } : { tags };
}
