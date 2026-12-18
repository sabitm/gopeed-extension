export const MEDIA_LIST = "gopeed-media:list"
export const MEDIA_DOWNLOAD = "gopeed-media:download"
export const MEDIA_CHANGED = "gopeed-media:changed"

export interface MediaItem {
  id: string
  url: string
  sourceUrl?: string
  name: string
  kind: "video" | "audio" | "hls" | "dash"
  size?: number
  frameId: number
  downloadable: boolean
}

export type MediaListResponse = { enabled: boolean; items: MediaItem[] }
export type MediaDownloadResponse = {
  status: "ok" | "failed" | "unavailable" | "cancelled"
}
