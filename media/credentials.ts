import type { Request } from "@gopeed/types"

import type { Settings } from "~options/types"
import type { Server } from "~types"

export interface MediaCredentials {
  url: string
  cookie?: string
  authorization?: string
}

const MAX_VALUE_LENGTH = 8192
export const CREDENTIAL_TTL = 5 * 60 * 1000

function httpsUrl(raw: string): URL | undefined {
  try {
    if (!/^https:\/\//i.test(raw) || /[\u0000-\u0020\u007f\\]/.test(raw)) return
    const url = new URL(raw)
    if (url.hostname && !url.username && !url.password && !url.hash) return url
  } catch {
    return
  }
}

function serverBase(raw: string): string | undefined {
  const url = httpsUrl(raw)
  if (url && !url.search)
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`
}

function listed(
  list: string,
  normalize: (entry: string) => string | undefined,
  value: string
): boolean {
  return (
    typeof list === "string" &&
    list.split("\n").some((entry) => normalize(entry.trim()) === value)
  )
}

export function trustedMediaServer(
  settings: Settings,
  server: Server
): string | undefined {
  if (!settings.remote.enabled || settings.mediaCredentials?.enabled !== true)
    return
  const base = serverBase(`${server.protocol}://${server.url}`)
  if (base && listed(settings.mediaCredentials.servers, serverBase, base))
    return base
}

export function canCaptureMediaCredentials(
  settings: Settings,
  url: string
): boolean {
  const source = httpsUrl(url)
  if (
    !source ||
    !settings.mediaGrabber ||
    settings.mediaCredentials?.enabled !== true
  )
    return false
  return (
    listed(
      settings.mediaCredentials.origins,
      (entry) => {
        const origin = httpsUrl(entry)
        if (origin?.pathname === "/" && !origin.search) return origin.origin
      },
      source.origin
    ) &&
    settings.remote.servers.some((server) =>
      trustedMediaServer(settings, server)
    )
  )
}

export function readMediaCredentials(
  url: string,
  fields?: chrome.webRequest.HttpHeader[]
): MediaCredentials | undefined {
  function value(name: string) {
    const values = fields?.filter((item) => item.name.toLowerCase() === name)
    const text = values?.length === 1 ? values[0].value : undefined
    if (
      text &&
      text.length <= MAX_VALUE_LENGTH &&
      !/[\u0000-\u001f\u007f]/.test(text) &&
      text.trim()
    )
      return text
  }
  const cookie = value("cookie")
  const authorization = value("authorization")
  if (cookie || authorization) return { url, cookie, authorization }
}

export class ScopedMediaError extends Error {
  constructor(readonly kind: "unsupported" | "failed") {
    super("Scoped media task was not accepted")
  }
}

export async function createScopedMediaTask(
  base: string,
  apiToken: string | undefined,
  req: Request,
  authorize: () => MediaCredentials | undefined
): Promise<void> {
  const endpoint = serverBase(base)
  if (!endpoint) throw new ScopedMediaError("failed")

  const headers = {
    ...(apiToken ? { "X-Api-Token": apiToken } : {}),
    "Content-Type": "application/json"
  }
  const options = {
    headers,
    redirect: "error",
    credentials: "omit",
    cache: "no-store"
  } as const
  try {
    const info = await fetch(`${endpoint}/api/v1/info`, {
      ...options,
      signal: AbortSignal.timeout(5000)
    })
    if (!info.ok) throw new ScopedMediaError("unsupported")
    const result = await info.json()
    if (result?.code !== 0 || result.data?.browserMediaCredentials !== 1) {
      throw new ScopedMediaError("unsupported")
    }

    const browserMediaCredentials = authorize()
    if (browserMediaCredentials?.url !== req.url)
      throw new ScopedMediaError("failed")
    // This is not part of extra.header. Unpatched Gopeed must never replay it.
    const response = await fetch(`${endpoint}/api/v1/tasks`, {
      ...options,
      method: "POST",
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        req: { ...req, extra: { ...req.extra, browserMediaCredentials } }
      })
    })
    if (!response.ok || (await response.json())?.code !== 0)
      throw new ScopedMediaError("failed")
  } catch (error) {
    // Do not expose request details or a server error body that could echo credentials.
    throw error instanceof ScopedMediaError
      ? error
      : new ScopedMediaError("failed")
  }
}
