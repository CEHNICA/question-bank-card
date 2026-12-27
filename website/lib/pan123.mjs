// 123 云盘直链空间 URL 构造与 URL 鉴权（auth_key）签名工具。
//
// 官方鉴权方式 A 规则：
//   sstring = `${fullPath}-${timestamp}-${rand}-${uid}-${secretKey}`
//   md5hash = md5Hex(sstring) // 32 位小写十六进制
//   url     = `${origin}${fullPath}?auth_key=${timestamp}-${rand}-${uid}-${md5hash}`
//
// 使用零依赖 RFC 1321 MD5 实现，保证在 Cloudflare Workers 与 Node.js node:test 下行为一致。

const MD5_SHIFT = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

function rotl(x, c) {
  return ((x << c) | (x >>> (32 - c))) >>> 0;
}

function toLittleEndianHex(n) {
  let out = "";
  for (let i = 0; i < 4; i += 1) {
    out += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * 计算 UTF-8 字符串的 32 位小写 MD5 十六进制摘要。
 * @param {string} input
 * @returns {string}
 */
export function md5Hex(input) {
  const src = new TextEncoder().encode(String(input ?? ""));
  const origBitLen = src.length * 8;
  const paddedLen = (((src.length + 8) >>> 6) + 1) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(src);
  buf[src.length] = 0x80;

  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, origBitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(origBitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < paddedLen; offset += 64) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i += 1) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const m = view.getUint32(offset + g * 4, true);
      const nextD = d;
      d = c;
      c = b;
      const sum = (a + (f >>> 0) + MD5_K[i] + m) >>> 0;
      b = (b + rotl(sum, MD5_SHIFT[i])) >>> 0;
      a = nextD;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  return toLittleEndianHex(a0) + toLittleEndianHex(b0) + toLittleEndianHex(c0) + toLittleEndianHex(d0);
}

function normalizeOrigin(rawDomain) {
  const clean = String(rawDomain || "https://vip.123pan.cn").trim().replace(/\/+$/, "");
  if (!clean) return "https://vip.123pan.cn";
  if (/^https?:\/\//i.test(clean)) return clean;
  return `https://${clean}`;
}

function encodePathSegments(relPath) {
  return String(relPath || "")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

/**
 * 读取并校验 Worker 环境变量中的 123 云盘直链空间配置。
 * 只有 PAN123_ENABLED=1 且配置了 PAN123_UID 时才视为启用。
 */
export function getPan123Config(env) {
  const enabled = String(env?.PAN123_ENABLED || "").trim() === "1";
  const uid = String(env?.PAN123_UID || "").trim().replace(/^\/+|\/+$/g, "");
  if (!enabled || !uid) return null;
  const origin = normalizeOrigin(env?.PAN123_DIRECT_DOMAIN);
  const dir = String(env?.PAN123_DIR || "tiyouju-releases")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  const layout = String(env?.PAN123_LAYOUT || "flat").trim().toLowerCase() === "versioned" ? "versioned" : "flat";
  const authKey = String(env?.PAN123_AUTH_KEY || "").trim();
  const ttlRaw = Number(env?.PAN123_AUTH_TTL_SECONDS || 600);
  const ttlSeconds = Number.isFinite(ttlRaw) && ttlRaw >= 60 && ttlRaw <= 86400 ? Math.floor(ttlRaw) : 600;
  const defaultAll = String(env?.PAN123_DEFAULT_ALL || "").trim() === "1";
  const skipProbe = String(env?.PAN123_SKIP_PROBE || "").trim() === "1";
  return { origin, uid, dir, layout, authKey, ttlSeconds, defaultAll, skipProbe };
}

/**
 * 判断 123 云盘直链文件名是否带固定版本号（如 TiYouJu-Setup-3.10.2.exe）。
 * 带版本号的安装包内容不可变，适合长 TTL 边缘缓存与 R2 跨节点共享探活标记。
 */
export function isVersionedPan123Asset(fileName) {
  const clean = String(fileName || "").trim();
  return /^(?:TiYouJu-Setup-\d+(?:\.\d+)*\.exe|QuestionBankCard-\d+(?:\.\d+)*-portable\.zip)$/i.test(clean);
}

/**
 * 判断本次下载请求是否应当优先走 123 云盘直链。
 * - ?source=r2：强制走 Cloudflare R2
 * - ?source=cn：显式请求国内高速直链（供手动切换，以及支持白名单校验的新版应用内更新使用）
 * - 老版本应用内自动更新（User-Agent: tiyouju-update 且未传 ?source=cn）：老客户端严格校验最终
 *   落地域名必须留在 tiyouju.com，必须保持直吐 R2 避免 302 导致旧客户端更新失败。
 * - 默认（auto）：中国大陆 IP（cf.country === "CN"）或 PAN123_DEFAULT_ALL=1 时优先走 123
 */
export function shouldPreferPan123(config, { source = "", country = "", userAgent = "" } = {}) {
  if (!config) return false;
  const mode = String(source || "").trim().toLowerCase();
  if (mode === "r2" || mode === "cf" || mode === "global") return false;
  if (mode === "cn" || mode === "123" || mode === "123pan") return true;
  if (/^tiyouju-update\b/i.test(String(userAgent || "").trim())) return false;
  if (config.defaultAll) return true;
  return String(country || "").trim().toUpperCase() === "CN";
}

/**
 * 构造 123 云盘直链 URL；配置了 authKey 时自动附带官方方式 A 临时鉴权签名。
 * @param {object} opts
 * @param {string} opts.origin       如 "https://vip.123pan.cn"
 * @param {string} opts.uid          123 云盘账号 UID
 * @param {string} [opts.dir]        直链空间目录名，如 "tiyouju-releases"
 * @param {string} opts.fileName     文件名，如 "TiYouJu-Setup-3.3.2.exe"
 * @param {string} [opts.version]    版本号（仅 layout="versioned" 时拼 v<ver> 子目录）
 * @param {"flat"|"versioned"} [opts.layout]
 * @param {string} [opts.authKey]    URL 鉴权密钥（留空则不加 auth_key）
 * @param {number} [opts.expireAt]   Unix 秒级过期时间戳（默认 now + ttlSeconds）
 * @param {number} [opts.ttlSeconds] 默认 600 秒
 * @param {string} [opts.rand]       随机数字符串（默认生成 8 位数字/字母）
 * @returns {{ url: string, path: string, signed: boolean }}
 */
export function buildPan123DirectUrl({
  origin,
  uid,
  dir = "",
  fileName,
  version = "",
  layout = "flat",
  authKey = "",
  expireAt = 0,
  ttlSeconds = 600,
  rand = "",
}) {
  const cleanOrigin = normalizeOrigin(origin);
  const cleanUid = String(uid || "").trim().replace(/^\/+|\/+$/g, "");
  const cleanDir = String(dir || "").trim().replace(/^\/+|\/+$/g, "");
  const cleanFile = String(fileName || "").trim().replace(/^\/+|\/+$/g, "");
  const cleanVer = String(version || "").replace(/^v/i, "").trim();
  if (!cleanUid || !cleanFile) {
    throw new Error("uid and fileName are required for 123pan direct URL");
  }

  const segments = [cleanUid];
  if (cleanDir) segments.push(cleanDir);
  if (layout === "versioned" && cleanVer) segments.push(`v${cleanVer}`);
  segments.push(cleanFile);

  const rawPath = `/${segments.join("/")}`;
  const encodedPath = `/${encodePathSegments(segments.join("/"))}`;
  const secret = String(authKey || "").trim();

  if (!secret) {
    return { url: `${cleanOrigin}${encodedPath}`, path: rawPath, signed: false };
  }

  const ts =
    Number.isFinite(expireAt) && expireAt > 0
      ? Math.floor(expireAt)
      : Math.floor(Date.now() / 1000) + Math.max(60, Math.floor(ttlSeconds || 600));
  const cleanRand = String(rand || "").trim() || randomToken();
  // 123 云盘官方方式 A：对原始路径（不含 query）拼接 -timestamp-rand-uid-secretKey 求 32 位小写 MD5
  const sstring = `${rawPath}-${ts}-${cleanRand}-${cleanUid}-${secret}`;
  const hash = md5Hex(sstring);
  const authParam = `${ts}-${cleanRand}-${cleanUid}-${hash}`;
  return {
    url: `${cleanOrigin}${encodedPath}?auth_key=${authParam}`,
    path: rawPath,
    signed: true,
  };
}

function randomToken() {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}
