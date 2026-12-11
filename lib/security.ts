// Shared security helpers (2026-12-11 penetration test fixes).
import { getRequestHeader, getRequestIP, type H3Event } from 'h3'

/** SystemConfig keys that never leave the server, whatever their type. */
export const SECRET_SYSTEM_KEYS = new Set(['metingToken', 'jwtKey'])

/** Public SystemConfig rows as a key → value object, without the secrets. */
export function publicSystemConfig(rows: Array<{ key: string; value: string | null }>): Record<string, string | null> {
  return Object.fromEntries(rows.filter((row) => !SECRET_SYSTEM_KEYS.has(row.key)).map((row) => [row.key, row.value]))
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** A comment as anyone may read it: without the commenter's email address. */
export function publicComment<T extends Record<string, unknown>>(comment: T): Omit<T, 'email'> {
  const { email: _email, ...rest } = comment
  return rest
}

/**
 * The path as routing sees it: decoded, slashes collapsed, no trailing
 * slash, lower case. The auth middleware compared the raw pathname, so
 * `/api/files/upload/` skipped the login check while Nitro still routed it
 * to the handler.
 */
export function normalizeApiPath(pathname: string): string {
  let path = pathname
  try {
    path = decodeURIComponent(pathname)
  } catch {
    // A malformed escape is matched as written.
  }
  path = path.replace(/\/{2,}/g, '/').replace(/\/+$/, '')
  return (path || '/').toLowerCase()
}

export function clientIp(event: H3Event): string {
  const header = (name: string) => getRequestHeader(event, name)?.split(',')[0]?.trim()
  return header('cf-connecting-ip') || header('x-real-ip') || header('x-forwarded-for') || getRequestIP(event) || 'unknown'
}

/**
 * A fixed-window counter in KV: true while `key` has been used fewer than
 * `limit` times in the current window. KV is eventually consistent, so the
 * limit is approximate; it stops floods, not a careful few.
 */
export async function withinRateLimit(kv: KVNamespace, key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const window = Math.floor(Date.now() / 1000 / windowSeconds)
  const slot = `rl:${key}:${window}`
  const used = parseInt((await kv.get(slot)) ?? '0', 10) || 0
  if (used >= limit) return false
  await kv.put(slot, String(used + 1), { expirationTtl: Math.max(60, windowSeconds * 2) })
  return true
}

/**
 * A member's own page style, kept to styling: nothing that loads another
 * resource (`@import`, external `url(...)`) or leaves the style sheet.
 */
export function sanitizeUserCss(css: unknown): string {
  let text = typeof css === 'string' ? css.slice(0, 20_000) : ''
  // CSS escapes would spell `url(`/`@import` past the checks below (`\75 rl(`).
  text = text.replace(/\\/g, '').replace(/<\/?\s*style/gi, '').replace(/</g, '')
  text = text.replace(/(-webkit-)?image-set\s*\(/gi, 'none(')
  text = text.replace(/@import[^;]*;?/gi, '')
  text = text.replace(/url\(\s*(['"]?)\s*(?!data:image\/|\/(?!\/))[^)]*\)/gi, 'none')
  text = text.replace(/expression\s*\(/gi, '').replace(/javascript:/gi, '').replace(/-moz-binding/gi, '').replace(/behavior\s*:/gi, '')
  return text
}

/** Web Push services a browser's subscription may name. */
const PUSH_HOST_PATTERNS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
]

export function isAllowedPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false
  return PUSH_HOST_PATTERNS.some((pattern) => pattern.test(url.hostname.toLowerCase()))
}

/** Media an upload may be, by the file's own bytes; the browser's word is not taken. */
export const UPLOAD_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
}

function startsWith(bytes: Uint8Array, offset: number, ascii: string): boolean {
  if (bytes.length < offset + ascii.length) return false
  for (let i = 0; i < ascii.length; i++) if (bytes[offset + i] !== ascii.charCodeAt(i)) return false
  return true
}

/** The extension an upload's bytes show it to be; null for anything else (SVG, HTML, scripts). */
export function sniffUpload(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  if (startsWith(bytes, 0, '\x89PNG\r\n\x1a\n')) return 'png'
  if (startsWith(bytes, 0, 'GIF87a') || startsWith(bytes, 0, 'GIF89a')) return 'gif'
  if (startsWith(bytes, 0, 'RIFF') && startsWith(bytes, 8, 'WEBP')) return 'webp'
  if (startsWith(bytes, 0, 'BM')) return 'bmp'
  if (startsWith(bytes, 4, 'ftyp')) {
    const brand = String.fromCharCode(...bytes.slice(8, 12)).toLowerCase()
    if (brand === 'avif' || brand === 'avis') return 'avif'
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) return 'heic'
    if (brand === 'mif1' || brand === 'msf1') return 'heif'
    if (brand === 'qt  ') return 'mov'
    return 'mp4'
  }
  return null
}

/** Whether a link a member asked to preview is an ordinary public web address. */
export function isFetchableUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  if (url.username || url.password) return false
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false
  // Literal addresses are refused outright; names are left to the runtime's own guard.
  if (/^[\d.]+$/.test(host) || host.includes(':') || /^0x/i.test(host)) return false
  return true
}

/**
 * Secrets the admin settings page writes but never reads back: a stolen
 * admin session used to read the mail password and cloud keys in plain
 * text (2026-12-11). The page shows SECRET_MASK for a value that is set;
 * saving SECRET_MASK keeps the stored value.
 */
export const SECRET_MASK = '********'
export const ADMIN_SECRET_FIELDS = ['s3SecretKey', 'aliyunAccessKeySecret', 'mailPass', 'recaptchaSecretKey', 'metingToken', 'twitterApiSecret', 'jwtKey']

export function maskAdminSecrets<T extends Record<string, unknown>>(data: T): T {
  const out: Record<string, unknown> = { ...data }
  for (const key of ADMIN_SECRET_FIELDS) {
    if (key in out) out[key] = out[key] ? SECRET_MASK : ''
  }
  return out as T
}

/** A secret field as saved: undefined (keep the stored value) when the page sent the mask back. */
export function unmaskedSecret<T>(value: T): T | undefined {
  return value === SECRET_MASK ? undefined : value
}
