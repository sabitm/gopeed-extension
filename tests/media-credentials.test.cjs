const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const ts = require("typescript")

const source = ts.transpileModule(
  fs.readFileSync(path.join(__dirname, "../media/credentials.ts"), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ESNext
    }
  }
).outputText

function load(fetch) {
  const exports = {}
  vm.runInNewContext(source, { exports, URL, fetch, AbortSignal })
  return exports
}

const request = {
  url: "https://media.example/track.mp3?id=1",
  extra: { header: { Referer: "https://media.example/" } }
}
const creds = {
  url: request.url,
  cookie: "sid=test",
  authorization: "Bearer test"
}
const server = { protocol: "https", url: "gopeed.example/downloads" }
const base = `https://${server.url}`
const policy = () => ({
  mediaGrabber: true,
  mediaCredentials: {
    enabled: true,
    origins: "https://media.example",
    servers: base
  },
  remote: { enabled: true, servers: [server] }
})
const ok = (data) => ({ ok: true, json: async () => ({ code: 0, data }) })

test("capture requires both opt-in lists and exact HTTPS origins and server base URLs", () => {
  const { canCaptureMediaCredentials, trustedMediaServer } = load()
  const settings = policy()
  assert.equal(canCaptureMediaCredentials(settings, request.url), true)
  assert.equal(trustedMediaServer(settings, server), base)
  for (const url of [
    "http://media.example/track",
    "https://media.example:8443/track",
    "https://sub.media.example/track",
    "https://name@media.example/track"
  ]) {
    assert.equal(canCaptureMediaCredentials(settings, url), false)
  }
  for (const url of [
    "gopeed.example",
    "gopeed.example/other",
    "gopeed.example/downloads?key=1"
  ]) {
    assert.equal(trustedMediaServer(settings, { ...server, url }), undefined)
  }
  settings.mediaCredentials.enabled = false
  assert.equal(canCaptureMediaCredentials(settings, request.url), false)
})

test("secret request headers are not sent until the HTTPS server advertises scope support", async () => {
  const calls = []
  const { createScopedMediaTask } = load(async (url, options) => {
    calls.push([url, options])
    return ok({ browserMediaCredentials: 1 })
  })
  await createScopedMediaTask(base, "gopeed-api-token", request, () => creds)
  assert.deepEqual(
    calls.map(([url]) => url),
    [`${base}/api/v1/info`, `${base}/api/v1/tasks`]
  )
  for (const [, options] of calls) {
    assert.equal(options.redirect, "error")
    assert.equal(options.credentials, "omit")
    assert.equal(options.headers["X-Api-Token"], "gopeed-api-token")
    assert.ok(!options.headers.Cookie && !options.headers.Authorization)
  }
  assert.equal(calls[0][1].body, undefined)
  assert.deepEqual(JSON.parse(calls[1][1].body), {
    req: {
      ...request,
      extra: { ...request.extra, browserMediaCredentials: creds }
    }
  })
})

test("stock servers, unsafe endpoints, and revoked or mismatched consent fail closed", async () => {
  let advertised = false
  const calls = []
  const { createScopedMediaTask } = load(async (url) => {
    calls.push(url)
    return ok(
      advertised ? { browserMediaCredentials: 1 } : { version: "2.0.0" }
    )
  })
  const unsupported = (error) => error.kind === "unsupported"
  await assert.rejects(
    createScopedMediaTask(base, "", request, () => creds),
    unsupported
  )
  advertised = true
  await assert.rejects(
    createScopedMediaTask(base, "", request, () => undefined)
  )
  await assert.rejects(
    createScopedMediaTask(base, "", request, () => ({
      ...creds,
      url: "https://media.example/other"
    }))
  )
  await assert.rejects(
    createScopedMediaTask(
      base.replace("https:", "http:"),
      "",
      request,
      () => creds
    )
  )
  assert.deepEqual(calls, Array(3).fill(`${base}/api/v1/info`))
})

test("only captured Cookie and Authorization are accepted", () => {
  const { readMediaCredentials } = load()
  assert.deepEqual(
    structuredClone(
      readMediaCredentials(request.url, [
        { name: "cookie", value: creds.cookie },
        { name: "aUTHORIZATION", value: creds.authorization },
        { name: "Proxy-Authorization", value: "proxy-secret" }
      ])
    ),
    creds
  )
  assert.equal(
    readMediaCredentials(request.url, [
      { name: "Cookie", value: "sid=test\r\nBad: yes" },
      { name: "Authorization", value: "Bearer 1" },
      { name: "authorization", value: "Bearer 2" }
    ]),
    undefined
  )
})
