/**
 * WebDAV 账号密码的存储形态。
 *
 * ## 为什么要能「还原」密码
 *
 * 上游 Cloudreve 的 `dav_accounts.password` 存的是**明文**：列表接口直接把
 * `password` 返回给前端，设置页的「连接信息」弹窗就原样显示，用户照着抄进
 * MT管理器 / RaiDrive。所以密码必须是**可展示**的，只存哈希会让弹窗显示一串
 * sha256，用户抄过去必然 401 —— 这是本仓库 2026-10-26 排查到的真实故障之一。
 *
 * ## 为什么不直接照抄明文
 *
 * 明文入库意味着「拖一次库 = 拿到所有人的 WebDAV 凭据」。这里用
 * AES-GCM 加密后以 `enc:v1:<base64(iv|密文)>`（无独立主密钥，派生自站点
 * `secret_key`）或 `enc:v2:`（配置了 `ENCRYPTION_MASTER_KEY` 时用它派生）
 * 存放。库单独泄露时这些密文解不开；接口返回时再解密给属主看。
 *
 * v2 的意义（第五节 #8）：`secret_key` 一旦轮换（导入旧库/运维手改），
 * 所有用 v1 封存的 DAV 账号密码一起解不开、全部 401；v2 的密钥来自独立
 * 的 `ENCRYPTION_MASTER_KEY`，轮换 `secret_key` 不影响新格式账号；v1 旧行
 * 在密钥未丢时继续可读（且认证成功后可按需重新封存为 v2）。
 *
 * ## 兼容历史形态
 *
 * 认证侧接受三种 `password` 列值，谁的库都能直接用：
 *   1. `enc:v1:…` / `enc:v2:…` —— 本文件加密的
 *   2. 64 位纯 hex —— 早期自建版存的 sha256（只读展示会返回空，见下）
 *   3. 其它 —— 上游导入的明文
 */
import { sha256Hex, timingSafeEqual } from './crypto';

const PREFIX_V1 = 'enc:v1:';
const PREFIX_V2 = 'enc:v2:';
const IV_BYTES = 12;

/**
 * 派生密钥材料。`{ primary, legacy }`：primary 用于新写入与 v2 解密，
 * legacy 用于读旧的 `enc:v1:` 行；传 string 表示两者相同（测试/旧调用）。
 */
export type DavPasswordKey = string | { primary: string; legacy?: string };

function keysOf(input: DavPasswordKey): { primary: string; legacy: string } {
  if (typeof input === 'string') return { primary: input, legacy: input };
  const primary = input.primary ?? '';
  const legacy = input.legacy ?? primary;
  return { primary, legacy };
}

function toB64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

const keyCache = new Map<string, Promise<CryptoKey>>();

/** 由密钥材料派生 AES-GCM key（按版本分开域，v1/v2 派生结果互不相同）。 */
function keyOf(secretKey: string, version: 'v1' | 'v2'): Promise<CryptoKey> {
  const cacheKey = `${version}:${secretKey}`;
  const cached = keyCache.get(cacheKey);
  if (cached) return cached;
  const p = (async () => {
    const material = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`cloudreve:dav-password:${version}:${secretKey}`),
    );
    return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  })();
  keyCache.set(cacheKey, p);
  return p;
}

/** 加密。密钥缺失（站点还没播种）时拒绝落库 —— 不再静默退化为明文（第五节 #1）。 */
export async function sealDavPassword(keyInput: DavPasswordKey, plain: string): Promise<string> {
  const { primary, legacy } = keysOf(keyInput);
  if (!primary) throw new Error('Site secret_key is required to seal DAV account passwords');
  // 配置了独立 ENCRYPTION_MASTER_KEY（primary != secret_key）时写 v2，
  // 以后轮换 secret_key 不会让这批账号一起失效；否则保持 v1。
  const version: 'v1' | 'v2' = primary !== legacy ? 'v2' : 'v1';
  const prefix = version === 'v2' ? PREFIX_V2 : PREFIX_V1;
  try {
    const key = await keyOf(primary, version);
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(plain),
    );
    const packed = new Uint8Array(iv.length + ct.byteLength);
    packed.set(iv, 0);
    packed.set(new Uint8Array(ct), iv.length);
    return prefix + toB64(packed);
  } catch (e) {
    throw new Error(
      'Failed to encrypt DAV account password: ' + (e instanceof Error ? e.message : String(e)),
    );
  }
}

async function tryDecrypt(
  material: string,
  version: 'v1' | 'v2',
  stored: string,
): Promise<string | null> {
  if (!material) return null;
  try {
    const prefix = version === 'v2' ? PREFIX_V2 : PREFIX_V1;
    const packed = fromB64(stored.slice(prefix.length));
    if (packed.length < IV_BYTES + 16) return null;
    const iv = packed.slice(0, IV_BYTES) as Uint8Array<ArrayBuffer>;
    const ct = packed.slice(IV_BYTES);
    const key = await keyOf(material, version);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

/**
 * 解密用于**展示**。解不开（密钥换了 / 早期哈希行 / 明文行）时返回 null，
 * 调用方展示空字符串 —— 不要把哈希或密文吐给用户。
 */
export async function revealDavPassword(keyInput: DavPasswordKey, stored: string): Promise<string | null> {
  if (!stored) return null;
  if (stored.startsWith(PREFIX_V2)) {
    const { primary } = keysOf(keyInput);
    return tryDecrypt(primary, 'v2', stored);
  }
  if (stored.startsWith(PREFIX_V1)) {
    const { primary, legacy } = keysOf(keyInput);
    // 旧行是 secret_key 派生的：先用 legacy（当前站点 secret_key）试，
    // 再试 primary（配置了 master 而旧行可能恰好用同一把的情况）。
    return (await tryDecrypt(legacy, 'v1', stored)) ?? (await tryDecrypt(primary, 'v1', stored));
  }
  // 上游导入的明文：本来就该展示；64 位 hex 是历史哈希，不展示
  return /^[0-9a-f]{64}$/i.test(stored) ? null : stored;
}

/** 恒时比较式的密码校验，兼容上述存储形态。 */
export async function verifyDavPassword(
  keyInput: DavPasswordKey,
  stored: string,
  provided: string,
): Promise<boolean> {
  if (!stored) return false;
  if (stored.startsWith(PREFIX_V1) || stored.startsWith(PREFIX_V2)) {
    const plain = await revealDavPassword(keyInput, stored);
    return plain !== null && timingSafeEqual(plain, provided);
  }
  if (/^[0-9a-f]{64}$/i.test(stored)) {
    return timingSafeEqual(stored.toLowerCase(), await sha256Hex(provided));
  }
  return timingSafeEqual(stored, provided);
}
