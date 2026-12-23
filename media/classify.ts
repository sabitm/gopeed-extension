import type { MediaItem } from "./protocol"

export type ClassifiedMedia = Omit<MediaItem, "id" | "frameId">

export interface MediaResponseDetails {
  url: string
  contentType?: string
  contentDisposition?: string
  contentLength?: string
  contentRange?: string
  statusCode: number
  method: string
  resourceType?: string
}

const HLS_MIMES = new Set([
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "application/mpegurl",
  "application/octet-stream-m3u8",
  "audio/mpegurl",
  "audio/x-mpegurl",
  "video/mpegurl",
  "video/x-mpegurl"
])

const DASH_MIMES = new Set([
  "application/dash+xml",
  "application/vnd.mpeg.dash.mpd",
  "video/vnd.mpeg.dash.mpd"
])

const SEGMENT_MIMES = new Set([
  "video/mp2t",
  "video/mpegts",
  "application/x-mpegts",
  "application/mp2t",
  "video/iso.segment",
  "audio/iso.segment"
])

const GENERIC_MIMES = new Set([
  "",
  "application/octet-stream",
  "application/octetstream",
  "binary/octet-stream",
  "application/binary",
  "application/x-binary",
  "application/unknown",
  "application/x-unknown",
  "application/force-download",
  "application/x-download",
  "application/download",
  "text/plain",
  "application/x-www-form-urlencoded"
])

const VIDEO_EXTENSIONS = new Set([
  "3g2",
  "3gp",
  "asf",
  "avi",
  "f4v",
  "flv",
  "m2ts",
  "m2v",
  "m4v",
  "mkv",
  "mov",
  "mp4",
  "mpeg",
  "mpg",
  "mts",
  "ogm",
  "ogv",
  "qt",
  "vob",
  "webm",
  "wmv"
])

const AUDIO_EXTENSIONS = new Set([
  "aac",
  "ac3",
  "aif",
  "aiff",
  "amr",
  "caf",
  "flac",
  "m4a",
  "m4b",
  "mka",
  "mp3",
  "oga",
  "ogg",
  "opus",
  "wav",
  "wave",
  "weba",
  "wma"
])

// .ts, .m4s and the CMAF/fMP4 families are segment containers. .m4a and .m4v
// are finished files, so they stay out of this set.
const SEGMENT_EXTENSIONS = new Set([
  "cmfa",
  "cmfv",
  "cmft",
  "dash",
  "fmp4",
  "init",
  "m4f",
  "m4s",
  "mp4f",
  "ts"
])

const NON_MEDIA_RESOURCE_TYPES = new Set([
  "csp_report",
  "font",
  "image",
  "manifest",
  "ping",
  "script",
  "stylesheet",
  "webbundle",
  "websocket"
])

const MIN_VIDEO_BYTES = 64 * 1024
const MIN_AUDIO_BYTES = 32 * 1024
const MAX_NAME_LENGTH = 120

// YouTube's videoplayback chunks are short-lived, ranged and not useful to
// Gopeed as standalone files.
function isGoogleVideoHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === "googlevideo.com" || host.endsWith(".googlevideo.com")
}

export function normalizeMediaUrl(raw: string): string | undefined {
  if (typeof raw !== "string") return undefined
  const text = raw.trim()
  if (!text || /[\u0000-\u001f\u007f]/.test(text)) return undefined

  let url: URL
  try {
    url = new URL(text)
  } catch {
    return undefined
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  if (!url.hostname || url.username || url.password) return undefined

  url.hash = ""
  return url.href
}

function mimeOf(contentType: string | undefined): string {
  if (!contentType) return ""
  return (contentType.split(";")[0] ?? "").trim().toLowerCase()
}

function decodeSafely(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function fileNameFromPath(pathname: string): string | undefined {
  const raw = pathname.split("/").pop()
  return raw ? decodeSafely(raw) : undefined
}

function extensionOf(name: string | undefined): string {
  if (!name) return ""
  const base = name.split(/[\\/]/).pop() ?? ""
  const withoutParameters = base.split(";")[0] ?? base
  const dot = withoutParameters.lastIndexOf(".")
  if (dot <= 0 || dot === withoutParameters.length - 1) return ""
  const extension = withoutParameters.slice(dot + 1).toLowerCase()
  return /^[a-z0-9]{1,10}$/.test(extension) ? extension : ""
}

function unquote(value: string): string {
  const text = value.trim()
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/\\(.)/g, "$1")
  }
  return text.replace(/\\(.)/g, "$1")
}

function fileNameFromContentDisposition(
  header: string | undefined
): string | undefined {
  if (!header) return undefined

  const extended = /(?:^|;)\s*filename\*\s*=\s*("(?:[^"\\]|\\.)*"|[^;]+)/i.exec(
    header
  )
  if (extended?.[1]) {
    let value = unquote(extended[1])
    const encodedPart = /^[^']*'[^']*'(.*)$/.exec(value)
    if (encodedPart) value = encodedPart[1] ?? ""
    try {
      value = decodeURIComponent(value)
    } catch {
      // Keep the encoded text when the server sent a malformed escape.
    }
    if (value.trim()) return value
  }

  const plain = /(?:^|;)\s*filename\s*=\s*("(?:[^"\\]|\\.)*"|[^;]+)/i.exec(
    header
  )
  if (plain?.[1]) {
    const value = unquote(plain[1]).trim()
    if (value) return value
  }
  return undefined
}

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

function safeFileName(value: string | undefined): string | undefined {
  if (!value) return undefined

  let name = value.split(/[\\/]/).pop() ?? ""
  name = name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
  name = name.replace(/[<>:"|?*]/g, "_")
  name = name.replace(/\s+/g, " ").trim()
  name = name.replace(/^[.\s]+|[.\s]+$/g, "")
  if (!name || name === "." || name === "..") return undefined
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`

  if (name.length > MAX_NAME_LENGTH) {
    const dot = name.lastIndexOf(".")
    const extension = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : ""
    const room = Math.max(1, MAX_NAME_LENGTH - extension.length - 3)
    name = `${name.slice(0, room)}...${extension}`
  }
  return name
}

function byteCount(value: string | undefined): number | undefined {
  if (!value) return undefined
  const text = value.trim()
  if (!/^\d+$/.test(text)) return undefined
  const number = Number(text)
  return Number.isSafeInteger(number) ? number : undefined
}

function rangeTotal(value: string | undefined): number | undefined {
  if (!value) return undefined
  const match = /\/(\d+)\s*$/.exec(value)
  return match?.[1] ? byteCount(match[1]) : undefined
}

function responseSize(details: MediaResponseDetails): number | undefined {
  const total = rangeTotal(details.contentRange)
  // A 206 Content-Length is only the returned slice, never the full file.
  if (details.statusCode === 206) return total
  return total ?? byteCount(details.contentLength)
}

function isClearlyNotMedia(mime: string): boolean {
  if (!mime) return false
  return (
    mime === "text/html" ||
    mime === "application/xhtml+xml" ||
    mime.startsWith("image/") ||
    mime.startsWith("font/") ||
    mime.startsWith("application/font") ||
    mime.startsWith("application/x-font") ||
    mime === "application/vnd.ms-fontobject" ||
    mime === "text/css" ||
    mime.includes("javascript") ||
    mime === "application/ecmascript" ||
    mime === "application/json" ||
    mime.endsWith("+json") ||
    mime === "application/pdf" ||
    mime === "application/zip" ||
    mime === "application/gzip" ||
    mime === "application/x-gzip" ||
    mime === "application/x-7z-compressed" ||
    mime === "application/x-rar-compressed" ||
    mime === "application/x-tar" ||
    mime === "application/zstd" ||
    mime === "application/wasm" ||
    mime === "application/rtf"
  )
}

function isGenericMime(mime: string): boolean {
  return GENERIC_MIMES.has(mime)
}

function kindFromMime(
  mime: string,
  extension: string
): "video" | "audio" | undefined {
  if (mime.startsWith("video/")) return "video"
  if (mime.startsWith("audio/")) return "audio"
  if (mime === "application/ogg" || mime === "application/x-ogg") {
    return extension === "ogv" || extension === "ogm" ? "video" : "audio"
  }
  if (mime === "application/x-matroska" || mime === "application/matroska") {
    return extension === "mka" ? "audio" : "video"
  }
  return undefined
}

function kindFromExtension(extension: string): "video" | "audio" | undefined {
  if (VIDEO_EXTENSIONS.has(extension)) return "video"
  if (AUDIO_EXTENSIONS.has(extension)) return "audio"
  return undefined
}

const CHUNK_NAME =
  /(?:^|[-_.])(?:seg(?:ment)?|chunk|frag(?:ment)?)[-_.]?\d+(?=$|[-_.])/i
const CHUNK_DIRECTORY =
  /(?:^|\/)(?:seg(?:ment)?s?|chunks?|frag(?:ment)?s?)\/\d+(?:\.[a-z0-9]{1,10})?$/i
const INIT_FILE = /^init(?:[-_.][a-z0-9]+)?\.(?:mp4|m4v|m4a|webm)$/i
const CHUNK_QUERY_KEY = /^(?:seg(?:ment)?|chunk|frag(?:ment)?)$/i

function stemOf(name: string | undefined): string {
  if (!name) return ""
  const base = name.split(/[\\/]/).pop() ?? ""
  const dot = base.lastIndexOf(".")
  return dot > 0 ? base.slice(0, dot) : base
}

function isInitFile(name: string | undefined): boolean {
  if (!name) return false
  const base = name.split(/[\\/]/).pop() ?? ""
  return INIT_FILE.test(base)
}

function hasChunkQuery(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (CHUNK_QUERY_KEY.test(key)) return true
  }
  return false
}

function looksLikeSegment(
  mime: string,
  url: URL,
  pathExtension: string,
  dispositionExtension: string,
  pathName: string | undefined,
  dispositionName: string | undefined
): boolean {
  if (SEGMENT_MIMES.has(mime)) return true
  if (
    SEGMENT_EXTENSIONS.has(pathExtension) ||
    SEGMENT_EXTENSIONS.has(dispositionExtension)
  ) {
    return true
  }
  if (
    CHUNK_NAME.test(stemOf(pathName)) ||
    CHUNK_NAME.test(stemOf(dispositionName))
  ) {
    return true
  }
  if (isInitFile(pathName) || isInitFile(dispositionName)) return true
  if (CHUNK_DIRECTORY.test(decodeSafely(url.pathname))) return true

  const hasNamedMediaExtension =
    VIDEO_EXTENSIONS.has(pathExtension) ||
    AUDIO_EXTENSIONS.has(pathExtension) ||
    VIDEO_EXTENSIONS.has(dispositionExtension) ||
    AUDIO_EXTENSIONS.has(dispositionExtension)
  return !hasNamedMediaExtension && hasChunkQuery(url)
}

function fallbackName(kind: "video" | "audio" | "hls" | "dash"): string {
  if (kind === "hls") return "HLS stream"
  if (kind === "dash") return "DASH stream"
  return kind
}

export function classifyMedia(
  details: MediaResponseDetails
): ClassifiedMedia | undefined {
  if (!details || typeof details.url !== "string") return undefined
  if (
    typeof details.method !== "string" ||
    details.method.trim().toUpperCase() !== "GET"
  ) {
    return undefined
  }
  if (
    !Number.isInteger(details.statusCode) ||
    details.statusCode < 200 ||
    details.statusCode >= 300 ||
    details.statusCode === 204 ||
    details.statusCode === 205
  ) {
    return undefined
  }

  const resourceType = details.resourceType?.toLowerCase()
  if (resourceType && NON_MEDIA_RESOURCE_TYPES.has(resourceType)) {
    return undefined
  }

  const normalized = normalizeMediaUrl(details.url)
  if (!normalized) return undefined
  const url = new URL(normalized)
  if (isGoogleVideoHost(url.hostname)) return undefined

  const mime = mimeOf(details.contentType)
  if (isClearlyNotMedia(mime)) return undefined

  const pathName = fileNameFromPath(url.pathname)
  const dispositionName = fileNameFromContentDisposition(
    details.contentDisposition
  )
  const pathExtension = extensionOf(pathName)
  const dispositionExtension = extensionOf(dispositionName)
  const extensionHint = pathExtension || dispositionExtension

  const hlsByPath = pathExtension === "m3u8"
  const dashByPath = pathExtension === "mpd"
  const hlsByMime = HLS_MIMES.has(mime)
  const dashByMime = DASH_MIMES.has(mime)
  const hlsByName = dispositionExtension === "m3u8"
  const dashByName = dispositionExtension === "mpd"

  let manifestKind: "hls" | "dash" | undefined
  if (hlsByPath) manifestKind = "hls"
  else if (dashByPath) manifestKind = "dash"
  else if (hlsByMime) manifestKind = "hls"
  else if (dashByMime) manifestKind = "dash"
  else if (hlsByName) manifestKind = "hls"
  else if (dashByName) manifestKind = "dash"

  if (manifestKind) {
    const name =
      safeFileName(dispositionName) ??
      safeFileName(pathName) ??
      fallbackName(manifestKind)
    // A remote capability check may enable this item in the returned catalog.
    const downloadable =
      manifestKind === "hls" && url.pathname.toLowerCase().endsWith(".m3u8")
    return { url: normalized, name, kind: manifestKind, downloadable }
  }

  if (
    looksLikeSegment(
      mime,
      url,
      pathExtension,
      dispositionExtension,
      pathName,
      dispositionName
    )
  ) {
    return undefined
  }

  let kind = kindFromMime(mime, extensionHint)
  if (!kind && isGenericMime(mime)) {
    kind =
      kindFromExtension(pathExtension) ??
      kindFromExtension(dispositionExtension)
  }
  if (!kind) return undefined

  const size = responseSize(details)
  const minimum = kind === "audio" ? MIN_AUDIO_BYTES : MIN_VIDEO_BYTES
  if (size !== undefined && size < minimum) return undefined

  const name =
    safeFileName(dispositionName) ??
    safeFileName(pathName) ??
    fallbackName(kind)
  return {
    url: normalized,
    name,
    kind,
    ...(size !== undefined && size > 0 ? { size } : {}),
    downloadable: true
  }
}
