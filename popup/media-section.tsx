import { Box, Button, Divider, Stack, Typography } from "@mui/material"
import { useEffect, useRef, useState } from "react"

import {
  blockedReason,
  copyText,
  downloadStatusMessage,
  formatMediaSize,
  isMediaGrabberSettingOn,
  mediaKindLabel,
  requestMediaDownload,
  useMediaCatalog,
  useTransientStatus
} from "~components/media-client"
import { useI18n } from "~hooks/useI18n"
import { useSettings } from "~hooks/useSettings"
import type { MediaItem } from "~media/protocol"

function readTabId(tabs: chrome.tabs.Tab[] | undefined): number | null {
  const id = tabs?.[0]?.id
  return typeof id === "number" ? id : null
}

function queryActiveTabId(): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (id: number | null) => {
      if (settled) return
      settled = true
      resolve(id)
    }
    try {
      const result = chrome.tabs.query(
        { active: true, currentWindow: true },
        (tabs) => {
          if (chrome.runtime.lastError) {
            finish(null)
            return
          }
          finish(readTabId(tabs))
        }
      ) as unknown
      if (
        result &&
        typeof (result as Promise<chrome.tabs.Tab[]>).then === "function"
      ) {
        ;(result as Promise<chrome.tabs.Tab[]>)
          .then((tabs) => finish(readTabId(tabs)))
          .catch(() => finish(null))
      }
    } catch {
      finish(null)
    }
  })
}

function MediaRow({
  item,
  busy,
  onDownload,
  onCopy
}: {
  item: MediaItem
  busy: boolean
  onDownload: (item: MediaItem) => void
  onCopy: (item: MediaItem) => void
}) {
  const { t } = useI18n()
  const reason = blockedReason(item, t)
  const meta = [
    mediaKindLabel(item.kind, t),
    formatMediaSize(item.size),
    reason
  ]
    .filter(Boolean)
    .join(" | ")

  return (
    <Stack spacing={0.5} sx={{ py: 0.75 }}>
      <Typography variant="body2" noWrap title={item.url}>
        {item.name || item.url}
      </Typography>
      {meta ? (
        <Typography variant="caption" color="text.secondary">
          {meta}
        </Typography>
      ) : null}
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
        <Button
          size="small"
          variant="outlined"
          disabled={!item.downloadable || busy}
          sx={{ textTransform: "none" }}
          onClick={() => onDownload(item)}>
          {busy ? t("media_loading") : t("media_download")}
        </Button>
        <Button
          size="small"
          variant="text"
          sx={{ textTransform: "none" }}
          onClick={() => onCopy(item)}>
          {t("media_copy_url")}
        </Button>
      </Stack>
    </Stack>
  )
}

export function MediaSection() {
  const [settings] = useSettings()
  const { t } = useI18n()
  const settingOn = isMediaGrabberSettingOn(settings)
  const [tabId, setTabId] = useState<number | null>(null)
  const catalog = useMediaCatalog(
    settingOn && tabId !== null,
    tabId ?? undefined
  )
  const [busyId, setBusyId] = useState<string | null>(null)
  const status = useTransientStatus()
  const alive = useRef(true)
  const downloadGen = useRef(0)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    let aliveQuery = true
    void queryActiveTabId().then((id) => {
      if (aliveQuery) setTabId(id)
    })
    return () => {
      aliveQuery = false
    }
  }, [])

  if (!settingOn || tabId === null) return null
  if (catalog.phase === "ready" && !catalog.enabled) return null
  if (catalog.phase === "idle") return null

  const download = (item: MediaItem) => {
    const reason = blockedReason(item, t)
    if (reason) {
      status.show(reason)
      return
    }
    const generation = ++downloadGen.current
    setBusyId(item.id)
    void requestMediaDownload(item.id, tabId).then((response) => {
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
    void copyText(item.url).then((ok) => {
      if (!alive.current) return
      status.show(ok ? t("media_copied") : t("media_copy_failed"))
    })
  }

  let body = <Typography variant="caption">{t("media_empty")}</Typography>
  if (catalog.phase === "loading") {
    body = <Typography variant="caption">{t("media_loading")}</Typography>
  } else if (catalog.phase === "error") {
    body = <Typography variant="caption">{t("media_unavailable")}</Typography>
  } else if (catalog.items.length > 0) {
    body = (
      <Stack divider={<Divider flexItem />}>
        {catalog.items.map((item) => (
          <MediaRow
            key={`${item.frameId}:${item.id}`}
            item={item}
            busy={busyId !== null}
            onDownload={download}
            onCopy={copy}
          />
        ))}
      </Stack>
    )
  }

  return (
    <Box sx={{ px: 2, pt: 1 }} aria-label={t("media_grabber")}>
      <Typography variant="subtitle2" component="h2">
        {t("media_grabber")}
      </Typography>
      <Box sx={{ maxHeight: 220, overflowY: "auto", mt: 0.5 }}>{body}</Box>
      {status.text ? (
        <Typography
          variant="caption"
          role="status"
          display="block"
          sx={{ mt: 0.5 }}>
          {status.text}
        </Typography>
      ) : null}
      <Divider sx={{ mt: 1 }} />
    </Box>
  )
}
