// src/lib/errors.ts
var CodeUnsupportedArchiveType = 40056;
var CodeIOFailed = 50004;
var AppError = class extends Error {
  constructor(code, msg, raw) {
    super(msg);
    this.code = code;
    this.msg = msg;
    this.raw = raw;
    this.name = "AppError";
  }
  code;
  msg;
  raw;
};

// src/lib/zipread.ts
var ZipError = class extends AppError {
  constructor(msg, raw) {
    super(CodeUnsupportedArchiveType, msg, raw);
    this.name = "ZipError";
  }
};
var ZipIOError = class extends AppError {
  constructor(msg, raw) {
    super(CodeIOFailed, msg, raw);
    this.name = "ZipIOError";
  }
};
function u16(b, off) {
  return b[off] | b[off + 1] << 8;
}
function u32(b, off) {
  return (b[off] | b[off + 1] << 8 | b[off + 2] << 16 | b[off + 3] << 24) >>> 0;
}
function dosDate(time, date) {
  const sec = (time & 31) * 2;
  const min = time >> 5 & 63;
  const hour = time >> 11 & 31;
  const day = date & 31;
  const month = (date >> 5 & 15) - 1;
  const year = 1980 + (date >> 9 & 127);
  const d = new Date(Date.UTC(year, month, day, hour, min, sec));
  return isNaN(d.getTime()) ? /* @__PURE__ */ new Date(0) : d;
}
var EOCD_MIN = 22;
var EOCD_MAX_TAIL = EOCD_MIN + 65535;
async function readCentralDirectory(read, fileSize, decodeName) {
  if (fileSize < EOCD_MIN) throw new ZipError("File is too small to be a zip archive");
  const tailStart = Math.max(0, fileSize - EOCD_MAX_TAIL);
  const tail = await read(tailStart, fileSize - 1);
  let eocd = -1;
  let entryCount = 0;
  let cdSize = 0;
  let cdOffset = 0;
  for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
    if (u32(tail, i) !== 101010256) continue;
    const commentLen = u16(tail, i + 20);
    if (i + EOCD_MIN + commentLen !== tail.length) continue;
    entryCount = u16(tail, i + 10);
    cdSize = u32(tail, i + 12);
    cdOffset = u32(tail, i + 16);
    if (entryCount === 65535 || cdSize === 4294967295 || cdOffset === 4294967295) continue;
    if (cdOffset + cdSize !== tailStart + i) continue;
    eocd = i;
    break;
  }
  if (eocd < 0) throw new ZipError("End of central directory not found (not a zip file?)");
  const cd = await read(cdOffset, cdOffset + cdSize - 1);
  const entries = [];
  let off = 0;
  for (let i = 0; i < entryCount; i++) {
    if (off + 46 > cd.length || u32(cd, off) !== 33639248) {
      throw new ZipError(`Corrupt central directory entry #${i}`);
    }
    const flags = u16(cd, off + 8);
    const method = u16(cd, off + 10);
    const mtime = dosDate(u16(cd, off + 12), u16(cd, off + 14));
    const crc32 = u32(cd, off + 16);
    const compressedSize = u32(cd, off + 20);
    const size = u32(cd, off + 24);
    const nameLen = u16(cd, off + 28);
    const extraLen = u16(cd, off + 30);
    const commentLen = u16(cd, off + 32);
    const localHeaderOffset = u32(cd, off + 42);
    const nameBytes = cd.slice(off + 46, off + 46 + nameLen);
    const utf8 = (flags & 2048) !== 0;
    const name = utf8 || !decodeName ? new TextDecoder("utf-8").decode(nameBytes) : decodeName(nameBytes);
    const isDir = name.endsWith("/") || (flags & 16) !== 0;
    entries.push({
      name,
      nameBytes,
      isDir,
      size,
      compressedSize,
      method,
      crc32,
      localHeaderOffset,
      mtime,
      flags
    });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
async function readEntry(read, entry) {
  if (entry.flags & 1) {
    throw new ZipError(`Encrypted entry "${entry.name}" is not supported`);
  }
  const lfh = await read(entry.localHeaderOffset, entry.localHeaderOffset + 29);
  if (u32(lfh, 0) !== 67324752) throw new ZipError("Bad local file header");
  const lfhNameLen = u16(lfh, 26);
  const lfhExtraLen = u16(lfh, 28);
  const dataStart = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
  const raw = await read(dataStart, dataStart + entry.compressedSize - 1);
  if (entry.method === 0) {
    if (raw.length < entry.size) throw new ZipError("Stored entry truncated");
    return raw.length === entry.size ? raw : raw.slice(0, entry.size);
  }
  if (entry.method === 8) {
    const ds = new DecompressionStream("deflate-raw");
    const stream = new Blob([raw]).stream().pipeThrough(ds);
    if (entry.size > MAX_INFLATE_BYTES) {
      throw new ZipError(
        `Entry declares ${entry.size} bytes, exceeding the ${MAX_INFLATE_BYTES} byte inflate limit`
      );
    }
    if (entry.compressedSize > 0 && entry.size > entry.compressedSize * 1032 + 4096) {
      throw new ZipError("Entry declares more data than deflate could produce (corrupt or forged)");
    }
    const out = new Uint8Array(entry.size);
    let filled = 0;
    const reader = stream.getReader();
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      if (filled + value.length > entry.size) {
        throw new ZipError("Inflated data exceeds declared size (possible zip bomb)");
      }
      out.set(value, filled);
      filled += value.length;
    }
    if (filled !== entry.size) throw new ZipError("Inflated size mismatch");
    return out;
  }
  throw new ZipError(`Unsupported compression method ${entry.method}`);
}
var MAX_INFLATE_BYTES = 128 * 1024 * 1024;
function safeEntryPath(name, sanitize = false) {
  if (name.includes("\0")) return null;
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) return null;
  const segs = [];
  for (const raw of name.split(/[\\/]/)) {
    if (raw.includes("\0")) return null;
    if (raw === "" || raw === ".") continue;
    if (raw === "..") return null;
    const seg = sanitize ? raw.replace(/[:*?"<>|]/g, "_") : raw;
    if (seg.length > 255) return null;
    segs.push(seg);
  }
  if (!segs.length) return null;
  return segs;
}
export {
  ZipError,
  ZipIOError,
  readCentralDirectory,
  readEntry,
  safeEntryPath
};
