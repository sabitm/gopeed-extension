const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")

const classifyPath = path.join(__dirname, "..", "media", "classify.ts")

function loadClassify() {
  try {
    return require(classifyPath)
  } catch (directError) {
    let ts
    try {
      ts = require("typescript")
    } catch {
      throw directError
    }
    const output = ts.transpileModule(fs.readFileSync(classifyPath, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ESNext,
        esModuleInterop: true
      }
    }).outputText
    const loaded = { exports: {} }
    const run = new Function(
      "exports",
      "module",
      "require",
      "__filename",
      "__dirname",
      output
    )
    run(
      loaded.exports,
      loaded,
      require,
      classifyPath,
      path.dirname(classifyPath)
    )
    return loaded.exports
  }
}

const { normalizeMediaUrl, classifyMedia } = loadClassify()

const details = (overrides = {}) => ({
  url: "https://cdn.example/clip.mp4",
  contentType: "video/mp4",
  statusCode: 200,
  method: "GET",
  ...overrides
})

test("normalizeMediaUrl accepts safe HTTP(S) URLs and keeps meaningful parts", () => {
  assert.equal(
    normalizeMediaUrl(
      "  HTTPS://Example.COM:443/media/My%20Clip.mp4?id=42&token=a%2Fb#t=10  "
    ),
    "https://example.com/media/My%20Clip.mp4?id=42&token=a%2Fb"
  )
  assert.equal(
    normalizeMediaUrl("http://example.com:8080/a/video.webm"),
    "http://example.com:8080/a/video.webm"
  )
  assert.equal(
    normalizeMediaUrl("https://cdn.example/video.mp4#player"),
    "https://cdn.example/video.mp4"
  )
  assert.equal(
    normalizeMediaUrl("https://cdn.example/@user/video.mp4"),
    "https://cdn.example/@user/video.mp4"
  )
})

test("normalizeMediaUrl rejects unsafe, relative and credential-bearing URLs", () => {
  const rejected = [
    "",
    "   ",
    "/relative/video.mp4",
    "//cdn.example/video.mp4",
    "ftp://cdn.example/video.mp4",
    "file:///tmp/video.mp4",
    "blob:https://cdn.example/1234",
    "data:video/mp4;base64,AAAA",
    "javascript:alert(1)",
    "https://user:pass@cdn.example/video.mp4",
    "https://user@cdn.example/video.mp4",
    "https://:pass@cdn.example/video.mp4",
    "https://cdn.example/a\nb.mp4",
    "http://"
  ]
  for (const raw of rejected) {
    assert.equal(normalizeMediaUrl(raw), undefined, raw)
  }
})

test("HLS is detected by MIME or pathname, and only pathname .m3u8 is downloadable", () => {
  const byPath = classifyMedia(
    details({
      url: "https://cdn.example/live/master.M3U8?token=abc",
      contentType: "application/octet-stream"
    })
  )
  assert.equal(byPath.kind, "hls")
  assert.equal(byPath.downloadable, true)

  const byMime = classifyMedia(
    details({
      url: "https://cdn.example/playlist?id=42",
      contentType: "application/vnd.apple.mpegurl; charset=utf-8"
    })
  )
  assert.equal(byMime.kind, "hls")
  assert.equal(byMime.downloadable, false)

  const byDisposition = classifyMedia(
    details({
      url: "https://cdn.example/download?id=42",
      contentType: "application/octet-stream",
      contentDisposition: 'attachment; filename="playlist.m3u8"'
    })
  )
  assert.equal(byDisposition.kind, "hls")
  assert.equal(byDisposition.downloadable, false)

  const mimeWinsOverDirectExtension = classifyMedia(
    details({
      url: "https://cdn.example/playlist.mp4",
      contentType: "application/x-mpegURL"
    })
  )
  assert.equal(mimeWinsOverDirectExtension.kind, "hls")
  assert.equal(mimeWinsOverDirectExtension.downloadable, false)
})

test("DASH is detected but never downloadable", () => {
  const byMime = classifyMedia(
    details({
      url: "https://cdn.example/manifest?id=7",
      contentType: "application/dash+xml"
    })
  )
  assert.equal(byMime.kind, "dash")
  assert.equal(byMime.downloadable, false)

  const byPath = classifyMedia(
    details({
      url: "https://cdn.example/stream.mpd?token=1",
      contentType: "application/octet-stream"
    })
  )
  assert.equal(byPath.kind, "dash")
  assert.equal(byPath.downloadable, false)

  const xmlPath = classifyMedia(
    details({
      url: "https://cdn.example/stream.mpd",
      contentType: "application/xml"
    })
  )
  assert.equal(xmlPath.kind, "dash")
  assert.equal(xmlPath.downloadable, false)
})

test("direct media is detected from MIME, generic MIME plus extension, or disposition", () => {
  const video = classifyMedia(details({ url: "https://cdn.example/stream" }))
  assert.equal(video.kind, "video")
  assert.equal(video.downloadable, true)
  assert.equal(video.name, "stream")

  const audio = classifyMedia(
    details({
      url: "https://cdn.example/audio?id=9",
      contentType: "audio/mpeg"
    })
  )
  assert.equal(audio.kind, "audio")

  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/media/Movie.WEBM",
        contentType: "application/octet-stream"
      })
    ).kind,
    "video"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/media/Episode.M4A?token=1",
        contentType: ""
      })
    ).kind,
    "audio"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/media/track.ogg",
        contentType: "text/plain"
      })
    ).kind,
    "audio"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/media/movie.ogv",
        contentType: "application/ogg"
      })
    ).kind,
    "video"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/download?id=1",
        contentType: "application/octet-stream",
        contentDisposition: 'attachment; filename="movie.mp4"'
      })
    ).kind,
    "video"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/real-video.mp4",
        contentType: "application/octet-stream",
        contentDisposition: 'attachment; filename="download.bin"'
      })
    ).kind,
    "video"
  )
  assert.equal(classifyMedia(details({ method: " get " })).kind, "video")
})

test("m4a and m4v stay normal files, not segments", () => {
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/music/episode.m4a",
        contentType: "application/octet-stream"
      })
    ).kind,
    "audio"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/movies/clip.m4v",
        contentType: "application/octet-stream"
      })
    ).kind,
    "video"
  )
})

test("clear non-media responses are rejected even when the URL looks like media", () => {
  const rejected = [
    { url: "https://cdn.example/page.mp4", contentType: "text/html" },
    { url: "https://cdn.example/photo.mp4", contentType: "image/png" },
    { url: "https://cdn.example/data.mp4", contentType: "application/json" },
    {
      url: "https://cdn.example/app.mp4",
      contentType: "application/javascript"
    },
    { url: "https://cdn.example/archive.mp4", contentType: "application/zip" },
    { url: "https://cdn.example/live.m3u8", contentType: "text/html" },
    { url: "https://cdn.example/stream.mpd", contentType: "text/html" },
    {
      url: "https://cdn.example/photo.mp4",
      contentType: "",
      resourceType: "image"
    }
  ]
  for (const item of rejected) {
    assert.equal(classifyMedia(details(item)), undefined, item.url)
  }

  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/article?file=movie.mp4",
        contentType: "text/html"
      })
    ),
    undefined
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/download?file=movie.mp4",
        contentType: "application/octet-stream"
      })
    ),
    undefined
  )
})

test("status, method, protocol and ignored hosts are checked", () => {
  assert.equal(classifyMedia(details({ statusCode: 404 })), undefined)
  assert.equal(classifyMedia(details({ statusCode: 302 })), undefined)
  assert.equal(classifyMedia(details({ statusCode: 204 })), undefined)
  assert.equal(classifyMedia(details({ method: "POST" })), undefined)
  assert.equal(classifyMedia(details({ method: "HEAD" })), undefined)
  assert.equal(
    classifyMedia(details({ url: "blob:https://cdn.example/1234" })),
    undefined
  )
  assert.equal(
    classifyMedia(details({ url: "data:video/mp4;base64,AAAA" })),
    undefined
  )
  assert.equal(
    classifyMedia(details({ url: "https://user:pass@cdn.example/clip.mp4" })),
    undefined
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://rr1---sn-abc.googlevideo.com/videoplayback?itag=22"
      })
    ),
    undefined
  )
})

test("segments, init files and chunk URLs are ignored without hiding normal files", () => {
  const segments = [
    ["https://cdn.example/hls/seg-12.ts", "video/mp2t"],
    ["https://cdn.example/hls/chunk-3.m4s", "video/mp4"],
    ["https://cdn.example/hls/chunk-4.cmfv", "video/mp4"],
    ["https://cdn.example/hls/init.mp4", "video/mp4"],
    ["https://cdn.example/hls/segment_00001", "video/mp4"],
    ["https://cdn.example/video/chunk/7", "video/mp4"],
    ["https://cdn.example/video/segment/8", "video/mp4"],
    ["https://cdn.example/media/seg-7.mp4", "video/mp4"],
    ["https://cdn.example/media/fragment_2.webm", "video/mp4"],
    ["https://cdn.example/download?id=1&segment=4", "video/mp4"]
  ]
  for (const [url, contentType] of segments) {
    assert.equal(classifyMedia(details({ url, contentType })), undefined, url)
  }

  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/download?id=1",
        contentType: "video/mp4",
        contentDisposition: 'attachment; filename="seg-2.m4s"'
      })
    ),
    undefined
  )

  assert.notEqual(
    classifyMedia(
      details({
        url: "https://cdn.example/media/segmentary-7.mp4",
        contentType: "video/mp4"
      })
    ),
    undefined
  )
  assert.notEqual(
    classifyMedia(
      details({
        url: "https://cdn.example/media/clip.mp4?chunk=2",
        contentType: "video/mp4"
      })
    ),
    undefined
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/hls/chunk-1.m3u8",
        contentType: "application/octet-stream"
      })
    ).kind,
    "hls"
  )
})

test("206 size comes from Content-Range, not the partial Content-Length", () => {
  const ranged = classifyMedia(
    details({
      statusCode: 206,
      contentLength: "1024",
      contentRange: "bytes 0-1023/1048576"
    })
  )
  assert.equal(ranged.size, 1048576)

  const partialOnly = classifyMedia(
    details({ statusCode: 206, contentLength: "1024" })
  )
  assert.notEqual(partialOnly, undefined)
  assert.equal("size" in partialOnly, false)

  const wildcard = classifyMedia(
    details({
      statusCode: 206,
      contentLength: "10",
      contentRange: "bytes 0-9/*"
    })
  )
  assert.equal("size" in wildcard, false)

  const complete = classifyMedia(
    details({ statusCode: 200, contentLength: " 5242880 " })
  )
  assert.equal(complete.size, 5242880)

  const unknown = classifyMedia(details())
  assert.equal("size" in unknown, false)
})

test("tiny known media is dropped, unknown sizes and manifests are kept", () => {
  assert.equal(classifyMedia(details({ contentLength: "1024" })), undefined)
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/song.mp3",
        contentType: "audio/mpeg",
        contentLength: "1024"
      })
    ),
    undefined
  )
  assert.equal(classifyMedia(details({ contentLength: "0" })), undefined)
  assert.equal(
    classifyMedia(details({ contentLength: String(64 * 1024) })).size,
    64 * 1024
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/song.mp3",
        contentType: "audio/mpeg",
        contentLength: String(40 * 1024)
      })
    ).size,
    40 * 1024
  )
  assert.notEqual(classifyMedia(details()), undefined)

  const tinyManifest = classifyMedia(
    details({
      url: "https://cdn.example/master.m3u8",
      contentType: "application/vnd.apple.mpegurl",
      contentLength: "100"
    })
  )
  assert.notEqual(tinyManifest, undefined)
  assert.equal("size" in tinyManifest, false)
})

test("names prefer Content-Disposition, decode safely and never contain paths", () => {
  const plain = classifyMedia(
    details({
      url: "https://cdn.example/fallback.mp4",
      contentDisposition: 'attachment; filename="My Movie.mp4"'
    })
  )
  assert.equal(plain.name, "My Movie.mp4")

  const extended = classifyMedia(
    details({
      url: "https://cdn.example/fallback.mp4",
      contentDisposition:
        "attachment; filename=\"fallback.mp4\"; filename*=UTF-8''%E2%82%AC%20clip.mp4"
    })
  )
  assert.equal(extended.name, "€ clip.mp4")

  assert.equal(
    classifyMedia(
      details({
        contentDisposition: 'attachment; filename="../../etc/passwd.mp4"'
      })
    ).name,
    "passwd.mp4"
  )
  assert.equal(
    classifyMedia(
      details({
        contentDisposition: 'attachment; filename="C:\\\\fakepath\\\\evil.mp4"'
      })
    ).name,
    "evil.mp4"
  )
  assert.equal(
    classifyMedia(
      details({
        contentDisposition: 'attachment; filename="a<b>c|d?.mp4"'
      })
    ).name,
    "a_b_c_d_.mp4"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/clip.mp4",
        contentDisposition: 'attachment; filename=".."'
      })
    ).name,
    "clip.mp4"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/My%20Clip.mp4",
        contentType: "application/octet-stream"
      })
    ).name,
    "My Clip.mp4"
  )

  const longName = classifyMedia(
    details({
      contentDisposition: `attachment; filename="${"a".repeat(180)}.mp4"`
    })
  )
  assert.ok(longName.name.length <= 120)
  assert.ok(longName.name.endsWith(".mp4"))
})

test("names and URLs are safe and manifests get readable fallbacks", () => {
  const fragment = classifyMedia(
    details({ url: "https://cdn.example/clip.mp4#t=30" })
  )
  assert.equal(fragment.url, "https://cdn.example/clip.mp4")

  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/",
        contentType: "application/vnd.apple.mpegurl"
      })
    ).name,
    "HLS stream"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/",
        contentType: "application/dash+xml"
      })
    ).name,
    "DASH stream"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/",
        contentType: "video/mp4"
      })
    ).name,
    "video"
  )
  assert.equal(
    classifyMedia(
      details({
        url: "https://cdn.example/",
        contentType: "audio/mpeg"
      })
    ).name,
    "audio"
  )
})
