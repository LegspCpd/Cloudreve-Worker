// src/lib/zip.ts
var crcTable = null;
function getCrcTable() {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  crcTable = table;
  return table;
}
var Crc32 = class {
  crc = 4294967295;
  update(bytes) {
    const table = getCrcTable();
    let c = this.crc;
    for (let i = 0; i < bytes.length; i += 1) {
      c = table[(c ^ bytes[i]) & 255] ^ c >>> 8;
    }
    this.crc = c >>> 0;
  }
  get value() {
    return (this.crc ^ 4294967295) >>> 0;
  }
};
var LOCAL_HEADER_SIG = 67324752;
var DATA_DESCRIPTOR_SIG = 134695760;
var CENTRAL_HEADER_SIG = 33639248;
var EOCD_SIG = 101010256;
var GENERAL_FLAGS = 8 | 2048;
var MAX_ENTRIES = 65535;
var MAX_SIZE = 4294967295;
var ZipLimitError = class extends Error {
};
function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1,
    date: year - 1980 << 9 | date.getMonth() + 1 << 5 | date.getDate()
  };
}
function writeU16(b, at, v) {
  b[at] = v & 255;
  b[at + 1] = v >>> 8 & 255;
  return at + 2;
}
function writeU32(b, at, v) {
  b[at] = v & 255;
  b[at + 1] = v >>> 8 & 255;
  b[at + 2] = v >>> 16 & 255;
  b[at + 3] = v >>> 24 & 255;
  return at + 4;
}
function createZipStream(entries) {
  if (entries.length > MAX_ENTRIES) {
    throw new ZipLimitError(`Too many entries: ${entries.length} > ${MAX_ENTRIES}`);
  }
  const encoder = new TextEncoder();
  const central = [];
  let index = 0;
  let offset = 0;
  let reader = null;
  let current = null;
  let crc = new Crc32();
  let size = 0;
  const push = (controller, bytes) => {
    controller.enqueue(bytes);
    offset += bytes.length;
  };
  return new ReadableStream({
    async pull(controller) {
      while (index < entries.length) {
        if (reader) {
          const { done, value } = await reader.read();
          if (done) {
            const desc = new Uint8Array(16);
            writeU32(desc, 0, DATA_DESCRIPTOR_SIG);
            writeU32(desc, 4, crc.value);
            writeU32(desc, 8, size);
            writeU32(desc, 12, size);
            push(controller, desc);
            current.crc = crc.value;
            current.size = size;
            central.push(current);
            reader = null;
            current = null;
            index += 1;
            continue;
          }
          const chunk = value;
          crc.update(chunk);
          size += chunk.length;
          if (size > MAX_SIZE) throw new ZipLimitError("Entry exceeds the 4 GiB ZIP limit");
          push(controller, chunk);
          continue;
        }
        const entry = entries[index];
        const nameBytes = encoder.encode(entry.name);
        const { time, date } = dosDateTime(entry.modifiedAt ?? /* @__PURE__ */ new Date());
        const header = new Uint8Array(30 + nameBytes.length);
        let at = writeU32(header, 0, LOCAL_HEADER_SIG);
        at = writeU16(header, at, 20);
        at = writeU16(header, at, GENERAL_FLAGS);
        at = writeU16(header, at, 0);
        at = writeU16(header, at, time);
        at = writeU16(header, at, date);
        at = writeU32(header, at, 0);
        at = writeU32(header, at, 0);
        at = writeU32(header, at, 0);
        at = writeU16(header, at, nameBytes.length);
        writeU16(header, at, 0);
        header.set(nameBytes, 30);
        const entryOffset = offset;
        push(controller, header);
        crc = new Crc32();
        size = 0;
        current = { nameBytes, crc: 0, size: 0, offset: entryOffset, time, date };
        if (entry.data) {
          const stream = typeof entry.data === "function" ? await entry.data() : entry.data;
          reader = stream.getReader();
        } else {
          const desc = new Uint8Array(16);
          writeU32(desc, 0, DATA_DESCRIPTOR_SIG);
          writeU32(desc, 4, 0);
          writeU32(desc, 8, 0);
          writeU32(desc, 12, 0);
          push(controller, desc);
          current.crc = 0;
          current.size = 0;
          central.push(current);
          current = null;
          index += 1;
        }
      }
      const centralStart = offset;
      for (const c of central) {
        const header = new Uint8Array(46 + c.nameBytes.length);
        let at = writeU32(header, 0, CENTRAL_HEADER_SIG);
        at = writeU16(header, at, 20);
        at = writeU16(header, at, 20);
        at = writeU16(header, at, GENERAL_FLAGS);
        at = writeU16(header, at, 0);
        at = writeU16(header, at, c.time);
        at = writeU16(header, at, c.date);
        at = writeU32(header, at, c.crc);
        at = writeU32(header, at, c.size);
        at = writeU32(header, at, c.size);
        at = writeU16(header, at, c.nameBytes.length);
        at = writeU16(header, at, 0);
        at = writeU16(header, at, 0);
        at = writeU16(header, at, 0);
        at = writeU16(header, at, 0);
        at = writeU32(header, at, 0);
        at = writeU32(header, at, c.offset);
        header.set(c.nameBytes, at);
        push(controller, header);
      }
      const centralSize = offset - centralStart;
      const eocd = new Uint8Array(22);
      let e = writeU32(eocd, 0, EOCD_SIG);
      e = writeU16(eocd, e, 0);
      e = writeU16(eocd, e, 0);
      e = writeU16(eocd, e, central.length);
      e = writeU16(eocd, e, central.length);
      e = writeU32(eocd, e, centralSize);
      e = writeU32(eocd, e, centralStart);
      writeU16(eocd, e, 0);
      push(controller, eocd);
      controller.close();
    }
  });
}
export {
  Crc32,
  ZipLimitError,
  createZipStream
};
