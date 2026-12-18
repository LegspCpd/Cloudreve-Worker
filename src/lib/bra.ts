/**
 * 7z 滤镜解码器（审计 v5 #7）：Delta + BCJ 家族（x86 / PPC / ARM / ARMT / SPARC）。
 *
 * 7z 的滤镜链：压缩时数据先过滤镜再进 LZMA；解压时先 LZMA 解出来再按链
 * 顺序做滤镜**逆变换**（这些滤镜的编解码互为逆运算，同一份代码双向用）。
 *
 * 逐字节对齐 7-zip 官方参考实现（Igor Pavlov，Public domain）移植：
 *   - x86   ← C/Bra86.c（2013-11-12 版，poco/SevenZip 同款）；
 *   - ARM/ARMT/PPC/SPARC ← C/Bra.c（2010-04-16 版，LZMA SDK）；
 *   - Delta ← C/Delta.c（2021-02-09 版）。
 * 移植后用 python `bcj` 扩展（py7zr 生态，同一套 7-zip 代码的 C 绑定）做
 * 逐字节对拍验证（见 test/bcj-parity-contract.mjs）。
 *
 * Coder ID（7zIn.cpp 的映射）：0x03 Delta、0x04 x86、0x05 PPC、0x07 ARM、
 * 0x08 ARMT、0x09 SPARC。BCJ2 (0x21) 需要 4 路输入流，不属于单流滤镜链，
 * 仍不支持；PPMd 是完整的压缩算法（不是滤镜），仍不支持。
 */

export interface FilterSpec {
  /** 7z coder id（低 8 位） */
  id: number;
  /** 滤镜属性字节（Delta 的距离 - 1 / BCJ 的起始 IP 小端 4 字节） */
  props: Uint8Array;
}

export function isFilterId(id: number): boolean {
  return id >= 0x03 && id <= 0x09 && id !== 0x06; // 0x06 IA64 不支持
}

// ---------------------------------------------------------------------------
// Delta（Delta.c Delta_Decode）
// ---------------------------------------------------------------------------

/**
 * Delta 解码。props 1 字节 = distance - 1（1..256）。
 * 等价实现：第 i 字节还原值 = 密文[i] + state[i % delta]，state 保存每条
 * 通道最近一次的**还原值**（单次整段调用与参考实现逐字节一致）。
 */
export function deltaDecode(buf: Uint8Array, props: Uint8Array): Uint8Array {
  const delta = (props.length > 0 ? props[0]! : 0) + 1;
  const state = new Uint8Array(delta);
  for (let i = 0; i < buf.length; i++) {
    const lane = i % delta;
    const b = (buf[i]! + state[lane]!) & 0xff;
    buf[i] = b;
    state[lane] = b;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// BCJ x86（Bra86.c 2013 版 x86_Convert，encoding=0）
// ---------------------------------------------------------------------------

/** ((((b) + 1) & 0xFE) == 0) ⇔ b === 0x00 || b === 0xFF */
function test86MSByte(b: number): boolean {
  return b === 0 || b === 0xff;
}

export function bcjX86Decode(buf: Uint8Array, props: Uint8Array): Uint8Array {
  let ip = 0;
  if (props.length >= 4) {
    ip = (props[0]! | (props[1]! << 8) | (props[2]! << 16) | (props[3]! << 24)) >>> 0;
  }
  let size = buf.length;
  if (size < 5) return buf;
  size -= 4;
  ip = (ip + 5) >>> 0;

  let pos = 0;
  let mask = 0; // *state & 7 —— 整段单次调用，初始 state = 0
  for (;;) {
    // 找下一个 0xE8/0xE9
    let p = pos;
    const limit = size;
    while (p < limit && (buf[p]! & 0xfe) !== 0xe8) p++;
    const d = p - pos;
    pos = p;
    if (p >= limit) {
      // 结束：state 保留（跨调用连续流才用；单次调用无所谓）
      return buf;
    }
    if (d > 2) {
      mask = 0;
    } else {
      mask = (mask >>> d) & 7;
      if (mask !== 0 && (mask > 4 || mask === 3 || test86MSByte(buf[p + ((mask >> 1) + 1)]!))) {
        mask = (mask >> 1) | 4;
        pos++;
        continue;
      }
    }

    if (test86MSByte(buf[p + 4]!)) {
      let v =
        (((buf[p + 4]! << 24) >>> 0) +
          (buf[p + 3]! << 16) +
          (buf[p + 2]! << 8) +
          buf[p + 1]!) >>> 0;
      const cur = (ip + pos) >>> 0;
      pos += 5;
      // encoding=0
      v = (v - cur) >>> 0;
      if (mask !== 0) {
        const sh = (mask & 6) << 2;
        if (test86MSByte((v >>> sh) & 0xff)) {
          v = (v ^ (((0x100 << sh) - 1) >>> 0)) >>> 0;
          v = (v - cur) >>> 0;
        }
        mask = 0;
      }
      buf[p + 1] = v & 0xff;
      buf[p + 2] = (v >>> 8) & 0xff;
      buf[p + 3] = (v >>> 16) & 0xff;
      // p[4] = (Byte)(0 - ((v >> 24) & 1))：还原 MSB（0 或 FF）
      buf[p + 4] = (v >>> 24) & 1 ? 0xff : 0x00;
    } else {
      mask = (mask >> 1) | 4;
      pos++;
    }
  }
}

// ---------------------------------------------------------------------------
// BCJ ARM（Bra.c 2010 ARM_Convert，encoding=0）
// ---------------------------------------------------------------------------

export function bcjArmDecode(buf: Uint8Array, props: Uint8Array): Uint8Array {
  let ip = 0;
  if (props.length >= 4) {
    ip = (props[0]! | (props[1]! << 8) | (props[2]! << 16) | (props[3]! << 24)) >>> 0;
  }
  if (buf.length < 4) return buf;
  const size = buf.length - 4;
  ip = (ip + 8) >>> 0;
  for (let i = 0; i <= size; i += 4) {
    if (buf[i + 3] === 0xeb) {
      let src = ((buf[i + 2]! << 16) | (buf[i + 1]! << 8) | buf[i]!) >>> 0;
      src = (src << 2) >>> 0;
      const dest = (src - ((ip + i) >>> 0)) >>> 0;
      const d = dest >>> 2;
      buf[i] = d & 0xff;
      buf[i + 1] = (d >>> 8) & 0xff;
      buf[i + 2] = (d >>> 16) & 0xff;
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// BCJ ARMT / Thumb（Bra.c 2010 ARMT_Convert，encoding=0）
// ---------------------------------------------------------------------------

export function bcjArmtDecode(buf: Uint8Array, props: Uint8Array): Uint8Array {
  let ip = 0;
  if (props.length >= 4) {
    ip = (props[0]! | (props[1]! << 8) | (props[2]! << 16) | (props[3]! << 24)) >>> 0;
  }
  if (buf.length < 4) return buf;
  const size = buf.length - 4;
  ip = (ip + 4) >>> 0;
  for (let i = 0; i <= size; i += 2) {
    if ((buf[i + 1]! & 0xf8) === 0xf0 && (buf[i + 3]! & 0xf8) === 0xf8) {
      let src =
        ((((buf[i + 1]! & 0x7) << 19) >>> 0) |
          (((buf[i]! << 11) >>> 0)) |
          (((buf[i + 3]! & 0x7) << 8) >>> 0) |
          buf[i + 2]!) >>> 0;
      src = (src << 1) >>> 0;
      const dest = (src - ((ip + i) >>> 0)) >>> 0;
      const d = dest >>> 1;
      buf[i + 1] = 0xf0 | ((d >>> 19) & 0x7);
      buf[i] = (d >>> 11) & 0xff;
      buf[i + 3] = 0xf8 | ((d >>> 8) & 0x7);
      buf[i + 2] = d & 0xff;
      i += 2;
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// BCJ PPC（Bra.c 2010 PPC_Convert，encoding=0）
// ---------------------------------------------------------------------------

export function bcjPpcDecode(buf: Uint8Array, props: Uint8Array): Uint8Array {
  let ip = 0;
  if (props.length >= 4) {
    ip = (props[0]! | (props[1]! << 8) | (props[2]! << 16) | (props[3]! << 24)) >>> 0;
  }
  if (buf.length < 4) return buf;
  const size = buf.length - 4;
  for (let i = 0; i <= size; i += 4) {
    // (data[i] >> 2) == 0x12 ⇔ 高 6 位是 0x48；低 2 位 == 1
    if (buf[i]! >> 2 === 0x12 && (buf[i + 3]! & 3) === 1) {
      const src =
        ((((buf[i]! & 3) << 24) >>> 0) +
          (buf[i + 1]! << 16) +
          (buf[i + 2]! << 8) +
          (buf[i + 3]! & ~3)) >>> 0;
      const dest = (src - ((ip + i) >>> 0)) >>> 0;
      buf[i] = 0x48 | ((dest >>> 24) & 0x3);
      buf[i + 1] = (dest >>> 16) & 0xff;
      buf[i + 2] = (dest >>> 8) & 0xff;
      buf[i + 3] = (buf[i + 3]! & 0x3) | (dest & 0xff);
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// BCJ SPARC（Bra.c 2010 SPARC_Convert，encoding=0）
// ---------------------------------------------------------------------------

export function bcjSparcDecode(buf: Uint8Array, props: Uint8Array): Uint8Array {
  let ip = 0;
  if (props.length >= 4) {
    ip = (props[0]! | (props[1]! << 8) | (props[2]! << 16) | (props[3]! << 24)) >>> 0;
  }
  if (buf.length < 4) return buf;
  const size = buf.length - 4;
  for (let i = 0; i <= size; i += 4) {
    if (
      (buf[i] === 0x40 && (buf[i + 1]! & 0xc0) === 0x00) ||
      (buf[i] === 0x7f && (buf[i + 1]! & 0xc0) === 0xc0)
    ) {
      let src =
        ((((buf[i]! << 24) >>> 0) +
          (buf[i + 1]! << 16) +
          (buf[i + 2]! << 8) +
          buf[i + 3]!) >>> 0);
      src = (src << 2) >>> 0;
      let dest = (src - ((ip + i) >>> 0)) >>> 0;
      dest = dest >>> 2;
      dest = ((((0 - ((dest >>> 22) & 1)) << 22) & 0x3fffffff) | (dest & 0x3fffff) | 0x40000000) >>> 0;
      buf[i] = (dest >>> 24) & 0xff;
      buf[i + 1] = (dest >>> 16) & 0xff;
      buf[i + 2] = (dest >>> 8) & 0xff;
      buf[i + 3] = dest & 0xff;
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// 调度
// ---------------------------------------------------------------------------

/** 按 7z coder id 应用对应滤镜（就地修改并返回原缓冲）。 */
export function applyFilterDecode(id: number, buf: Uint8Array, props: Uint8Array): Uint8Array {
  switch (id) {
    case 0x03:
      return deltaDecode(buf, props);
    case 0x04:
      return bcjX86Decode(buf, props);
    case 0x05:
      return bcjPpcDecode(buf, props);
    case 0x07:
      return bcjArmDecode(buf, props);
    case 0x08:
      return bcjArmtDecode(buf, props);
    case 0x09:
      return bcjSparcDecode(buf, props);
    default:
      throw new Error(`Unsupported 7z filter id 0x${id.toString(16)}`);
  }
}
