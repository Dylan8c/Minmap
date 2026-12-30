/**
 * 草稿 / 快照存储的资产去重：
 * 文档里的图片（image.src）与附件（attachment.data）都是 dataURL，
 * 保存草稿或快照时把它们替换成 `asset:<sha256>` 引用，实际内容只上传一次并落到数据目录 assets/ 下，
 * 避免整份 base64 反复经过 IPC 与写入 JSON 造成内存峰值和重复存储。
 */
const ASSET_REF_PREFIX = 'asset:'
/** 哈希缓存按字符总量限额（约 16 MB），避免长时间编辑时把已移除图片的 dataURL 一直留在内存里 */
const HASH_CACHE_CHAR_LIMIT = 16 * 1024 * 1024
const PENDING_PREFIX = '\u0000minmap-asset-pending:'

const hashCache = new Map<string, string>()
let hashCacheChars = 0
const knownHashes = new Set<string>()
let knownLoaded = false
let knownPromise: Promise<void> | null = null

export interface PreparedStorage<T> {
  value: T
  /** 仅包含后端尚未保存过的新资产：hash → dataURL */
  assets?: Record<string, string>
  uploadedHashes: string[]
}

/** 启动后首次使用时加载后端已有的资产 hash，避免重启后重复上传旧图片 */
async function ensureKnownAssets(): Promise<void> {
  if (knownLoaded) return
  if (!knownPromise) {
    knownPromise = (async () => {
      try {
        const list = await window.api.assetsList()
        for (const hash of list) knownHashes.add(hash)
      } catch {
        /* 读取失败时退化为重新上传，后端按 hash 去重不会重复写入 */
      }
      knownLoaded = true
    })()
  }
  await knownPromise
}

function toHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0')
  return out
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n))

/** 纯 JS 的 SHA-256，用于 crypto.subtle 不可用的环境 */
export function sha256Hex(bytes: Uint8Array): string {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const len = bytes.length
  const paddedLen = (((len + 9 + 63) >> 6) << 6)
  const padded = new Uint8Array(paddedLen)
  padded.set(bytes)
  padded[len] = 0x80
  const dv = new DataView(padded.buffer)
  const bitLen = len * 8
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false)
  const w = new Uint32Array(64)
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h[0]
    let b = h[1]
    let c = h[2]
    let d = h[3]
    let e = h[4]
    let f = h[5]
    let g = h[6]
    let hh = h[7]
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      hh = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h[0] = (h[0] + a) >>> 0
    h[1] = (h[1] + b) >>> 0
    h[2] = (h[2] + c) >>> 0
    h[3] = (h[3] + d) >>> 0
    h[4] = (h[4] + e) >>> 0
    h[5] = (h[5] + f) >>> 0
    h[6] = (h[6] + g) >>> 0
    h[7] = (h[7] + hh) >>> 0
  }
  let hex = ''
  for (let i = 0; i < 8; i++) hex += h[i].toString(16).padStart(8, '0')
  return hex
}

function rememberHash(dataUrl: string, hash: string): void {
  const prev = hashCache.get(dataUrl)
  if (prev !== undefined) {
    hashCache.delete(dataUrl)
    hashCacheChars -= dataUrl.length
  }
  hashCache.set(dataUrl, hash)
  hashCacheChars += dataUrl.length
  while (hashCacheChars > HASH_CACHE_CHAR_LIMIT && hashCache.size > 1) {
    const oldest = hashCache.keys().next().value
    if (typeof oldest !== 'string') break
    hashCache.delete(oldest)
    hashCacheChars -= oldest.length
  }
}

async function hashDataUrl(dataUrl: string): Promise<string> {
  const cached = hashCache.get(dataUrl)
  if (cached) return cached
  const bytes = new TextEncoder().encode(dataUrl)
  let hex: string
  const subtle = typeof crypto !== 'undefined' ? crypto.subtle : undefined
  if (subtle) {
    try {
      const digest = await subtle.digest('SHA-256', bytes)
      hex = toHex(new Uint8Array(digest))
    } catch {
      hex = sha256Hex(bytes)
    }
  } else {
    hex = sha256Hex(bytes)
  }
  rememberHash(dataUrl, hex)
  return hex
}

function cloneForStorage(value: unknown, noteDataUrl: (dataUrl: string) => string): unknown {
  if (Array.isArray(value)) {
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i++) out[i] = cloneForStorage(value[i], noteDataUrl)
    return out
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) continue
      if ((key === 'src' || key === 'data') && typeof item === 'string' && item.startsWith('data:')) {
        out[key] = noteDataUrl(item)
      } else {
        out[key] = cloneForStorage(item, noteDataUrl)
      }
    }
    return out
  }
  return value
}

function replacePendingTokens(value: unknown, tokens: Map<string, string>): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const item = value[i]
      if (typeof item === 'string') {
        value[i] = tokens.get(item) ?? item
      } else {
        replacePendingTokens(item, tokens)
      }
    }
    return
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    for (const key of Object.keys(obj)) {
      const item = obj[key]
      if (typeof item === 'string') {
        const replacement = tokens.get(item)
        if (replacement !== undefined) obj[key] = replacement
      } else {
        replacePendingTokens(item, tokens)
      }
    }
  }
}

/** 将载荷中的 dataURL 替换为 asset:<hash> 引用，并收集后端还没有的资产内容 */
export async function prepareForStorage<T>(input: T): Promise<PreparedStorage<T>> {
  const refEntries: Array<{ hash: string; dataUrl: string }> = []
  const pendingTokens: string[] = []
  const pendingUrls: string[] = []
  const pendingMap = new Map<string, string>()
  let tokenSeq = 0

  const noteDataUrl = (dataUrl: string): string => {
    const cached = hashCache.get(dataUrl)
    if (cached) {
      refEntries.push({ hash: cached, dataUrl })
      return ASSET_REF_PREFIX + cached
    }
    let token = pendingMap.get(dataUrl)
    if (!token) {
      token = `${PENDING_PREFIX}${tokenSeq++}\u0000`
      pendingMap.set(dataUrl, token)
      pendingTokens.push(token)
      pendingUrls.push(dataUrl)
    }
    return token
  }

  // 先同步完成轻量克隆（避免异步等待期间文档继续变化），再异步计算新图片的 hash
  const value = cloneForStorage(input, noteDataUrl) as T
  await ensureKnownAssets()

  if (pendingUrls.length > 0) {
    const hashes = await Promise.all(pendingUrls.map((item) => hashDataUrl(item)))
    const tokens = new Map<string, string>()
    pendingTokens.forEach((token, i) => {
      const hash = hashes[i]
      tokens.set(token, ASSET_REF_PREFIX + hash)
      refEntries.push({ hash, dataUrl: pendingUrls[i] })
    })
    replacePendingTokens(value, tokens)
  }

  const assets: Record<string, string> = {}
  const uploadedHashes = new Set<string>()
  for (const { hash, dataUrl } of refEntries) {
    if (!knownHashes.has(hash) && !assets[hash]) {
      assets[hash] = dataUrl
      uploadedHashes.add(hash)
    }
  }
  const result: PreparedStorage<T> = {
    value,
    uploadedHashes: [...uploadedHashes],
  }
  if (Object.keys(assets).length > 0) result.assets = assets
  return result
}

/** 后端成功保存后记录已上传的 hash，后续保存不再重复携带 dataURL */
export function confirmStoredAssets(prepared: PreparedStorage<unknown>): void {
  for (const hash of prepared.uploadedHashes) knownHashes.add(hash)
}
