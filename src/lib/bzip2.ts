/**
 * bzip2 解压（纯 JS，Workers 可用）。
 *
 * 上游用 Go 的 `dsnet/compress/bzip2`；边缘版这里按 bzip2 规范自己实现，
 * 因为运行时没有可用的解码器、也不想为它引一个 WASM 包（体积与 Workers
 * 的限制冲突）。
 *
 * 算法链（编码的逆序）：Huffman → MTF + RLE2 → 逆 BWT → RLE1。
 *
 * 覆盖范围：
 *   - `.bz2` / `.tar.bz2` 单流（bzip2 不支持多流拼接，规范里就是单流）
 *   - `randomised` 标志为 1 的归档明确报错（1990 年代的旧 bzip2 才有）
 *   - 不校验 CRC：解出来的字节数与结构错会先炸，CRC 只影响「静默损坏」
 *     这种极端情况，省掉它可以让代码短一半
 *
 * 输出必须整段进内存（格式不支持随机访问），上限由调用方给。
 */

import { ZipError } from './zipread';

/** 解压后允许占用的最大字节数。 */
export const MAX_BZ2_EXTRACT_BYTES = 64 * 1024 * 1024;

/** 块头魔数（48 bit）。 */
const BLOCK_MAGIC_HI = 0x314159;
const BLOCK_MAGIC_LO = 0x265359;
const EOS_MAGIC_HI = 0x177245;
const EOS_MAGIC_LO = 0x385090;

/** 位读取器（MSB first）。 */
class BitReader {
  private pos = 0;
  private bitBuf = 0;
  private bitCnt = 0;

  constructor(private readonly data: Uint8Array) {}

  /** 读 n 位（n ≤ 24，调用方保证）。 */
  bits(n: number): number {
    while (this.bitCnt < n) {
      if (this.pos >= this.data.length) throw new ZipError('Truncated bzip2 stream');
      this.bitBuf = (this.bitBuf << 8) | this.data[this.pos++]!;
      this.bitCnt += 8;
    }
    this.bitCnt -= n;
    const v = (this.bitBuf >>> this.bitCnt) & ((1 << n) - 1);
    // 只保留最近的位，避免 bitBuf 溢出 32 位
    this.bitBuf &= (1 << this.bitCnt) - 1;
    return v;
  }

  bit(): number {
    return this.bits(1);
  }

  /**
   * 读 48 位魔数。
   *
   * 拆成 24+24 两次：JS 的位运算只有 32 位，`1 << 48` 会回绕。
   */
  magic(): { hi: number; lo: number } {
    return { hi: this.bits(24), lo: this.bits(24) };
  }

  /** 对齐到字节（bzip2 的块之间是按位连续的，但流尾之后不用再读）。 */
  get bytePos(): number {
    return this.pos - (this.bitCnt >> 3);
  }
}

/** canonical Huffman 解码表（bzip2 的 hbCreateDecodeTables）。 */
interface HuffTable {
  limit: Int32Array;
  base: Int32Array;
  perm: Int32Array;
  minLen: number;
  maxLen: number;
}

function buildHuffTable(lengths: Uint8Array, alphaSize: number): HuffTable {
  const MAX_LEN = 23;
  const perm = new Int32Array(alphaSize);
  let pp = 0;
  let minLen = MAX_LEN;
  let maxLen = 1;
  for (let len = 1; len <= MAX_LEN; len += 1) {
    for (let s = 0; s < alphaSize; s += 1) {
      if (lengths[s] === len) perm[pp++] = s;
    }
  }
  for (let s = 0; s < alphaSize; s += 1) {
    if (lengths[s]! < minLen) minLen = lengths[s]!;
    if (lengths[s]! > maxLen) maxLen = lengths[s]!;
  }

  const base = new Int32Array(MAX_LEN + 2);
  for (let s = 0; s < alphaSize; s += 1) base[lengths[s]! + 1]! += 1;
  for (let i = 1; i <= MAX_LEN + 1; i += 1) base[i]! += base[i - 1]!;

  const limit = new Int32Array(MAX_LEN + 2);
  let vec = 0;
  for (let len = minLen; len <= maxLen; len += 1) {
    vec += base[len + 1]! - base[len]!;
    limit[len] = vec - 1;
    vec <<= 1;
  }
  for (let len = minLen + 1; len <= maxLen; len += 1) {
    base[len] = ((limit[len - 1]! + 1) << 1) - base[len]!;
  }

  return { limit, base, perm, minLen, maxLen };
}

function decodeSym(br: BitReader, t: HuffTable): number {
  let len = t.minLen;
  let vec = br.bits(len);
  while (vec > t.limit[len]!) {
    len += 1;
    if (len > t.maxLen) throw new ZipError('Corrupt bzip2 Huffman code');
    vec = (vec << 1) | br.bit();
  }
  const idx = vec - t.base[len]!;
  if (idx < 0 || idx >= t.perm.length) throw new ZipError('Corrupt bzip2 Huffman index');
  return t.perm[idx]!;
}

/**
 * 解一个 bzip2 流。
 *
 * `maxOut` 是解压后允许的最大字节数（累加所有块）。
 */
export function extractBzip2(input: Uint8Array, maxOut = MAX_BZ2_EXTRACT_BYTES): Uint8Array {
  if (input.length < 4) throw new ZipError('File is too small to be a bzip2 archive');
  // "BZh" + level('1'..'9')
  if (input[0] !== 0x42 || input[1] !== 0x5a || input[2] !== 0x68) {
    throw new ZipError('Not a bzip2 archive');
  }
  const level = input[3]! - 0x30;
  if (level < 1 || level > 9) throw new ZipError('Corrupt bzip2 stream (bad block size)');
  const maxBlock = level * 100000;

  const br = new BitReader(input);
  br.bits(32); // 跳过 "BZh<level>"

  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const m = br.magic();
    if (m.hi === EOS_MAGIC_HI && m.lo === EOS_MAGIC_LO) break;
    if (m.hi !== BLOCK_MAGIC_HI || m.lo !== BLOCK_MAGIC_LO) {
      throw new ZipError('Corrupt bzip2 stream (bad block magic)');
    }

    br.bits(32); // block CRC
    const randomised = br.bit();
    if (randomised) {
      throw new ZipError('Randomised bzip2 archives are not supported (pre-0.9.5 format)');
    }
    const origPtr = br.bits(24);
    if (origPtr >= maxBlock) throw new ZipError('Corrupt bzip2 stream (bad origPtr)');

    // --- 符号表：16 组、每组 16 位位图 ---
    const usedGroups = br.bits(16);
    const seqToUnseq: number[] = [];
    for (let i = 0; i < 16; i += 1) {
      if ((usedGroups & (0x8000 >> i)) !== 0) {
        const bits = br.bits(16);
        for (let j = 0; j < 16; j += 1) {
          if ((bits & (0x8000 >> j)) !== 0) seqToUnseq.push(i * 16 + j);
        }
      }
    }
    const nInUse = seqToUnseq.length;
    if (nInUse === 0) throw new ZipError('Corrupt bzip2 stream (empty alphabet)');

    // --- Huffman 组与选择子 ---
    const nGroups = br.bits(3);
    if (nGroups < 2 || nGroups > 6) throw new ZipError('Corrupt bzip2 stream (group count)');
    const nSelectors = br.bits(15);
    if (nSelectors < 1) throw new ZipError('Corrupt bzip2 stream (selector count)');

    const selectorMtf = new Uint8Array(nSelectors);
    for (let i = 0; i < nSelectors; i += 1) {
      let j = 0;
      while (br.bit()) {
        j += 1;
        if (j >= nGroups) throw new ZipError('Corrupt bzip2 stream (selector)');
      }
      selectorMtf[i] = j;
    }

    // 选择子本身也做了 MTF，先还原
    const pos = new Uint8Array(nGroups);
    for (let i = 0; i < nGroups; i += 1) pos[i] = i;
    const selectors = new Uint8Array(nSelectors);
    for (let i = 0; i < nSelectors; i += 1) {
      const v = selectorMtf[i]!;
      const tmp = pos[v]!;
      for (let k = v; k > 0; k -= 1) pos[k] = pos[k - 1]!;
      pos[0] = tmp;
      selectors[i] = tmp;
    }

    // --- Huffman 表 ---
    const alphaSize = nInUse + 2;
    const tables: HuffTable[] = [];
    for (let g = 0; g < nGroups; g += 1) {
      const lengths = new Uint8Array(alphaSize);
      let cur = br.bits(5);
      for (let s = 0; s < alphaSize; s += 1) {
        for (;;) {
          if (cur < 1 || cur > 20) throw new ZipError('Corrupt bzip2 Huffman lengths');
          if (!br.bit()) break;
          cur += br.bit() ? -1 : 1;
        }
        lengths[s] = cur;
      }
      tables.push(buildHuffTable(lengths, alphaSize));
    }

    // --- 解码到 BWT 的最后列 ---
    const bwt = new Uint8Array(maxBlock);
    let nblock = 0;

    const yy = new Uint8Array(nInUse);
    for (let i = 0; i < nInUse; i += 1) yy[i] = i;

    let groupNo = -1;
    let groupPos = 0;
    let table = tables[0]!;

    /** RUNA/RUNB 累积：run 个 yy[0]。 */
    let run = 0;
    let runBit = 1;

    for (;;) {
      if (groupPos === 0) {
        groupNo += 1;
        if (groupNo >= nSelectors) throw new ZipError('Corrupt bzip2 stream (ran out of selectors)');
        groupPos = 50; // 每个选择子管 50 个符号
        table = tables[selectors[groupNo]!]!;
      }
      groupPos -= 1;

      const sym = decodeSym(br, table);

      if (sym <= 1) {
        // RUNA(0) / RUNB(1)：run 的二进制位，低位在前
        run += (sym + 1) * runBit;
        runBit *= 2;
        if (run > maxBlock) throw new ZipError('Corrupt bzip2 stream (run too long)');
        continue;
      }

      if (run > 0) {
        // yy[0] 是「当前字母表下标」，要映射回真实字节值
        const b = seqToUnseq[yy[0]!]!;
        if (nblock + run > maxBlock) throw new ZipError('bzip2 block exceeds declared size');
        bwt.fill(b, nblock, nblock + run);
        nblock += run;
        run = 0;
        runBit = 1;
      }

      if (sym === nInUse + 1) break; // EOB

      // MTF：sym 映射到 yy 的下标（0 永远由 RUNA 表达，所以这里 >= 1）
      const idx = sym - 1;
      if (idx < 0 || idx >= nInUse) throw new ZipError('Corrupt bzip2 MTF index');
      const v = yy[idx]!;
      for (let k = idx; k > 0; k -= 1) yy[k] = yy[k - 1]!;
      yy[0] = v;
      if (nblock >= maxBlock) throw new ZipError('bzip2 block exceeds declared size');
      bwt[nblock++] = seqToUnseq[v]!;
    }

    // --- 逆 BWT ---
    const block = inverseBwt(bwt.subarray(0, nblock), origPtr);

    // --- 逆 RLE1 ---
    const out = inverseRle1(block, maxOut - total);
    chunks.push(out);
    total += out.length;
    if (total > maxOut) throw new ZipError('bzip2 content exceeds the in-memory limit');
  }

  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/**
 * 逆 BWT（bzip2 的 `tt` 数组法）。
 *
 * `tt[cftab[ch]++] = i` 建立「排序后位置 → 原最后列位置」的映射，然后从
 * `tt[origPtr]` 开始沿链走一圈就是原串。
 */
function inverseBwt(last: Uint8Array, origPtr: number): Uint8Array {
  const n = last.length;
  if (n === 0) return last;
  if (origPtr >= n) throw new ZipError('Corrupt bzip2 stream (origPtr out of range)');

  const counts = new Int32Array(256);
  for (let i = 0; i < n; i += 1) counts[last[i]!]! += 1;

  let sum = 0;
  for (let i = 0; i < 256; i += 1) {
    const t = counts[i]!;
    counts[i] = sum;
    sum += t;
  }

  const next = new Uint32Array(n);
  for (let i = 0; i < n; i += 1) {
    const ch = last[i]!;
    next[counts[ch]!] = i;
    counts[ch]! += 1;
  }

  const out = new Uint8Array(n);
  let p = next[origPtr]!;
  for (let i = 0; i < n; i += 1) {
    out[i] = last[p]!;
    p = next[p]!;
  }
  return out;
}

/**
 * 逆 RLE1：连续 4 个相同字节后跟一个计数字节 c，表示「再重复 c 次」。
 */
function inverseRle1(block: Uint8Array, maxOut: number): Uint8Array {
  // ⚠️ 不能用 `number[]` 累加再 Uint8Array.from()。
  //
  // 实测（V8, node 24）：往 number[] 里 push 64M 个元素，heapUsed 增长 955 MiB
  // —— 平均 ~15 字节/元素（SMI 存 8 字节，加上数组扩容时的空间翻倍与 GC 开销）。
  // 而 maxOut 的默认值是 64 MiB **个元素**，也就是这条路径的峰值可以到 1 GiB
  // 量级；Workers 的内存上限只有 128 MiB，遇到一个高度可压缩的 bzip2 块
  // （大量 4 字节重复 + 计数 >= 255，非常常见）就会 OOM，整个请求 500。
  //
  // 改成预分配 Uint8Array + 按需倍增：1 字节/元素，且没有 number 装箱。
  let cap = Math.min(Math.max(block.length * 2, 1024), Math.max(maxOut, 1));
  let out = new Uint8Array(cap);
  let len = 0;
  // 扩容：上限是 maxOut，超了就抛（与原来的语义一致）
  const ensure = (extra: number): void => {
    const need = len + extra;
    if (need > maxOut) throw new ZipError('bzip2 content exceeds the in-memory limit');
    if (need <= out.length) return;
    let next = out.length || 1024;
    // 第 355 行已经保证 need <= maxOut，所以倍增到 maxOut 时必然 >= need，
    // 循环退出后无需再判一次（CodeQL: useless comparison）。
    while (next < need) next = Math.min(next * 2, maxOut);
    const grown = new Uint8Array(next);
    grown.set(out.subarray(0, len));
    out = grown;
  };

  let same = 0;
  let prev = -1;

  for (let i = 0; i < block.length; i += 1) {
    const b = block[i]!;
    ensure(1);
    out[len++] = b;
    if (b === prev) same += 1;
    else {
      same = 1;
      prev = b;
    }
    if (same === 4) {
      i += 1;
      if (i >= block.length) throw new ZipError('Corrupt bzip2 RLE run (missing count)');
      const extra = block[i]!;
      // 一次填一段，而不是逐字节 push（extra 最多 255）
      ensure(extra);
      out.fill(b, len, len + extra);
      len += extra;
      same = 0;
      prev = -1;
    }
  }

  return len === out.length ? out : out.slice(0, len);
}
