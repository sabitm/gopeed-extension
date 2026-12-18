import { useEffect, useRef, useState } from "react"

import {
  MEDIA_CHANGED,
  MEDIA_DOWNLOAD,
  MEDIA_LIST,
  type MediaDownloadResponse,
  type MediaItem,
  type MediaListResponse
} from "~media/protocol"

export type CatalogPhase = "idle" | "loading" | "ready" | "error"

export type MediaCatalog = {
  phase: CatalogPhase
  enabled: boolean
  items: MediaItem[]
}

const idleCatalog = (): MediaCatalog => ({
  phase: "idle",
  enabled: false,
  items: []
})

// Missing means the planned default (true). Background still reports
// excluded domains through MediaListResponse.enabled.
export function isMediaGrabberSettingOn(settings: object): boolean {
  return (settings as { mediaGrabber?: boolean }).mediaGrabber !== false
}

// Both sides are parsed here, so the stored URL can stay raw.
// Hash and default ports are ignored. Query and path stay exact.
export function normalizeMediaUrl(raw: string, base?: string): string {
  const url = new URL(raw, base)
  url.hash = ""
  if (
    (url.protocol === "http:" && url.port === "80") ||
    (url.protocol === "https:" && url.port === "443")
  ) {
    url.port = ""
  }
  return url.href
}

export function sameMediaUrl(
  left: string,
  right: string,
  base?: string
): boolean {
  if (left === right) return true
  try {
    return normalizeMediaUrl(left, base) === normalizeMediaUrl(right, base)
  } catch {
    return false
  }
}

function isHttpUrl(value: string): boolean {
  return /^https?:/i.test(value)
}

function isBlobUrl(value: string): boolean {
  return /^blob:/i.test(value) || /^mediasource:/i.test(value)
}

function attributeUrl(element: HTMLMediaElement): string {
  const raw =
    element.getAttribute("src") ||
    element.querySelector("source[src]")?.getAttribute("src") ||
    ""
  if (!raw) return ""
  try {
    return new URL(raw, document.baseURI).href
  } catch {
    return raw
  }
}

// http(s) currentSrc must match one sniffed item. A blob player has no
// fetchable element URL, so the frame network list is the menu.
export function itemsForElement(
  element: HTMLMediaElement,
  items: MediaItem[]
): MediaItem[] {
  const current = element.currentSrc || ""
  if (isBlobUrl(current)) return items
  const http = isHttpUrl(current)
    ? current
    : isHttpUrl(attributeUrl(element))
    ? attributeUrl(element)
    : ""
  if (!http) return []
  const base = document.baseURI
  return items.filter(
    (item) =>
      sameMediaUrl(item.url, http, base) ||
      (item.sourceUrl && sameMediaUrl(item.sourceUrl, http, base))
  )
}

export function hasPathExtension(url: string, extension: string): boolean {
  try {
    return new URL(url).pathname.toLowerCase().endsWith(`.${extension}`)
  } catch {
    return new RegExp(`\\.${extension}(?:$|[?#])`, "i").test(url)
  }
}

export function formatMediaSize(size?: number): string {
  if (!size || !Number.isFinite(size) || size <= 0) return ""
  const units = ["B", "KB", "MB", "GB"]
  let value = size
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  const digits = value >= 10 || index === 0 ? 0 : 1
  return `${value.toFixed(digits)} ${units[index]}`
}

export function mediaKindLabel(
  kind: MediaItem["kind"],
  t: (key: string) => string
): string {
  if (kind === "audio") return t("media_audio")
  if (kind === "hls") return "HLS"
  if (kind === "dash") return "DASH"
  return t("media_video")
}

export function blockedReason(
  item: MediaItem,
  t: (key: string) => string
): string | null {
  if (item.downloadable) return null
  if (item.kind === "dash") return t("media_dash_unsupported")
  if (item.kind === "hls") {
    return hasPathExtension(item.url, "m3u8")
      ? t("media_hls_requires_gopeed")
      : t("media_hls_url_unsupported")
  }
  return t("media_unavailable")
}

// cancelled is a user dismiss, not a failure. Callers show no error.
export function downloadStatusMessage(
  status: MediaDownloadResponse["status"],
  item: MediaItem,
  t: (key: string) => string
): string | null {
  if (status === "ok") return t("media_downloaded")
  if (status === "cancelled") return null
  if (status === "unavailable") return t("media_unavailable")
  if (item.kind === "dash") return t("media_dash_unsupported")
  if (item.kind === "hls" && !hasPathExtension(item.url, "m3u8")) {
    return t("media_hls_url_unsupported")
  }
  return t("media_download_failed")
}

export async function copyText(
  text: string,
  parent: HTMLElement = document.body
): Promise<boolean> {
  if (!text) return false
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return copyWithSelection(text, parent)
  }
}

function copyWithSelection(text: string, parent: HTMLElement): boolean {
  if (!parent) return false
  const area = document.createElement("textarea")
  area.value = text
  area.setAttribute("readonly", "")
  area.style.position = "fixed"
  area.style.top = "0"
  area.style.left = "0"
  area.style.opacity = "0"
  parent.append(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand("copy")
  } catch {
    ok = false
  }
  area.remove()
  return ok
}

function sendExtensionMessage(
  message: object,
  done: (response: unknown) => void
): void {
  try {
    const result = chrome.runtime.sendMessage(message, (response: unknown) => {
      if (chrome.runtime.lastError) {
        done(null)
        return
      }
      done(response)
    }) as unknown
    if (isPromise(result)) result.catch(() => undefined)
  } catch {
    done(null)
  }
}

function isPromise(value: unknown): value is Promise<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Promise<unknown>).then === "function"
  )
}

function sanitizeItem(value: unknown): MediaItem | null {
  if (!value || typeof value !== "object") return null
  const item = value as MediaItem
  if (typeof item.id !== "string" || item.id.length === 0) return null
  if (typeof item.url !== "string" || item.url.length === 0) return null
  if (typeof item.name !== "string") return null
  if (
    item.kind !== "video" &&
    item.kind !== "audio" &&
    item.kind !== "hls" &&
    item.kind !== "dash"
  ) {
    return null
  }
  if (typeof item.frameId !== "number") return null
  if (typeof item.downloadable !== "boolean") return null
  const size =
    typeof item.size === "number" && Number.isFinite(item.size)
      ? item.size
      : undefined
  return {
    id: item.id,
    url: item.url,
    sourceUrl: typeof item.sourceUrl === "string" ? item.sourceUrl : undefined,
    name: item.name,
    kind: item.kind,
    frameId: item.frameId,
    downloadable: item.downloadable,
    ...(size === undefined ? {} : { size })
  }
}

function sanitizeList(value: unknown): MediaListResponse | null {
  if (!value || typeof value !== "object") return null
  const response = value as MediaListResponse
  if (typeof response.enabled !== "boolean" || !Array.isArray(response.items)) {
    return null
  }
  return {
    enabled: response.enabled,
    items: response.items.flatMap((item) => {
      const clean = sanitizeItem(item)
      return clean ? [clean] : []
    })
  }
}

function isChangedMessage(
  value: unknown
): value is { type: typeof MEDIA_CHANGED; tabId?: number } {
  if (!value || typeof value !== "object") return false
  const message = value as { type?: unknown; tabId?: unknown }
  if (message.type !== MEDIA_CHANGED) return false
  return message.tabId === undefined || typeof message.tabId === "number"
}

function isDownloadResponse(value: unknown): value is MediaDownloadResponse {
  if (!value || typeof value !== "object") return false
  const status = (value as MediaDownloadResponse).status
  return (
    status === "ok" ||
    status === "failed" ||
    status === "unavailable" ||
    status === "cancelled"
  )
}

// Popup sends tabId. Content scripts omit it and stay frame-scoped.
export function requestMediaList(
  tabId: number | undefined,
  done: (response: MediaListResponse | null) => void
): void {
  const message: { type: typeof MEDIA_LIST; tabId?: number } = {
    type: MEDIA_LIST
  }
  if (typeof tabId === "number") message.tabId = tabId
  sendExtensionMessage(message, (response) => done(sanitizeList(response)))
}

export function requestMediaDownload(
  id: string,
  tabId?: number
): Promise<MediaDownloadResponse | null> {
  const message: { type: typeof MEDIA_DOWNLOAD; id: string; tabId?: number } = {
    type: MEDIA_DOWNLOAD,
    id
  }
  if (typeof tabId === "number") message.tabId = tabId
  return new Promise((resolve) => {
    sendExtensionMessage(message, (response) => {
      resolve(isDownloadResponse(response) ? response : null)
    })
  })
}

export function useMediaCatalog(active: boolean, tabId?: number): MediaCatalog {
  const [state, setState] = useState<MediaCatalog>(idleCatalog)
  const scope = typeof tabId === "number" ? tabId : null

  useEffect(() => {
    if (!active) {
      setState(idleCatalog())
      return
    }

    let alive = true
    let generation = 0
    let timer = 0

    const load = (attempt: number) => {
      window.clearTimeout(timer)
      const requestId = ++generation
      setState((prev) =>
        prev.phase === "ready" ? prev : { ...prev, phase: "loading" }
      )
      requestMediaList(scope ?? undefined, (response) => {
        if (!alive || requestId !== generation) return
        // The worker may still be registering its listener on the first wake.
        if (!response && attempt < 1) {
          timer = window.setTimeout(() => {
            if (!alive || requestId !== generation) return
            load(1)
          }, 400)
          return
        }
        if (!response) {
          setState((prev) =>
            prev.phase === "ready"
              ? prev
              : { phase: "error", enabled: false, items: [] }
          )
          return
        }
        setState({
          phase: "ready",
          enabled: response.enabled,
          items: response.items
        })
      })
    }

    const onMessage = (message: unknown) => {
      if (!isChangedMessage(message)) return
      if (scope !== null && message.tabId !== scope) return
      load(0)
    }

    chrome.runtime.onMessage.addListener(onMessage)
    load(0)
    return () => {
      alive = false
      generation += 1
      window.clearTimeout(timer)
      chrome.runtime.onMessage.removeListener(onMessage)
    }
  }, [active, scope])

  return state
}

export function useTransientStatus(delayMs = 2200): {
  text: string | null
  show: (next: string | null) => void
} {
  const [text, setText] = useState<string | null>(null)
  const timer = useRef(0)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      window.clearTimeout(timer.current)
    }
  }, [])

  const show = (next: string | null) => {
    if (!alive.current) return
    setText(next)
    window.clearTimeout(timer.current)
    if (!next) return
    timer.current = window.setTimeout(() => {
      if (alive.current) setText(null)
    }, delayMs)
  }

  return { text, show }
}
