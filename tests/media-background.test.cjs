const assert = require("node:assert/strict")
const { randomUUID } = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const ts = require("typescript")

const directory = path.join(__dirname, "..", "media")
const sources = Object.fromEntries(
  ["background", "classify", "credentials", "protocol"].map((name) => [
    `./${name}`,
    ts.transpileModule(
      fs.readFileSync(path.join(directory, name + ".ts"), "utf8"),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ESNext
        }
      }
    ).outputText
  ])
)

const page = "https://page.example/player"
const video = "https://cdn.example/video.mp4?asset=2"
const popup = { id: "gopeed", url: "chrome-extension://gopeed/popup.html" }
const frame = (tabId = 1, frameId = 2, documentId = "doc") => ({
  id: "gopeed",
  tab: { id: tabId },
  frameId,
  documentId,
  url: page
})

function event() {
  return {
    addListener(listener) {
      this.emit = listener
    }
  }
}

function setup({
  stored = {},
  firefox = false,
  session = true,
  opaqueHls = false
} = {}) {
  const settings = {
    mediaGrabber: true,
    mediaCredentials: {
      enabled: false,
      origins: "https://cdn.example",
      servers: "https://gopeed.example"
    },
    remote: {
      enabled: true,
      servers: [{ protocol: "https", url: "gopeed.example" }]
    }
  }
  const excluded = new Set()
  const downloads = []
  const chrome = {
    webRequest: Object.fromEntries(
      [
        "onSendHeaders",
        "onBeforeRedirect",
        "onHeadersReceived",
        "onCompleted",
        "onErrorOccurred"
      ].map((name) => [name, event()])
    ),
    webNavigation: {
      onCommitted: event(),
      onHistoryStateUpdated: event(),
      async getFrame() {
        return { documentId: "doc", url: page }
      }
    },
    tabs: {
      onRemoved: event(),
      sendMessage() {},
      async get() {
        return { url: page }
      },
      async query() {
        return [1, 2].map((id) => ({ id }))
      }
    },
    runtime: {
      id: "gopeed",
      onMessage: event(),
      sendMessage() {},
      getURL: (entry) => `chrome-extension://gopeed/${entry}`
    },
    storage: {
      session: session
        ? {
            async get(key) {
              return { [key]: stored[key] }
            },
            async set(data) {
              Object.assign(stored, structuredClone(data))
            },
            async remove(key) {
              delete stored[key]
            }
          }
        : undefined
    }
  }
  const cache = {}
  function compile(name) {
    if (cache[name]) return cache[name]
    const exports = {}
    vm.runInNewContext(sources[name], {
      exports,
      URL,
      console,
      chrome,
      setTimeout: () => 0,
      clearTimeout: () => {},
      crypto: { randomUUID },
      require: compile
    })
    return (cache[name] = exports)
  }
  const { MEDIA_LIST, MEDIA_DOWNLOAD } = compile("./protocol")
  const { resetMediaCatalogs, clearCredentials } = compile(
    "./background"
  ).initMediaGrabber({
    api: chrome,
    firefox,
    getSettings: async () => settings,
    currentSettings: () => settings,
    isExcluded: (url) => excluded.has(new URL(url).hostname),
    canDownloadOpaqueHls: async (settings) =>
      settings.remote.enabled && opaqueHls,
    download: async (entry, tabId, _settings, getCredentials) => {
      downloads.push({
        ...structuredClone(entry),
        tabId,
        credentials: structuredClone(getCredentials())
      })
      return "ok"
    }
  })
  const flush = () => new Promise(setImmediate)
  function record(overrides = {}, headers = []) {
    const details = {
      tabId: 1,
      frameId: 2,
      documentId: "doc",
      requestId: randomUUID(),
      url: video,
      type: "media",
      method: "GET",
      statusCode: 200,
      ...overrides
    }
    chrome.webRequest.onSendHeaders.emit({
      ...details,
      requestHeaders: headers
    })
    chrome.webRequest.onHeadersReceived.emit(details)
  }
  async function ask(message, sender) {
    return structuredClone(
      await new Promise((resolve) => {
        if (!chrome.runtime.onMessage.emit(message, sender, resolve))
          resolve(undefined)
      })
    )
  }
  return {
    chrome,
    flush,
    record,
    excluded,
    downloads,
    clearCredentials,
    settings,
    reset: resetMediaCatalogs,
    list: (sender = popup, tabId = 1) =>
      ask({ type: MEDIA_LIST, tabId }, sender),
    download: (id, sender = popup, tabId = 1) =>
      ask({ type: MEDIA_DOWNLOAD, id, tabId }, sender),
    toggle: (value) => {
      settings.mediaGrabber = value
      resetMediaCatalogs()
    }
  }
}

test("the catalog enables opaque HLS only with a compatible remote server", async () => {
  const settings = {
    url: "https://cdn.example/opaque?asset=1",
    responseHeaders: [
      { name: "Content-Type", value: "application/vnd.apple.mpegurl" }
    ]
  }
  for (const opaqueHls of [false, true]) {
    const h = setup({ opaqueHls })
    h.record(settings)
    const [item] = (await h.list()).items
    assert.equal(item.kind, "hls")
    assert.equal(item.downloadable, opaqueHls)
    h.settings.remote.enabled = false
    assert.equal((await h.list()).items[0].downloadable, false)
    assert.equal((await h.download(item.id)).status, "unavailable")
    assert.equal(h.downloads.length, 0)
  }
})

test("catalogs deduplicate range responses, keep query IDs, and isolate tabs and frames", async () => {
  const test = setup()
  test.record({
    statusCode: 206,
    responseHeaders: [{ name: "Content-Range", value: "bytes 0-1023/100000" }]
  })
  test.record()
  test.record({ url: video.replace("asset=2", "asset=3"), frameId: 0 })
  assert.equal((await test.list()).items.length, 2)
  const scoped = await test.list(frame(), 2)
  assert.equal(scoped.items.length, 1)
  assert.equal(scoped.items[0].url, video)
  assert.equal(scoped.items[0].size, 100000)
  assert.equal((await test.list(popup, 2)).items.length, 0)
  assert.equal((await test.list(frame(1, 2, "stale"))).items.length, 0)
  assert.equal(await test.list({ ...popup, id: "untrusted" }), undefined)
})

test("only a recorded, downloadable item can be sent, with replay-safe headers", async () => {
  const test = setup()
  test.record({}, [
    { name: "referer", value: page },
    { name: "accept-language", value: "en-US,en;q=0.9" },
    { name: "Range", value: "bytes=0-1023" },
    { name: "Authorization", value: "Bearer private" },
    { name: "Cookie", value: "secret=value" }
  ])
  test.record({ url: "https://cdn.example/stream.mpd" })
  const { items } = await test.list()
  const direct = items.find((item) => item.kind === "video")
  assert.ok(!("headers" in direct))
  assert.equal((await test.download(items[0].id)).status, "unavailable")
  assert.equal(
    (await test.download(direct.id, frame(1, 0))).status,
    "unavailable"
  )
  assert.equal((await test.download(video)).status, "unavailable")
  assert.equal((await test.download(direct.id)).status, "ok")
  assert.deepEqual(
    test.downloads.map(({ headers, tabId }) => [headers, tabId]),
    [
      [
        {
          Referer: page,
          "Accept-Language": "en-US,en;q=0.9"
        },
        1
      ]
    ]
  )
})

test("deduplicated media uses the latest observed request headers", async () => {
  const stored = {}
  const test = setup({ stored })
  const range = {
    statusCode: 206,
    responseHeaders: [{ name: "Content-Range", value: "bytes 0-1023/100000" }]
  }
  test.record(range)
  const [original] = (await test.list()).items

  test.record(range, [
    { name: "Referer", value: page },
    { name: "User-Agent", value: "Playback browser" },
    { name: "Accept-Language", value: "en-US,en;q=0.9" },
    { name: "Range", value: "bytes=0-1023" },
    { name: "Cookie", value: "sid=private" }
  ])
  assert.deepEqual((await test.list()).items, [original])
  const restarted = setup({ stored })
  assert.equal((await restarted.download(original.id)).status, "ok")
  assert.deepEqual(restarted.downloads[0].headers, {
    Referer: page,
    "User-Agent": "Playback browser",
    "Accept-Language": "en-US,en;q=0.9"
  })

  // Missing observation is different from observing a request without Referer.
  restarted.chrome.webRequest.onHeadersReceived.emit({
    tabId: 1,
    frameId: 2,
    documentId: "doc",
    requestId: "unobserved",
    url: video,
    type: "media",
    method: "GET",
    ...range
  })
  await restarted.download(original.id)
  assert.equal(restarted.downloads[1].headers.Referer, page)
  restarted.record(range, [{ name: "User-Agent", value: "Playback browser" }])
  await restarted.download(original.id)
  assert.deepEqual(restarted.downloads[2].headers, {
    "User-Agent": "Playback browser"
  })
})

test("approved direct media keeps credentials only in memory and clears them on revocation", async () => {
  const stored = {}
  const test = setup({ stored })
  test.settings.mediaCredentials.enabled = true
  test.record({}, [{ name: "Cookie", value: "sid=direct-test" }])
  const { items } = await test.list()
  assert.ok(!JSON.stringify(items).includes("sid=direct-test"))
  assert.ok(!JSON.stringify(stored).includes("sid=direct-test"))
  await test.download(items[0].id)
  assert.equal(test.downloads[0].credentials.cookie, "sid=direct-test")
  test.clearCredentials()
  await test.download(items[0].id)
  assert.equal(test.downloads[1].credentials, undefined)
  test.record({}, [{ name: "Cookie", value: "sid=next-test" }])
  await test.list()
  const restarted = setup({ stored })
  restarted.settings.mediaCredentials.enabled = true
  await restarted.download(items[0].id)
  assert.equal(restarted.downloads[0].credentials, undefined)
})

test("HLS, unapproved sources, and redirected requests do not reuse cookies", async () => {
  const test = setup()
  test.settings.mediaCredentials.enabled = true
  const cookie = [{ name: "Cookie", value: "sid=test" }]
  test.record({ url: "https://cdn.example/stream.m3u8" }, cookie)
  test.record({ url: "https://unapproved.example/file.mp4" }, cookie)
  const redirect = {
    requestId: "redirect",
    tabId: 1,
    frameId: 2,
    method: "GET",
    url: "https://cdn.example/watch",
    statusCode: 302
  }
  test.chrome.webRequest.onSendHeaders.emit({
    ...redirect,
    requestHeaders: cookie
  })
  test.chrome.webRequest.onHeadersReceived.emit(redirect)
  test.chrome.webRequest.onBeforeRedirect.emit(redirect)
  test.record({ requestId: redirect.requestId })
  for (const item of (await test.list()).items) {
    await test.download(item.id)
  }
  assert.equal(test.downloads.length, 3)
  assert.ok(test.downloads.every((download) => !download.credentials))
})

test("redirects expose the original player URL but send the final URL", async () => {
  const test = setup()
  const source = "https://page.example/watch"
  const { webRequest } = test.chrome
  const redirect = {
    requestId: "redirect",
    tabId: 1,
    method: "GET",
    url: source,
    statusCode: 302
  }
  webRequest.onSendHeaders.emit(redirect)
  webRequest.onHeadersReceived.emit(redirect)
  webRequest.onBeforeRedirect.emit(redirect)
  test.record({ requestId: "redirect" })
  const [item] = (await test.list()).items
  assert.equal(item.sourceUrl, source)
  assert.equal(item.url, video)
})

test("tab media survives a worker restart and is cleared on navigation or removal", async () => {
  const stored = {}
  const test = setup({ stored })
  test.record()
  await test.flush()
  const restart = setup({ stored })
  assert.equal((await restart.list()).items.length, 1)
  restart.chrome.webNavigation.onHistoryStateUpdated.emit({
    tabId: 1,
    frameId: 0,
    url: page + "#chapter"
  })
  assert.equal((await restart.list()).items.length, 1)
  restart.chrome.webNavigation.onHistoryStateUpdated.emit({
    tabId: 1,
    frameId: 0,
    url: page + "?episode=2"
  })
  assert.equal((await restart.list()).items.length, 0)
  restart.record()
  restart.chrome.tabs.onRemoved.emit(1)
  assert.equal((await restart.list()).items.length, 0)
})

test("disabled or excluded pages do not collect media, including without session storage", async () => {
  const test = setup({ firefox: true, session: false })
  test.record()
  assert.equal((await test.list()).items.length, 1)
  test.toggle(false)
  test.record()
  assert.deepEqual(await test.list(), { enabled: false, items: [] })
  await test.flush()
  test.toggle(true)
  await test.flush()
  assert.equal((await test.list()).items.length, 0)
  test.excluded.add("page.example")
  test.record()
  assert.deepEqual(await test.list(), { enabled: false, items: [] })
  test.excluded.clear()
  assert.equal((await test.list()).items.length, 0)
})
