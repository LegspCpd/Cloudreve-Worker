/**
 * 极简 ZIP 读取器（只读）。为边缘版的解压 / 压缩包浏览实现。
 * 与 lib/zip.ts（打包器）配套。
 *
 * 设计约束（Cloudflare Workers）：
 *   - 内存 128MB 上限 → 绝不整包加载，通过调用方提供的 Range 读取器
 *     分段拉取 EOCD / 中央目录 / 条目数据；
 *   - 解压用运行时原生 `DecompressionStream('deflate-raw')`（store/deflate
 *     两种方法覆盖绝大多数 ZIP）；
 *   - 支持 ZIP64（>4GB / >65535 条目，审计 v5 #7）与传统 ZipCrypto 加密
 *     （调用方传 password）；AES 加密条目仍不支持。
 *
 * 结构与 PKWARE APPNOTE 6.3.x 对应：
 *   - EOCD      0x06054b50
 *   - ZIP64 EOCD 0x06064b50（+ locator 0x07064b50）
 *   - 中央目录  0x02014b50
 *   - 本地头    0x04034b50
 */

import { AppError, CodeIOFailed, CodeUnsupportedArchiveType } from './errors';

/** 归档目录项的公共形状（zip / 7z 共用，浏览接口只依赖这四个字段）。 */
export interface ArchiveEntry {
  /** 完整相对路径 */
  name: string;
  /** 未压缩大小 */
  size: number;
  isDir: boolean;
  mtime: Date;
}

export interface ZipEntry extends ArchiveEntry {
  /** 原始文件名字节（供非 UTF-8 编码二次解码） */
  nameBytes: Uint8Array;
  compressedSize: number;
  /** 0=store 8=deflate */
  method: number;
  crc32: number;
  localHeaderOffset: number;
  /** 通用标志位（bit0 加密，bit3 数据描述符，bit11 UTF-8 名） */
  flags: number;
  /** 原始 DOS 时间/日期字段（ZipCrypto 校验字节用） */
  dosTime: number;
  dosDate: number;
}

/**
 * 归档解析失败。
 *
 * 必须带 `CodeUnsupportedArchiveType` 交给上层：以前它是裸 `Error`，
 * `fail()` 把所有非 AppError 的异常一律当 `CodeDBError`，于是「这文件不是
 * zip」在前端渲染成「数据库操作失败 (End of central directory not found...)」
 * —— 用户看到的既不是真实原因，也误导排查方向。
 */
export class ZipError extends AppError {
  constructor(msg: string, raw?: unknown) {
    super(CodeUnsupportedArchiveType, msg, raw);
    this.name = 'ZipError';
  }
}

/** 读取归档字节时出的错（Range 读失败、存储后端异常）。走 50004 而不是格式错误。 */
export class ZipIOError extends AppError {
  constructor(msg: string, raw?: unknown) {
    super(CodeIOFailed, msg, raw);
    this.name = 'ZipIOError';
  }
}

/** 分段读取器：闭区间 [start, end] 字节。 */
export type RangeReader = (start: number, end: number) => Promise<Uint8Array>;

function u16(b: Uint8Array, off: number): number {
  return b[off]! | (b[off + 1]! << 8);
}
function u32(b: Uint8Array, off: number): number {
  return (b[off]! | (b[off + 1]! << 8) | (b[off + 2]! << 16) | (b[off + 3]! << 24)) >>> 0;
}

function dosDate(time: number, date: number): Date {
  const sec = (time & 0x1f) * 2;
  const min = (time >> 5) & 0x3f;
  const hour = (time >> 11) & 0x1f;
  const day = date & 0x1f;
  const month = ((date >> 5) & 0x0f) - 1;
  const year = 1980 + ((date >> 9) & 0x7f);
  const d = new Date(Date.UTC(year, month, day, hour, min, sec));
  return isNaN(d.getTime()) ? new Date(0) : d;
}

const EOCD_MIN = 22;
/** EOCD 最长尾部长度：注释最大 65535 + 固定 22 */
const EOCD_MAX_TAIL = EOCD_MIN + 65535;

/**
 * 定位并解析中央目录。`fileSize` 为整个 ZIP 的大小。
 * `decodeName` 可选：条目名未标 UTF-8 时用它解码（如 gbk）。
 *
 * ZIP64 支持（审计 v5 #7）：EOCD 字段为 0xffff/0xffffffff 时按 APPNOTE §4.3.9
 * 走 Zip64 EOCD（由其前的 20 字节 locator 指路）；条目里 0xffffffff 的
 * 大小/偏移从 ZIP64 extra field (0x0001) 补齐。
 */
export async function readCentralDirectory(
  read: RangeReader,
  fileSize: number,
  decodeName?: (bytes: Uint8Array) => string,
): Promise<ZipEntry[]> {
  if (fileSize < EOCD_MIN) throw new ZipError('File is too small to be a zip archive');

  const tailStart = Math.max(0, fileSize - EOCD_MAX_TAIL);
  const tail = await read(tailStart, fileSize - 1);

  // 从尾部向前扫 EOCD 魔数。ZIP 注释里可以合法包含魔数字节，所以每个
  // 候选都必须同时满足：注释长度与文件尾部吻合、中央目录正好在 EOCD 之前。
  // 否则一个伪造的 EOCD 能指向任意偏移，读穿存储后端或伪造目录项。
  let eocd = -1;
  let entryCount = 0;
  let cdSize = 0;
  let cdOffset = 0;
  let needZip64 = false;
  for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
    if (u32(tail, i) !== 0x06054b50) continue;
    const commentLen = u16(tail, i + 20);
    if (i + EOCD_MIN + commentLen !== tail.length) continue;
    entryCount = u16(tail, i + 10);
    cdSize = u32(tail, i + 12);
    cdOffset = u32(tail, i + 16);
    if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      // ZIP64：这些哨兵值不是错误，去 locator 找真值
      needZip64 = true;
      eocd = i;
      break;
    }
    if (cdOffset + cdSize !== tailStart + i) continue;
    eocd = i;
    break;
  }
  if (eocd < 0) throw new ZipError('End of central directory not found (not a zip file?)');

  if (needZip64) {
    // ZIP64 EOCD locator 固定在普通 EOCD 前 20 字节（无 disk 差异场景）
    const locAt = eocd - 20;
    if (locAt < 0 || u32(tail, locAt) !== 0x07064b50) {
      throw new ZipError('ZIP64 archive but locator is missing');
    }
    // locator 布局：sig(4) + zip64 EOCD 所在 disk(4) + zip64 EOCD 偏移(8, LE)
    // + 总 disk 数(4)
    let z64EocdOffset = 0;
    for (let k = 0; k < 8; k++) z64EocdOffset += tail[locAt + 8 + k]! * 0x100 ** k;
    // ZIP64 EOCD 固定 56 字节（不含扩展）
    const z64 = await read(z64EocdOffset, z64EocdOffset + 55);
    if (u32(z64, 0) !== 0x06064b50) throw new ZipError('Bad ZIP64 end of central directory');
    // ZIP64 EOCD：56 字节固定段，8 字节字段**小端**（ZIP 全部整数字段都是 LE）
    const le64 = (b: Uint8Array, off: number): number => {
      let v = 0;
      for (let i = 7; i >= 0; i--) v = v * 0x100 + b[off + i]!;
      return v;
    };
    const z64Total = le64(z64, 32); // 总条目数
    const z64CdSize = le64(z64, 40);
    const z64CdOffset = le64(z64, 48);
    if (z64CdOffset + z64CdSize !== z64EocdOffset) {
      throw new ZipError('ZIP64 central directory offset mismatch');
    }
    entryCount = Number(z64Total);
    cdSize = Number(z64CdSize);
    cdOffset = Number(z64CdOffset);
  }

  const cd = await read(cdOffset, cdOffset + cdSize - 1);
  const entries: ZipEntry[] = [];
  let off = 0;
  for (let i = 0; i < entryCount; i++) {
    if (off + 46 > cd.length || u32(cd, off) !== 0x02014b50) {
      throw new ZipError(`Corrupt central directory entry #${i}`);
    }
    const flags = u16(cd, off + 8);
    const method = u16(cd, off + 10);
    const dosTimeRaw = u16(cd, off + 12);
    const dosDateRaw = u16(cd, off + 14);
    const mtime = dosDate(dosTimeRaw, dosDateRaw);
    const crc32 = u32(cd, off + 16);
    let compressedSize = u32(cd, off + 20);
    let size = u32(cd, off + 24);
    const nameLen = u16(cd, off + 28);
    const extraLen = u16(cd, off + 30);
    const commentLen = u16(cd, off + 32);
    let localHeaderOffset = u32(cd, off + 42);
    const nameBytes = cd.slice(off + 46, off + 46 + nameLen);

    // ZIP64 extra field（0x0001）：只为「被 0xffffffff 哨兵顶掉」的字段补值，
    // 且按固定顺序出现：size → compressedSize → localHeaderOffset → diskStart。
    if (extraLen > 0) {
      let p = off + 46 + nameLen;
      const extraEnd = p + extraLen;
      while (p + 4 <= extraEnd && p + 4 <= cd.length) {
        const extId = u16(cd, p);
        const extSize = u16(cd, p + 2);
        if (p + 4 + extSize > extraEnd) break;
        if (extId === 0x0001) {
          let q = p + 4;
          // ZIP64 extra 的 8 字节值也是小端
          const take64 = (): number => {
            let v = 0;
            for (let k = 7; k >= 0; k--) v = v * 0x100 + cd[q + k]!;
            q += 8;
            return v;
          };
          if (size === 0xffffffff && q + 8 <= p + 4 + extSize) size = Number(take64());
          if (compressedSize === 0xffffffff && q + 8 <= p + 4 + extSize) {
            compressedSize = Number(take64());
          }
          if (localHeaderOffset === 0xffffffff && q + 8 <= p + 4 + extSize) {
            localHeaderOffset = Number(take64());
          }
          break;
        }
        p += 4 + extSize;
      }
    }

    const utf8 = (flags & 0x800) !== 0;
    const name = utf8 || !decodeName
      ? new TextDecoder('utf-8').decode(nameBytes)
      : decodeName(nameBytes);
    const isDir = name.endsWith('/') || (flags & 0x10) !== 0;
    entries.push({
      name,
      nameBytes,
      isDir,
      size: Number(size),
      compressedSize: Number(compressedSize),
      method,
      crc32,
      localHeaderOffset: Number(localHeaderOffset),
      mtime,
      flags,
      dosTime: dosTimeRaw,
      dosDate: dosDateRaw,
    });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * 读取并解压一个条目。调用方负责限制条目大小（防 zip bomb）。
 *
 * `password`：ZipCrypto（传统 PKWARE 加密，APPNOTE §6.1）条目的密码。
 * 之前直接抛「不支持」，现在支持 —— 密码错抛 ZipError（校验字节不符）。
 */
export async function readEntry(
  read: RangeReader,
  entry: ZipEntry,
  opts: { password?: string } = {},
): Promise<Uint8Array> {
  const encrypted = (entry.flags & 0x1) !== 0;
  if (encrypted && !opts.password) {
    throw new ZipError(`Encrypted entry "${entry.name}" requires a password`);
  }

  // 本地文件头：30 字节固定 + 名字 + 额外字段。中央目录里的偏移指向它。
  const lfh = await read(entry.localHeaderOffset, entry.localHeaderOffset + 29);
  if (u32(lfh, 0) !== 0x04034b50) throw new ZipError('Bad local file header');
  const lfhNameLen = u16(lfh, 26);
  const lfhExtraLen = u16(lfh, 28);
  const dataStart = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;

  // ZipCrypto 在压缩数据前还有 12 字节加密头
  const cipherOverhead = encrypted ? 12 : 0;
  const raw = await read(dataStart, dataStart + entry.compressedSize + cipherOverhead - 1);

  // ZipCrypto（审计 v5 #7）：解密得到的才是 store/deflate 载荷。
  // 校验字节：bit3（数据描述符）置位时用 DOS time 高字节，否则用 CRC 高字节。
  let data = raw;
  if (encrypted) {
    const { decryptZipCrypto } = await import('./zipCrypto');
    const checkByte =
      (entry.flags & 0x08) !== 0
        ? (entry.dosTime >> 8) & 0xff
        : (entry.crc32 >>> 24) & 0xff;
    data = decryptZipCrypto(raw, opts.password!, checkByte);
  }

  if (entry.method === 0) {
    if (data.length < entry.size) throw new ZipError('Stored entry truncated');
    return data.length === entry.size ? data : data.slice(0, entry.size);
  }
  if (entry.method === 8) {
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
    // ⚠️ `entry.size` 来自中央目录，是**声明值**，最大可到 4 GiB（zip 格式上限）。
    // 直接 `new Uint8Array(entry.size)` 会让一个伪造/损坏的条目在解压前就把
    // 这么多内存占掉 —— Workers 上限 128 MiB，分配即失败，且失败发生在任何
    // 数据被读到之前（连“压缩比异常”都还没来得及判断）。
    //
    // 两层防护：
    //   1. deflate 的理论最大压缩比约 1032:1，压缩数据这么小是吸不出这么大
    //      解压结果的，直接判为损坏；
    //   2. 无论声明多少，单条目输出都不该超过 MAX_INFLATE_BYTES。
    // 真正的大小上限仍由上游（workflow.ts 的 MAX_EXTRACT_ENTRY_BYTES）把关，
    // 这里只挡住“声明值离谱到会先炸内存”的形态。
    if (entry.size > MAX_INFLATE_BYTES) {
      throw new ZipError(
        `Entry declares ${entry.size} bytes, exceeding the ${MAX_INFLATE_BYTES} byte inflate limit`,
      );
    }
    if (entry.compressedSize > 0 && entry.size > entry.compressedSize * 1032 + 4096) {
      throw new ZipError('Entry declares more data than deflate could produce (corrupt or forged)');
    }
    const out = new Uint8Array(entry.size);
    let filled = 0;
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (filled + value.length > entry.size) {
        throw new ZipError('Inflated data exceeds declared size (possible zip bomb)');
      }
      out.set(value, filled);
      filled += value.length;
    }
    if (filled !== entry.size) throw new ZipError('Inflated size mismatch');
    return out;
  }
  throw new ZipError(`Unsupported compression method ${entry.method}`);
}

/**
 * 把 ZIP 条目名整理成安全路径段。拒绝绝对路径与 `..` 穿越；
 * 空段和 `.` 被去掉。非法返回 null。
 */
/**
 * 单条目解压输出的硬上限。
 *
 * zip 格式允许声明到 4 GiB，但解压缓冲是一次性预分配的
 * （`new Uint8Array(entry.size)`），所以声明值直接等于内存占用。
 * Workers 只有 128 MiB，这个上限把“伪造一个超大 size 字段”挡在分配之前。
 *
 * 业务上的真实上限在 workflow.ts 的 MAX_EXTRACT_ENTRY_BYTES（100 MiB），
 * 两者取小；这里设 128 MiB 是为了让本模块单独被调用时也不会炸。
 */
const MAX_INFLATE_BYTES = 128 * 1024 * 1024;

export function safeEntryPath(name: string, sanitize = false): string[] | null {
  // NUL 会被 Postgres text 拒绝（直接 500），在对象键里也是脏数据；
  // 上游 remoteDownloadDestination 同样显式拒绝 NUL 段。
  if (name.includes('\0')) return null;
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return null;
  const segs: string[] = [];
  for (const raw of name.split(/[\\/]/)) {
    if (raw.includes('\0')) return null;
    if (raw === '' || raw === '.') continue;
    if (raw === '..') return null;
    // 归档里的文件名可以含 `:` `?` 这些云盘禁止的字符。解压时把非法字符
    // 换成 `_`，别让一个条目把整个任务打挂（discussion #2483）。
    // 目录分隔符已在上一步拆开，这里只处理文件名级非法字符。
    const seg = sanitize ? raw.replace(/[:*?"<>|]/g, '_') : raw;
    if (seg.length > 255) return null;
    segs.push(seg);
  }
  if (!segs.length) return null;
  return segs;
}
