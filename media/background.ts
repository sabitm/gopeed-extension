import type { Settings } from "~options/types"

import { classifyMedia, normalizeMediaUrl } from "./classify"
import {
  canCaptureMediaCredentials,
  CREDENTIAL_TTL,
  readMediaCredentials,
  type MediaCredentials
} from "./credentials"
import {
  MEDIA_CHANGED,
  MEDIA_DOWNLOAD,
  MEDIA_LIST,
  type MediaDownloadResponse,
  type MediaItem,
  type MediaListResponse
} from "./protocol"

type Entry = {
  item: MediaItem
  headers: Record<string, string>
  frameUrl?: string
  documentId?: string
  navigation: boolean
}

type Catalog = { page?: string; entries: Entry[] }

type Options = {
  getSettings: () => Promise<Settings>
  currentSettings: () => Settings
  isExcluded: (url: string, settings: Settings) => boolean
  canDownloadOpaqueHls: (settings: Settings) => Promise<boolean>
  download: (
    entry: Entry,
    tabId: number,
    settings: Settings,
    getCredentials: () => MediaCredentials | undefined
  ) => Promise<MediaDownloadResponse["status"]>
  firefox: boolean
  api: typeof chrome
}

const PREFIX = "gopeed:media:"
const MAX_ITEMS = 32
const MAX_REQUESTS = 384
const MAX_URL_LENGTH = 8192
const allowedHeaders = {
  referer: "Referer",
  origin: "Origin",
  "user-agent": "User-Agent",
  "accept-language": "Accept-Language"
} as const
const requestFilter: chrome.webRequest.RequestFilter = {
  urls: ["http://*/*", "https://*/*"],
  types: [
    "media",
    "xmlhttprequest",
    "object",
    "other",
    "main_frame",
    "sub_frame"
  ]
}

function header(
  headers: chrome.webRequest.HttpHeader[] | undefined,
  name: string
) {
  return headers?.find((field) => field.name.toLowerCase() === name)?.value
}

function replayHeaders(fields: chrome.webRequest.HttpHeader[] | undefined) {
  const headers: Record<string, string> = {}
  for (const [source, destination] of Object.entries(allowedHeaders)) {
    const value = header(fields, source)
    if (value && value.length <= 2048 && !/[\r\n]/.test(value))
      headers[destination] = value
  }
  return headers
}

export function initMediaGrabber({
  getSettings,
  currentSettings,
  isExcluded,
  canDownloadOpaqueHls,
  download,
  firefox,
  api
}: Options) {
  if (
    !chrome.webRequest?.onHeadersReceived ||
    !api.webNavigation?.getFrame ||
    !chrome.webNavigation.onCommitted
  ) {
    // Remote downloads remain available even if the browser cannot sniff media.
    return { resetMediaCatalogs() {}, clearCredentials() {} }
  }
  const session = api.storage.session
  const cache = new Map<number, Catalog>()
  const jobs = new Map<number, Promise<unknown>>()
  const sending = new Set<number>()
  const requests = new Map<
    string,
    {
      url: string
      headers?: Record<string, string>
      sourceUrl?: string
      credentials?: MediaCredentials
      credentialEpoch: number
      tabId: number
      frameId: number
    }
  >()
  // This cache deliberately does not share the storage.session-backed media catalog.
  const credentials = new Map<
    string,
    { value: MediaCredentials; expires: number; tabId: number; frameId: number }
  >()
  let credentialEpoch = 0
  let expirationTimer: ReturnType<typeof setTimeout> | undefined
  let policyVersion = 0
  let resetting = false

  function queue<T>(tabId: number, work: () => Promise<T>): Promise<T> {
    const next = (jobs.get(tabId) ?? Promise.resolve()).then(work)
    jobs.set(tabId, next)
    const cleanup = () => {
      if (jobs.get(tabId) === next) jobs.delete(tabId)
    }
    void next.then(cleanup, cleanup)
    return next
  }

  async function load(tabId: number): Promise<Catalog> {
    if (cache.has(tabId)) return cache.get(tabId)!
    const key = PREFIX + tabId
    const data = await session?.get(key).catch(() => undefined)
    return data?.[key] ?? { entries: [] }
  }

  async function save(tabId: number, catalog: Catalog) {
    cache.set(tabId, catalog)
    await session?.set({ [PREFIX + tabId]: catalog }).catch(() => {})
  }

  function notify(tabId: number) {
    const message = { type: MEDIA_CHANGED, tabId }
    // Missing content scripts and closed popups are normal.
    chrome.tabs.sendMessage(tabId, message, () => void chrome.runtime.lastError)
    chrome.runtime.sendMessage(message, () => void chrome.runtime.lastError)
  }

  function allowed(url: string | undefined, settings: Settings) {
    return !!url && url.length <= MAX_URL_LENGTH && !isExcluded(url, settings)
  }

  function allowedEntry(entry: Entry, settings: Settings) {
    return (
      allowed(entry.item.url, settings) &&
      (!entry.frameUrl || allowed(entry.frameUrl, settings))
    )
  }

  function clearCredentials() {
    credentialEpoch++
    credentials.clear()
    clearTimeout(expirationTimer)
    expirationTimer = undefined
    for (const request of requests.values()) delete request.credentials
  }

  function clearTabCredentials(tabId: number, frameId = 0) {
    for (const [id, credential] of credentials) {
      if (
        credential.tabId === tabId &&
        (!frameId || credential.frameId === frameId)
      )
        credentials.delete(id)
    }
    for (const request of requests.values()) {
      if (request.tabId === tabId && (!frameId || request.frameId === frameId))
        delete request.credentials
    }
  }

  function scheduleExpiration() {
    if (expirationTimer || credentials.size === 0) return
    const next = Math.min(
      ...Array.from(credentials.values(), ({ expires }) => expires)
    )
    expirationTimer = setTimeout(
      () => {
        expirationTimer = undefined
        for (const [id, credential] of credentials) {
          if (credential.expires <= Date.now()) credentials.delete(id)
        }
        scheduleExpiration()
      },
      Math.max(0, next - Date.now())
    )
  }

  chrome.webRequest.onSendHeaders?.addListener(
    (details) => {
      if (
        resetting ||
        details.tabId < 0 ||
        details.method !== "GET" ||
        details.url.length > MAX_URL_LENGTH
      )
        return
      const sourceUrl = requests.get(details.requestId)?.sourceUrl
      requests.delete(details.requestId)
      if (requests.size >= MAX_REQUESTS)
        requests.delete(requests.keys().next().value)
      const settings = currentSettings()
      const url = settings.mediaCredentials?.enabled
        ? normalizeMediaUrl(details.url)
        : undefined
      const credentials =
        url &&
        canCaptureMediaCredentials(settings, url) &&
        !isExcluded(url, settings)
          ? readMediaCredentials(url, details.requestHeaders)
          : undefined
      requests.set(details.requestId, {
        url: details.url,
        headers:
          details.requestHeaders && replayHeaders(details.requestHeaders),
        sourceUrl,
        credentials,
        credentialEpoch,
        tabId: details.tabId,
        frameId: details.frameId
      })
    },
    requestFilter,
    firefox ? ["requestHeaders"] : ["requestHeaders", "extraHeaders"]
  )

  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      const { documentId, documentLifecycle } = details as typeof details & {
        documentId?: string
        documentLifecycle?: string
      }
      if (details.tabId < 0 || details.url.length > MAX_URL_LENGTH) return
      if (details.statusCode >= 300 && details.statusCode < 400) return
      const request = requests.get(details.requestId)
      requests.delete(details.requestId)
      if (resetting) return
      if (documentLifecycle && documentLifecycle !== "active") return
      const fields = details.responseHeaders
      const media = classifyMedia({
        url: details.url,
        statusCode: details.statusCode,
        method: details.method,
        resourceType: details.type,
        contentType: header(fields, "content-type"),
        contentDisposition: header(fields, "content-disposition"),
        contentLength: header(fields, "content-length"),
        contentRange: header(fields, "content-range")
      })
      if (!media) return

      const { tabId, frameId } = details
      const navigation =
        details.type === "main_frame" || details.type === "sub_frame"
      const epoch = policyVersion
      void queue(tabId, async () => {
        const settings = await getSettings()
        if (
          epoch !== policyVersion ||
          !settings.mediaGrabber ||
          !allowed(media.url, settings)
        )
          return
        const catalog = await load(tabId)
        const frame = navigation
          ? undefined
          : await api.webNavigation
              .getFrame({ tabId, frameId })
              .catch(() => undefined)
        if (
          !navigation &&
          (!frame ||
            (documentId && frame.documentId && documentId !== frame.documentId))
        )
          return
        const frameUrl = normalizeMediaUrl(navigation ? media.url : frame.url)
        const sourceUrl =
          request?.sourceUrl && allowed(request.sourceUrl, settings)
            ? request.sourceUrl
            : undefined
        const page =
          details.type === "main_frame"
            ? media.url
            : catalog.page ??
              (await api.tabs
                .get(tabId)
                .then((tab) => tab.url)
                .catch(() => undefined))
        const normalizedPage = normalizeMediaUrl(page)
        if (
          !allowed(normalizedPage, settings) ||
          (frameUrl && !allowed(frameUrl, settings))
        )
          return
        if (epoch !== policyVersion) return

        const currentDocument = documentId ?? frame?.documentId
        const existing = catalog.entries.find(
          (entry) =>
            entry.item.frameId === frameId &&
            entry.item.url === media.url &&
            entry.documentId === currentDocument
        )
        const id = existing?.item.id ?? crypto.randomUUID()
        const matchingRequest =
          request?.url === details.url &&
          request.tabId === tabId &&
          request.frameId === frameId
            ? request
            : undefined
        const headers = matchingRequest?.headers ?? existing?.headers ?? {}
        if (matchingRequest) {
          credentials.delete(id)
          if (
            (media.kind === "audio" || media.kind === "video") &&
            matchingRequest.credentialEpoch === credentialEpoch &&
            matchingRequest.credentials?.url === media.url &&
            canCaptureMediaCredentials(currentSettings(), media.url)
          ) {
            if (credentials.size >= 128)
              credentials.delete(credentials.keys().next().value)
            credentials.set(id, {
              value: matchingRequest.credentials,
              expires: Date.now() + CREDENTIAL_TTL,
              tabId,
              frameId
            })
            scheduleExpiration()
          }
        }
        if (
          existing &&
          existing.item.kind === media.kind &&
          existing.item.name === media.name &&
          (!sourceUrl || sourceUrl === existing.item.sourceUrl) &&
          (media.size === undefined || existing.item.size === media.size)
        ) {
          // Later range responses can carry newer headers without changing the item.
          if (
            Object.keys(headers).length !==
              Object.keys(existing.headers).length ||
            Object.entries(headers).some(
              ([key, value]) => existing.headers[key] !== value
            )
          ) {
            const entries = catalog.entries.map((entry) =>
              entry === existing ? { ...entry, headers } : entry
            )
            await save(tabId, { ...catalog, entries })
          }
          return
        }
        const entry: Entry = {
          item: {
            ...media,
            sourceUrl: sourceUrl ?? existing?.item.sourceUrl,
            size: media.size ?? existing?.item.size,
            frameId,
            id
          },
          headers,
          documentId: documentId ?? frame?.documentId,
          navigation,
          frameUrl
        }
        const entries = [
          entry,
          ...catalog.entries.filter((item) => item !== existing)
        ].slice(0, MAX_ITEMS)
        await save(tabId, { page: catalog.page ?? normalizedPage, entries })
        notify(tabId)
      }).catch(console.error)
    },
    requestFilter,
    ["responseHeaders"]
  )

  chrome.webRequest.onBeforeRedirect?.addListener(({ requestId, url }) => {
    const request = requests.get(requestId)
    if (request && !request.sourceUrl)
      request.sourceUrl = normalizeMediaUrl(url)
  }, requestFilter)
  for (const event of [
    chrome.webRequest.onCompleted,
    chrome.webRequest.onErrorOccurred
  ]) {
    event?.addListener(
      ({ requestId }) => requests.delete(requestId),
      requestFilter
    )
  }

  function navigate(
    details: chrome.webNavigation.WebNavigationFramedCallbackDetails,
    history = false
  ) {
    const { tabId, frameId } = details
    void queue(tabId, async () => {
      const catalog = await load(tabId)
      const url = normalizeMediaUrl(details.url)
      if (history && frameId === 0 && catalog.page === url) return
      const entries = catalog.entries.flatMap((entry) => {
        if (frameId !== 0 && entry.item.frameId !== frameId) return [entry]
        if (
          !history &&
          entry.navigation &&
          entry.item.frameId === frameId &&
          entry.item.url === url
        ) {
          return [
            { ...entry, navigation: false, documentId: details.documentId }
          ]
        }
        return []
      })
      clearTabCredentials(tabId, frameId)
      if (entries.length || catalog.entries.length) {
        await save(tabId, { page: frameId === 0 ? url : catalog.page, entries })
        notify(tabId)
      }
    }).catch(console.error)
  }

  chrome.webNavigation.onCommitted.addListener((details) => navigate(details))
  chrome.webNavigation.onHistoryStateUpdated?.addListener((details) =>
    navigate(details, true)
  )
  function drop(tabId: number) {
    return queue(tabId, async () => {
      clearTabCredentials(tabId)
      cache.delete(tabId)
      await session?.remove(PREFIX + tabId).catch(() => {})
    })
  }
  chrome.tabs.onRemoved.addListener((tabId) => void drop(tabId))
  chrome.tabs.onReplaced?.addListener((_, removed) => void drop(removed))

  function scope(sender: chrome.runtime.MessageSender, popupTabId: unknown) {
    if (sender.id !== chrome.runtime.id) return
    if (
      sender.tab?.id >= 0 &&
      sender.frameId >= 0 &&
      normalizeMediaUrl(sender.url)
    ) {
      return { tabId: sender.tab.id, frameId: sender.frameId }
    }
    if (
      sender.url === chrome.runtime.getURL("popup.html") &&
      typeof popupTabId === "number" &&
      Number.isInteger(popupTabId) &&
      popupTabId >= 0
    ) {
      return { tabId: popupTabId, frameId: undefined }
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== MEDIA_LIST && message?.type !== MEDIA_DOWNLOAD) return
    const target = scope(sender, message.tabId)
    if (!target) return
    const { tabId, frameId } = target
    const isList = message.type === MEDIA_LIST
    const epoch = policyVersion
    const unavailable: MediaDownloadResponse = { status: "unavailable" }
    const disabled: MediaListResponse = { enabled: false, items: [] }

    void queue(tabId, async () => {
      const settings = await getSettings()
      if (resetting || epoch !== policyVersion || !settings.mediaGrabber) return
      const tab = await api.tabs.get(tabId)
      if (!allowed(normalizeMediaUrl(tab.url), settings)) return
      if (
        frameId !== undefined &&
        !allowed(normalizeMediaUrl(sender.url), settings)
      )
        return
      const { entries } = await load(tabId)
      if (epoch !== policyVersion) return
      const visible = entries.filter(
        (entry) =>
          allowedEntry(entry, settings) &&
          (frameId === undefined ||
            (entry.item.frameId === frameId &&
              (!sender.documentId ||
                !entry.documentId ||
                sender.documentId === entry.documentId)))
      )
      return { settings, visible }
    })
      .then(
        async (result): Promise<MediaListResponse | MediaDownloadResponse> => {
          if (isList) {
            if (!result) return disabled
            const items = result.visible.map(({ item }) => item)
            const opaqueHlsSupported =
              items.some((item) => item.kind === "hls" && !item.downloadable) &&
              (await canDownloadOpaqueHls(result.settings))
            if (epoch !== policyVersion) return disabled
            return {
              enabled: true,
              items: opaqueHlsSupported
                ? items.map((item) =>
                    item.kind === "hls" && !item.downloadable
                      ? { ...item, downloadable: true }
                      : item
                  )
                : items
            }
          }
          if (
            !result ||
            typeof message.id !== "string" ||
            epoch !== policyVersion
          )
            return unavailable
          const entry = result.visible.find(
            ({ item }) => item.id === message.id
          )
          if (
            !entry ||
            (!entry.item.downloadable &&
              !(entry.item.kind === "hls" && result.settings.remote.enabled))
          )
            return unavailable
          if (sending.has(tabId)) return { status: "failed" }
          sending.add(tabId)
          try {
            const getCredentials = () => {
              const credential = credentials.get(entry.item.id)
              const settings = currentSettings()
              if (
                credential &&
                credential.expires > Date.now() &&
                canCaptureMediaCredentials(settings, entry.item.url) &&
                allowedEntry(entry, settings)
              ) {
                return credential.value
              }
            }
            return {
              status: await download(
                entry,
                tabId,
                result.settings,
                getCredentials
              )
            }
          } finally {
            sending.delete(tabId)
          }
        }
      )
      .then(sendResponse, () =>
        sendResponse(isList ? disabled : { status: "failed" })
      )
    return true
  })

  function resetMediaCatalogs() {
    clearCredentials()
    const epoch = ++policyVersion
    resetting = true
    requests.clear()
    const reset = async () => {
      const tabs = await api.tabs.query({})
      await Promise.all(
        tabs.flatMap(({ id }) => (id === undefined ? [] : [drop(id)]))
      )
      if (epoch !== policyVersion) return
      resetting = false
      for (const { id } of tabs) if (id !== undefined) notify(id)
    }
    void reset().catch(() => {
      if (epoch === policyVersion) resetting = false
    })
  }

  return { resetMediaCatalogs, clearCredentials }
}
