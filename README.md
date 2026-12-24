[![Release](https://img.shields.io/github/release/GopeedLab/browser-extension.svg)](https://github.com/GopeedLab/browser-extension/releases)
[![Donate](https://img.shields.io/badge/%24-donate-ff69b4.svg)](https://docs.gopeed.com/donate.html)
[![Discord](https://img.shields.io/discord/1037992631881449472?label=Discord&logo=discord&style=social)](https://discord.gg/ZUJqJrwCGB)

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/R6R6IJGN6)

[English](/README.md) | [中文](/README_zh-CN.md)

## Install

[<img src="/_docs/img/store/chrome-web-store.svg" title="Chrome Web Store" alt="Chrome Web Store"  height="50" />](https://chromewebstore.google.com/detail/gopeed/mijpgljlfcapndmchhjffkpckknofcnd) [<img src="/_docs/img/store/microsoft-store.svg" title="Edge Store" alt="Edge Store" height="50">](https://microsoftedge.microsoft.com/addons/detail/dkajnckekendchdleoaenoophcobooce) [<img src="/_docs/img/store/firefox-add-ons.svg" title="Firefox Add-ons" alt="Firefox Add-ons" height="50" />](https://addons.mozilla.org/firefox/addon/gopeed-extension)

> **Note**: Please make sure gopeed version >= 1.6.8

## Features

- 🔽 Instead of browser download manager
- 🖱️ Right-click menu download
- Detect video, audio, and stream URLs with the media grabber
- 🚀 Quick access to remote servers
- ⚙️ Support multiple downloader configurations
- 📦 More..

## Usage

Basicly, this extension is **ready to use**, you don't need to do any settings, just make sure you have installed `Gopeed`.

### Media grabber

Play media on a page, then hover over the player and select **Download with Gopeed**. The toolbar popup also lists media detected in the current tab, including embedded frames. Select **Copy URL** to use a link elsewhere.

- Direct HTTP(S) audio and video use your configured Gopeed desktop app or remote server.
- On-demand HLS links ending in `.m3u8` require [Gopeed 2.0 or newer](https://github.com/GopeedLab/gopeed/releases/tag/v2.0.0). For HLS links without that suffix, enable Remote Download and use a Gopeed server that advertises `hlsProtocolHint: 1` in `/api/v1/info`. Those links remain copy-only with older servers or in local mode. DASH (`.mpd`) is copy-only. The grabber does not merge separate tracks, download live streams, or bypass DRM.
- Detection is passive. The grabber does not refetch manifests. Links may contain session tokens or expire, so share copied links with care.
- A direct URL can return `403 Forbidden` outside the player. Gopeed receives the observed `Referer`, `Origin`, `User-Agent`, and `Accept-Language` headers when available, but uses its own network connection. If Gopeed still fails, use the player's **Save video as** action in the browser when available.
- Under **Settings > Download Settings**, turn off **Media grabber** to stop detection and hide both controls. Domain exclusions also apply. The grabber is independent of automatic download capture.

The media grabber adapts per-tab request detection and player controls from [Prism](https://github.com/FortoGraphy/prism-download-manager) and [Hydra](https://github.com/ja7ad/hydra).

### Remote Download

The extension supports pushing tasks to the `Gopeed server` for downloading. If you have deployed the `web` or `docker` version, you can configure the remote download server through the extension.

![](/_docs//img/tutorial/en_api.png)

> **Tip**: You can also [enable](https://docs.gopeed.com/dev-api.html#enable-api) Gopeed's TCP protocol as a remote download server, which is suitable for cases where the browser extension does not automatically take over the download, such as the `Linux` version, which is unlikely to be automatically taken over for downloading.

### Desktop Chrome: native host not found

If Gopeed runs on another device, enable **Remote Download** and select that server. A local native host is not needed in remote mode.

If you want to use a local Gopeed app, install and start Gopeed on the same computer as Chrome. The app must register the `com.gopeed.gopeed` native host for Chrome. For an unpacked build, copy the extension ID from `chrome://extensions`, then start Gopeed with `GOPEED_DEBUG_EXTENSION_IDS` set to that ID so it can register the unpacked extension.

### Cromite on Android (experimental)

Use `chrome-mv3-android.zip` from [GitHub Releases](https://github.com/sabitm/gopeed-extension/releases) instead of the desktop Chromium ZIP. To build it locally, run `pnpm run build:android`. This package does not request desktop native messaging.

1. Enable experimental extension support in Cromite if it is off.
2. Extract the Android ZIP and select its folder with **Load unpacked**.
3. Configure a Gopeed server that your phone can reach, then enable **Remote Download**. Use the server's address, not `localhost` if Gopeed runs on another device.
4. Open the extension popup after playing media. Tap a player to try the in-page button on a touch screen.

This build cannot launch the local Gopeed app. Media detection depends on the extension APIs in your Cromite version.

#### Forward media credentials

The switch under **Settings > Download Settings** is off by default. Enable it only for Gopeed servers you trust. These servers may retain cookies or authorization headers with a task.

1. Apply [`server/gopeed-v2.0.0-media-credentials.patch`](server/gopeed-v2.0.0-media-credentials.patch) to a Gopeed `v2.0.0` source checkout with `git apply /path/to/server/gopeed-v2.0.0-media-credentials.patch`. Rebuild and deploy Gopeed with HTTPS. The patched `/api/v1/info` response includes `data.browserMediaCredentials: 1`.
2. Enable **Remote Download**. Turn on **Forward media credentials**, then enter the exact HTTPS media origins and configured Gopeed server addresses, one per line in each list. Use the origin of the media URL, not the player page if they differ.
3. Reload the player page and start playback. Click **Download** in the grabber within five minutes of the media request.

The grabber uses only `Cookie` and `Authorization` values exposed by the browser for that request. It keeps them in memory and does not send them to unpatched servers. Authorization might not be visible in some browsers. Credentials are not forwarded for HLS, ordinary automatic capture, or local Gopeed tasks. The patched server sends credentials only to the exact HTTPS media URL and rejects redirects for these tasks.

## Build

```bash
pnpm install
pnpm run build
```
