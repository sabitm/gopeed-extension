import styleText from "data-text:./media-grabber.css"
import type {
  PlasmoCreateShadowRoot,
  PlasmoCSConfig,
  PlasmoGetShadowHostId,
  PlasmoGetStyle,
  PlasmoMountShadowHost
} from "plasmo"
import { useEffect, useRef, useState, type SyntheticEvent } from "react"

import {
  blockedReason,
  copyText,
  downloadStatusMessage,
  formatMediaSize,
  isMediaGrabberSettingOn,
  itemsForElement,
  mediaKindLabel,
  requestMediaDownload,
  useMediaCatalog,
  useTransientStatus
} from "~components/media-client"
import { useI18n } from "~hooks/useI18n"
import { useSettings } from "~hooks/useSettings"
import type { MediaItem } from "~media/protocol"

export const config: PlasmoCSConfig = {
  matches: ["http://*/*", "https://*/*"],
  all_frames: true,
  run_at: "document_end"
}

export const getStyle: PlasmoGetStyle = () => {
  const style = document.createElement("style")
  style.textContent = styleText
  return style
}

export const createShadowRoot: PlasmoCreateShadowRoot = (shadowHost) =>
  shadowHost.attachShadow({ mode: "closed" })

const HOST_ID = "gopeed-media-grabber"

export const getShadowHostId: PlasmoGetShadowHostId = () => HOST_ID

// Inline important styles beat a page rule on the host element.
export const mountShadowHost: PlasmoMountShadowHost = ({ shadowHost }) => {
  const host = shadowHost as HTMLElement
  const set = (name: string, value: string) =>
    host.style.setProperty(name, value, "important")
  set("all", "initial")
  set("position", "fixed")
  set("inset", "0")
  set("width", "100%")
  set("height", "100%")
  set("margin", "0")
  set("padding", "0")
  set("border", "0")
  set("background", "transparent")
  set("overflow", "visible")
  set("pointer-events", "none")
  set("z-index", "2147483647")
  set("display", "block")
  set("visibility", "visible")
  set("opacity", "1")
  host.id = HOST_ID
  document.documentElement.prepend(host)
}

const MARGIN = 8
const GAP = 6
const CONTROL_RESERVE = 48
const VIDEO_MIN_W = 160
const VIDEO_MIN_H = 90
const AUDIO_MIN_W = 80
const AUDIO_MIN_H = 24

type Side = "above" | "inside" | "below"

type Placement = {
  top: number
  left: number
  width: number
  side: Side
  menuMax: number
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

function isPageFullscreen(): boolean {
  const doc = document as Document & {
    webkitFullscreenElement?: Element | null
  }
  return Boolean(document.fullscreenElement || doc.webkitFullscreenElement)
}

function isMediaFullscreen(element: HTMLMediaElement): boolean {
  const video = element as HTMLVideoElement & {
    webkitDisplayingFullscreen?: boolean
  }
  return Boolean(video.webkitDisplayingFullscreen)
}

function isUsableMedia(element: HTMLMediaElement): boolean {
  if (
    !element.isConnected ||
    isPageFullscreen() ||
    isMediaFullscreen(element)
  ) {
    return false
  }
  const rect = element.getBoundingClientRect()
  const audio = element.tagName === "AUDIO"
  if (rect.width < (audio ? AUDIO_MIN_W : VIDEO_MIN_W)) return false
  if (rect.height < (audio ? AUDIO_MIN_H : VIDEO_MIN_H)) return false
  const vw = document.documentElement.clientWidth
  const vh = document.documentElement.clientHeight
  if (rect.bottom < 24 || rect.right < 24) return false
  if (rect.top > vh - 24 || rect.left > vw - 24) return false
  const visible = element as HTMLMediaElement & {
    checkVisibility?: (options?: object) => boolean
  }
  if (
    visible.checkVisibility?.({
      opacityProperty: true,
      visibilityProperty: true
    }) === false
  ) {
    return false
  }
  const style = getComputedStyle(element)
  if (style.visibility !== "visible" || Number(style.opacity) === 0) {
    return false
  }
  // Small muted loops without controls are ads or decoration, not a player.
  if (
    !audio &&
    element.muted &&
    element.autoplay &&
    element.loop &&
    !element.controls &&
    (rect.width < 400 || rect.height < 225)
  ) {
    return false
  }
  return true
}

function placeNearMedia(
  rect: DOMRect,
  width: number,
  height: number,
  audio: boolean
): Placement | null {
  const vw = document.documentElement.clientWidth
  const vh = document.documentElement.clientHeight
  const boxWidth = Math.min(Math.max(width, 220), vw - MARGIN * 2)
  const left = clamp(rect.right - boxWidth, MARGIN, vw - boxWidth - MARGIN)
  const aboveTop = rect.top - GAP - height
  const belowTop = rect.bottom + GAP
  const fits = (top: number) => top >= MARGIN && top + height <= vh - MARGIN
  const overlapsMedia = (top: number) =>
    top < rect.bottom && top + height > rect.top
  const menuMax = (top: number, side: Side) => {
    if (side === "above") return Math.min(240, Math.max(48, top - MARGIN))
    const floor = audio
      ? vh - MARGIN
      : Math.min(vh - MARGIN, rect.bottom - CONTROL_RESERVE)
    return Math.min(240, Math.max(48, floor - (top + height) - GAP))
  }
  if (fits(aboveTop) && !overlapsMedia(aboveTop)) {
    return {
      top: aboveTop,
      left,
      width: boxWidth,
      side: "above",
      menuMax: menuMax(aboveTop, "above")
    }
  }
  if (!audio && rect.height >= height + CONTROL_RESERVE + GAP * 2) {
    const insideTop = clamp(rect.top + GAP, MARGIN, vh - height - MARGIN)
    if (
      insideTop >= rect.top &&
      insideTop + height <= rect.bottom - CONTROL_RESERVE
    ) {
      return {
        top: insideTop,
        left,
        width: boxWidth,
        side: "inside",
        menuMax: menuMax(insideTop, "inside")
      }
    }
  }
  if (fits(belowTop) && !overlapsMedia(belowTop)) {
    return {
      top: belowTop,
      left,
      width: boxWidth,
      side: "below",
      menuMax: menuMax(belowTop, "below")
    }
  }
  return null
}

function collectMedia(): HTMLMediaElement[] {
  const found: HTMLMediaElement[] = []
  const seen = new Set<HTMLMediaElement>()
  const add = (element: Element) => {
    if (
      (element instanceof HTMLVideoElement ||
        element instanceof HTMLAudioElement) &&
      !seen.has(element)
    ) {
      seen.add(element)
      found.push(element)
    }
  }
  document.querySelectorAll("video, audio").forEach(add)
  return found
}

function mediaFromPath(event: Event): HTMLMediaElement | null {
  for (const node of event.composedPath()) {
    if (node instanceof HTMLMediaElement) return node
  }
  return null
}

function mediaAt(
  x: number,
  y: number,
  elements: HTMLMediaElement[]
): HTMLMediaElement | null {
  let best: HTMLMediaElement | null = null
  let bestArea = Number.POSITIVE_INFINITY
  for (const element of elements) {
    if (!isUsableMedia(element)) continue
    const rect = element.getBoundingClientRect()
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
      continue
    }
    const area = rect.width * rect.height
    if (area < bestArea) {
      best = element
      bestArea = area
    }
  }
  return best
}

function mediaFromFocus(target: EventTarget | null): HTMLMediaElement | null {
  if (target instanceof HTMLMediaElement) return target
  if (!(target instanceof Element)) return null
  const closest = target.closest("video, audio")
  if (closest instanceof HTMLMediaElement) return closest
  let node: Element | null = target
  for (let depth = 0; node && depth < 6; depth += 1) {
    const found = node.querySelectorAll("video, audio")
    if (found.length === 1 && found[0] instanceof HTMLMediaElement) {
      return found[0]
    }
    if (found.length > 1) return null
    const root = node.getRootNode()
    node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null)
  }
  return null
}

function DownloadMark() {
  return (
    <svg className="mark" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.5v7" />
      <path d="M5.2 7.2 8 10.2l2.8-3" />
      <path d="M3.5 13h9" />
    </svg>
  )
}

function Grabber() {
  const { t } = useI18n()
  const [armed, setArmed] = useState(false)
  const catalog = useMediaCatalog(armed)
  const catalogRef = useRef(catalog)
  catalogRef.current = catalog
  const [target, setTarget] = useState<HTMLMediaElement | null>(null)
  const targetRef = useRef<HTMLMediaElement | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuOpenRef = useRef(false)
  const [tick, setTick] = useState(0)
  const [busyId, setBusyId] = useState<string | null>(null)
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const overUi = useRef(false)
  const uiFocus = useRef(false)
  const dismissed = useRef(new WeakSet<HTMLMediaElement>())
  const hideTimer = useRef(0)
  const lastPoint = useRef<{ x: number; y: number } | null>(null)
  const mediaCache = useRef<HTMLMediaElement[]>([])
  const cacheAt = useRef(0)
  const downloadGen = useRef(0)
  const alive = useRef(true)
  const status = useTransientStatus()

  const setMenu = (open: boolean) => {
    menuOpenRef.current = open
    setMenuOpen(open)
  }

  const assignTarget = (next: HTMLMediaElement | null) => {
    if (targetRef.current === next) return
    targetRef.current = next
    setTarget(next)
    setMenu(false)
  }

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      window.clearTimeout(hideTimer.current)
    }
  }, [])

  useEffect(() => {
    const cachedMedia = () => {
      const now = performance.now()
      if (now - cacheAt.current > 400) {
        cacheAt.current = now
        mediaCache.current = collectMedia()
      }
      return mediaCache.current
    }

    const clearHide = () => {
      window.clearTimeout(hideTimer.current)
      hideTimer.current = 0
    }

    const held = () => overUi.current || uiFocus.current

    const scheduleHide = () => {
      if (held() || hideTimer.current) return
      hideTimer.current = window.setTimeout(() => {
        hideTimer.current = 0
        if (!held()) assignTarget(null)
      }, 700)
    }

    const show = (element: HTMLMediaElement) => {
      if (dismissed.current.has(element) || !isUsableMedia(element)) return
      clearHide()
      setArmed(true)
      assignTarget(element)
    }

    const hitAt = (x: number, y: number) => mediaAt(x, y, cachedMedia())

    const evaluate = () => {
      if (held()) return
      const point = lastPoint.current
      if (!point) return
      const hit = hitAt(point.x, point.y)
      if (hit) show(hit)
      else if (targetRef.current) scheduleHide()
    }

    // Outside listeners see the shadow host, not the button inside it.
    const insideGrabber = (event: Event) => {
      if (event.target instanceof Element && event.target.id === HOST_ID) {
        return true
      }
      return event
        .composedPath()
        .some((node) => node instanceof Element && node.id === HOST_ID)
    }

    let raf = 0
    const onMove = (event: PointerEvent) => {
      if (!event.isTrusted || event.pointerType === "touch") return
      lastPoint.current = { x: event.clientX, y: event.clientY }
      const direct = mediaFromPath(event)
      if (direct && !dismissed.current.has(direct)) {
        if (!mediaCache.current.includes(direct)) {
          mediaCache.current = [...mediaCache.current, direct]
        }
        if (isUsableMedia(direct)) {
          show(direct)
          return
        }
      }
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        evaluate()
      })
    }

    const onTouch = (event: PointerEvent) => {
      if (!event.isTrusted || event.pointerType !== "touch") return
      const direct = mediaFromPath(event)
      const hit =
        direct && isUsableMedia(direct)
          ? direct
          : hitAt(event.clientX, event.clientY)
      if (hit) show(hit)
    }

    const onFocusIn = (event: FocusEvent) => {
      if (insideGrabber(event)) {
        uiFocus.current = true
        clearHide()
        return
      }
      const hit = mediaFromFocus(event.target)
      if (!hit) return
      show(hit)
    }

    const onFocusOut = (event: FocusEvent) => {
      const related = event.relatedTarget
      if (related instanceof Element && related.id === HOST_ID) {
        return
      }
      if (anchorRef.current?.contains(event.relatedTarget as Node)) return
      uiFocus.current = false
      scheduleHide()
    }

    const onPointerDown = (event: PointerEvent) => {
      if (!event.isTrusted || insideGrabber(event)) return
      if (menuOpenRef.current) setMenu(false)
      const hit = hitAt(event.clientX, event.clientY)
      if (hit !== targetRef.current) assignTarget(null)
    }

    const onPlay = (event: Event) => {
      if (!(event.target instanceof HTMLMediaElement)) return
      if (event.target === targetRef.current) setTick((value) => value + 1)
      evaluate()
    }

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !menuOpenRef.current) return
      setMenu(false)
      event.stopPropagation()
    }

    const onFullscreen = () => {
      if (
        isPageFullscreen() ||
        (targetRef.current && isMediaFullscreen(targetRef.current))
      ) {
        assignTarget(null)
      }
    }

    let scanTimer = 0
    const observer = new MutationObserver(() => {
      window.clearTimeout(scanTimer)
      scanTimer = window.setTimeout(() => {
        cacheAt.current = 0
        evaluate()
      }, 200)
    })
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    })

    document.addEventListener("pointermove", onMove, true)
    document.addEventListener("pointerup", onTouch, true)
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("focusin", onFocusIn, true)
    document.addEventListener("focusout", onFocusOut, true)
    document.addEventListener("play", onPlay, true)
    document.addEventListener("keydown", onKey, true)
    document.addEventListener("fullscreenchange", onFullscreen)
    document.addEventListener("webkitfullscreenchange", onFullscreen)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(scanTimer)
      observer.disconnect()
      document.removeEventListener("pointermove", onMove, true)
      document.removeEventListener("pointerup", onTouch, true)
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("focusin", onFocusIn, true)
      document.removeEventListener("focusout", onFocusOut, true)
      document.removeEventListener("play", onPlay, true)
      document.removeEventListener("keydown", onKey, true)
      document.removeEventListener("fullscreenchange", onFullscreen)
      document.removeEventListener("webkitfullscreenchange", onFullscreen)
    }
  }, [])

  useEffect(() => {
    if (!target) return
    const refresh = () => setTick((value) => value + 1)
    target.addEventListener("loadedmetadata", refresh)
    target.addEventListener("emptied", refresh)
    return () => {
      target.removeEventListener("loadedmetadata", refresh)
      target.removeEventListener("emptied", refresh)
    }
  }, [target])

  useEffect(() => {
    if (!target) return
    let raf = 0
    const onScroll = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        if (targetRef.current && !isUsableMedia(targetRef.current)) {
          assignTarget(null)
          return
        }
        setTick((value) => value + 1)
      })
    }
    window.addEventListener("scroll", onScroll, true)
    window.addEventListener("resize", onScroll)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener("scroll", onScroll, true)
      window.removeEventListener("resize", onScroll)
    }
  }, [target])

  const items =
    target && catalog.phase === "ready" && catalog.enabled
      ? itemsForElement(target, catalog.items)
      : []
  const placement =
    target && items.length > 0 && isUsableMedia(target)
      ? placeNearMedia(
          target.getBoundingClientRect(),
          anchorRef.current?.offsetWidth || 220,
          anchorRef.current?.offsetHeight || 32,
          target.tagName === "AUDIO"
        )
      : null
  const shown = Boolean(placement)

  useEffect(() => {
    if (shown) return
    overUi.current = false
    uiFocus.current = false
    if (menuOpenRef.current) setMenu(false)
  }, [shown])

  if (!target || !placement || items.length === 0) return null

  const dismiss = () => {
    dismissed.current.add(target)
    overUi.current = false
    assignTarget(null)
  }

  const download = (item: MediaItem) => {
    if (!item.downloadable) {
      const reason = blockedReason(item, t)
      if (reason) status.show(reason)
      return
    }
    const generation = ++downloadGen.current
    setBusyId(item.id)
    void requestMediaDownload(item.id).then((response) => {
      if (!alive.current || generation !== downloadGen.current) return
      setBusyId(null)
      if (!response) {
        status.show(t("media_download_failed"))
        return
      }
      status.show(downloadStatusMessage(response.status, item, t))
    })
  }

  const copy = (item: MediaItem) => {
    void copyText(item.url, anchorRef.current).then((ok) => {
      if (!alive.current) return
      status.show(ok ? t("media_copied") : t("media_copy_failed"))
    })
  }

  const stop = (event: SyntheticEvent) => {
    event.stopPropagation()
  }

  const holdUi = () => {
    overUi.current = true
    window.clearTimeout(hideTimer.current)
    hideTimer.current = 0
  }

  const releaseUi = () => {
    overUi.current = false
    window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = 0
      if (!overUi.current && !uiFocus.current) assignTarget(null)
    }, 700)
  }

  return (
    <div
      ref={anchorRef}
      className="anchor"
      data-side={placement.side}
      data-open={menuOpen ? "true" : "false"}
      data-frame={tick}
      style={{
        top: placement.top,
        left: placement.left,
        ["--box" as string]: `${placement.width}px`,
        ["--menu-max" as string]: `${placement.menuMax}px`
      }}
      onPointerEnter={holdUi}
      onPointerLeave={releaseUi}
      onFocus={() => {
        uiFocus.current = true
      }}
      onBlur={() => {
        uiFocus.current = false
      }}
      onPointerDown={stop}
      onMouseDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={(event) => {
        event.preventDefault()
        stop(event)
      }}>
      <div className="bar" onPointerEnter={holdUi} onPointerLeave={releaseUi}>
        <button
          type="button"
          className="main"
          aria-expanded={menuOpen}
          aria-controls="gopeed-media-menu"
          aria-label={t("media_grabber")}
          onClick={(event) => {
            if (!event.nativeEvent.isTrusted) return
            setMenu(!menuOpen)
          }}>
          <DownloadMark />
          <span className="label">{t("media_grabber")}</span>
        </button>
        <button
          type="button"
          className="close"
          aria-label={t("media_close")}
          title={t("media_close")}
          onClick={(event) => {
            if (!event.nativeEvent.isTrusted) return
            dismiss()
          }}>
          x
        </button>
      </div>
      {menuOpen ? (
        <div
          id="gopeed-media-menu"
          className="menu"
          role="list"
          onPointerEnter={holdUi}
          onPointerLeave={releaseUi}>
          {items.map((item) => {
            const reason = blockedReason(item, t)
            const meta = [
              mediaKindLabel(item.kind, t),
              formatMediaSize(item.size),
              reason
            ]
              .filter(Boolean)
              .join(" | ")
            return (
              <div
                className="row"
                role="listitem"
                key={`${item.frameId}:${item.id}`}>
                <div className="name" title={item.url}>
                  {item.name || item.url}
                </div>
                <div className="meta">{meta}</div>
                <div className="actions">
                  <button
                    type="button"
                    disabled={!item.downloadable || busyId !== null}
                    onClick={(event) => {
                      if (!event.nativeEvent.isTrusted) return
                      download(item)
                    }}>
                    {busyId === item.id
                      ? t("media_loading")
                      : t("media_download")}
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      if (!event.nativeEvent.isTrusted) return
                      copy(item)
                    }}>
                    {t("media_copy_url")}
                  </button>
                </div>
              </div>
            )
          })}
          {status.text ? (
            <div className="status" role="status">
              {status.text}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function PlasmoOverlay() {
  const [settings] = useSettings()
  if (!isMediaGrabberSettingOn(settings)) return null
  return <Grabber />
}

export default PlasmoOverlay
