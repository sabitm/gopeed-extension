import { readFileSync, writeFileSync } from "node:fs"

const path = new URL(
  "../build/chrome-mv3-android/manifest.json",
  import.meta.url
)
const manifest = JSON.parse(readFileSync(path, "utf8"))
for (const key of ["permissions", "optional_permissions"]) {
  if (Array.isArray(manifest[key])) {
    manifest[key] = manifest[key].filter((name) => name !== "nativeMessaging")
  }
}
writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n")
