<div align="center">
  <img src="./assets/logo.png" alt="Aether Logo" width="104" height="104" />
  <h1>Aether</h1>
  <p><strong>Native Wallpaper Engine &amp; iOS Liquid Glass Visual Suite for Antigravity Desktop</strong></p>
  <p>
    <a href="https://github.com/KR77726/aether/releases"><img src="https://img.shields.io/badge/release-v1.2.0-38bdf8?style=flat-square" alt="Release v1.2.0" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-818cf8?style=flat-square" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D22.0.0-34d399?style=flat-square" alt="Node >= 22" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-6366f1?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Agent%20Token-0%20Cost-0ea5e9?style=flat-square" alt="Zero Agent Token Cost" />
  </p>
  <p>
    Zero <code>app.asar</code> Patching · Zero Agent Token Cost · Steam Workshop Library · WebWallGL Live Scenes · Liquid Glass UI · One-Click Hot Updates
  </p>
  <p>
    <a href="./README.md">简体中文文档</a> ·
    <a href="#screenshots">Screenshots</a> ·
    <a href="#download--cross-platform-deployment">Cross-Platform Setup</a> ·
    <a href="#current-limitations--known-gaps">Known Limitations</a> ·
    <a href="./THIRD_PARTY_NOTICES.md">Third-Party Notices</a>
  </p>
</div>

> [!IMPORTANT]
> **Credits & Upstream Attribution (Published with Original Author's Blessing)**
>
> - Huge thanks to **[elysia395/dsh-wallpaper-engine](https://github.com/elysia395/dsh-wallpaper-engine)** (MIT License · `Copyright (c) 2026 elysia395`)! Published with kind permission from **elysia395**, Aether brings the Steam Workshop discovery model, WebWallGL live fallback chain, sandboxed Web wallpaper shims, `project.json` property controls, and media-bridge architecture pioneered by `dsh-wallpaper-engine` to **Antigravity Desktop** through an independent zero-ASAR Sidecar implementation.
> - Powered by **[oneincase/webwallgl](https://github.com/oneincase/webwallgl)** (MIT License · `Copyright (c) 2026 oneincase`) for real-time browser WebGL rendering of Wallpaper Engine `.pkg` Scene wallpapers.
> - Thanks to the **Antigravity Desktop plugin community** for zero-ASAR Sidecar + CDP practices; Aether is built with clean coexistence for `antigravity2-cn`, `antigravity-context-viewer`, and `obsidian-prism`. Full preserved upstream notices are in [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).

---

## Screenshots

> [!NOTE]
> All screenshots below show **Dark Mode** captures. While **Light Mode** includes an adaptive pearl-frost readability scrim, its look across high-contrast or very dark animated wallpapers is still being refined and may feel less polished today — continuous Light Mode improvements are planned.
> Feedback, bug reports, and improvement ideas are warmly welcomed via [Issues](https://github.com/KR77726/aether/issues) and PRs!

### 1. Home Workbench · Full-Bleed Live Wallpaper & Liquid Glass Dashboard

![Aether Home Dynamic Wallpaper & Liquid Glass](./docs/screenshots/home-glass.png)

### 2. Aether Control Panel · Steam Wallpaper Engine Workshop Library Drawer

![Aether Control Panel & Wallpaper Library Drawer](./docs/screenshots/library-drawer.png)

### 3. Context Summary · Dynamic Frosted Glass Profile View (Zero Bleed-Through)

![Aether Dynamic Frosted Profile Summary](./docs/screenshots/profile-summary.png)

### 4. Native Settings Dialog · Seamless Liquid Glass Overlay

![Aether Liquid Glass Native Settings Modal](./docs/screenshots/settings-modal.png)

---

## Key Features

- **Zero-ASAR Sidecar + CDP Architecture**: Never patches `app.asar` and never kills or restarts `Antigravity.exe`. Survives Antigravity desktop updates cleanly and leaves zero DOM/CSS residue when disabled or unloaded.
- **Zero Agent Token Overhead**: Ships zero `skills/`, `rules/`, `agents/`, or `mcp_config.json`. All settings live locally on the host (`~/.antigravity-wallpaper-engine`) with zero context injection.
- **Native Steam Wallpaper Engine Library & Custom Folders**: Discovers Steam `libraryfolders.vdf` (plus Windows Registry on Windows and standard Steam roots on macOS/Linux) for built-in projects, custom projects, Workshop (`431960`), and playlists — plus an in-panel **Custom Wallpaper Folders** manager (supporting portable WE installs and any folder containing `project.json` wallpapers) and drag-and-drop custom MP4 / WebM / image uploads.
- **Complete Media & Live Rendering Pipeline**:
  - **Video**: HTTP `206 Partial Content` range streaming + on-demand FFmpeg FPS-cap transcoding (`Original` / `60fps` / `30fps`, `-movflags +faststart`) and automatic thumbnail extraction.
  - **Scene (WebWallGL)**: Served via an isolated loopback media origin with byte-progress dynamic timeout budgets, stall recovery, GPU frame capture, and a 4-tier automatic fallback chain (`Live WebGL → Embedded MP4 → GPU Frame → Preview`).
  - **Web**: Sandboxed loopback origin with Wallpaper Engine API shim injection, `crossorigin="anonymous"` rewriting, and persistent per-wallpaper `__we-storage`.
- **Adaptive Dark & Light Liquid Glass**:
  - Dark mode pairs open borderless typography with balanced scrim contrast; `v1.2.0` fixes the reading-column veil specificity and boosts Light mode pearl-frost contrast across Home, sidebars, Settings dialogs, and code blocks.
  - Fully supports **Antigravity v2.43.0+** inset side-panels (`[data-side-panel-body]`), maximized overlaid headers (`[data-split-overlaid="true"]`), native Settings dialogs, and `AGY-Context / Context Viewer v1.1.3` full-page views (`#ag-profile-home-page`, `#ag-context-insights-page`, `#ag-community-lounge-page`), while automatically yielding to native browser holes (`[data-has-browser-hole="true"]`).
- **Fast Cold Boot & Minimal GPU Cost**: Non-blocking sidecar startup, signature-cached disk inventory, lazy-mounted control panel (`0` off-screen blurred cards when closed), and minimal active `backdrop-filter` compositor layers.
- **Power Saving & Auto-Rotation**: Pauses automatically on window hidden, blur, battery discharge, and native Windows Win32/DWM occlusion; rotates sequentially or via non-repeating shuffle across All, Favorites, custom groups, or Steam playlists.
- **Native Windows Audio Spectrum, Now Playing & Wallpaper Properties**: Stock `.NET 4.x csc.exe` compiled & SHA-256 cached C# helper providing **64-band WASAPI Loopback audio spectrum** (strictly gated; zero capture when off), **Windows GSMTC Now Playing / album artwork / playback controls**, and live editing of Wallpaper Engine `project.json` user properties.
- **Host Version Resilience & Verified Online Hot-Updates**: Built-in host version detection, SPA-aware adaptive DOM compatibility guard (auto-heals newly introduced opaque full-viewport wrappers after future Antigravity updates), and SHA-256 verified GitHub Releases hot-updates (`~3s` live refresh with no restart).

---

## Download & Cross-Platform Deployment

### Prerequisites (All Platforms)

1. **Node.js `>= 22.0.0`** ([nodejs.org](https://nodejs.org/))
2. **Antigravity Desktop** launched with `--remote-debugging-port=0` (loopback-only CDP)
3. **FFmpeg (optional, recommended)** for FPS-cap transcoding (`60fps` / `30fps`) and video preview thumbnails

### Platform Feature Matrix

| Feature | Windows 10 / 11 | macOS (Apple Silicon / Intel) | Linux (X11 / Wayland) |
| --- | :---: | :---: | :---: |
| Zero-ASAR Sidecar + CDP Hot-Injection | ✅ Full | ✅ Supported | ✅ Supported |
| Local Uploads (MP4 / WebM / Images) | ✅ Full | ✅ Supported | ✅ Supported |
| WebWallGL Scene & Sandboxed Web Wallpapers | ✅ Full | ✅ Supported | ✅ Supported |
| Dark/Light Liquid Glass & Adaptive DOM Guard | ✅ Full | ✅ Supported | ✅ Supported |
| Steam Workshop `431960` Auto-Discovery | ✅ Registry + VDF | ⚠️ Manual / Custom Dir (`steamCustomDirs` / `AG_WE_STEAM_ROOT`) | ✅ Standard Steam / Flatpak Paths + Custom Dir |
| FFmpeg FPS-Cap Transcoding & Previews | ✅ Supported | ✅ Supported | ✅ Supported |
| Hidden / Blur / Battery Auto-Pause | ✅ Full | ✅ Supported | ✅ Supported |
| Native OS Window Z-Order Occlusion Pause | ✅ Win32 + DWM | ❌ Not yet (graceful fallback) | ❌ Not yet (graceful fallback) |
| System Audio Loopback 64-Band Spectrum | ✅ Native WASAPI | ❌ Not yet (graceful fallback) | ❌ Not yet (graceful fallback) |
| OS Now Playing & Media Controls | ✅ Native GSMTC | ❌ Not yet (graceful fallback) | ❌ Not yet (graceful fallback) |

### Windows 10 / 11 (Full Support)

```powershell
# 1. Clone repo (or download & extract a Release archive from GitHub Releases)
git clone https://github.com/KR77726/aether.git
cd aether

# 2. Install dependency (webwallgl), build client bundle, and install plugin
npm install
npm run build
npm run install:plugin

# Optional: install FFmpeg for FPS-cap transcoding & thumbnails
winget install Gyan.FFmpeg
```
- On Windows, `npm run install:plugin` automatically checks and appends `--remote-debugging-port=0` to Desktop / Start Menu `Antigravity.lnk` shortcuts safely (opt out via `--no-patch-shortcuts`; never patches `app.asar` or restarts Antigravity). If added for the first time, it takes effect the next time you reopen Antigravity.
- Open `customization://aether` in Antigravity Desktop and enable **Aether**.

### macOS (Apple Silicon / Intel)

```bash
git clone https://github.com/KR77726/aether.git
cd aether
npm install
npm run build
npm run install:plugin

# Optional: install FFmpeg
brew install ffmpeg

# Launch Antigravity with loopback CDP enabled
open -a "Antigravity" --args --remote-debugging-port=0
```
- Enable `customization://aether`. Use drag-and-drop uploads or point `AG_WE_STEAM_ROOT` / `steamCustomDirs` to a synced Wallpaper Engine Workshop `431960` folder.

### Linux

```bash
git clone https://github.com/KR77726/aether.git
cd aether
npm install
npm run build
npm run install:plugin

# Optional: install FFmpeg (Debian/Ubuntu or Arch)
sudo apt install ffmpeg   # or: sudo pacman -S ffmpeg

# Launch Antigravity with loopback CDP enabled (or add flag to your .desktop Exec line)
antigravity --remote-debugging-port=0
```
- Enable `customization://aether`. Steam Linux Workshop directories (`~/.local/share/Steam`, `~/.steam/steam`, Flatpak Steam) are probed automatically.

---

## Shortcuts, Updating & Uninstalling

- `Alt + Shift + W` (or titlebar button): Toggle the Aether control panel
- `Alt + Shift + P` (or right-click titlebar button): Toggle Peek / Admire Wallpaper mode
- `Esc`: Close control panel
- **Update**: Click **System → Check Online Update / One-Click Hot Update** in the panel, or run `npm run update` (`npm run update:check`).
- **Diagnostics / Clean Unload**:
  ```bash
  node sidecars/daemon/main.mjs --check
  node sidecars/daemon/main.mjs --teardown
  ```
- **Uninstall**: Disable Aether in Antigravity Plugins Manager and delete `~/.gemini/config/plugins/aether` (optionally delete `~/.antigravity-wallpaper-engine` to remove settings/uploads).

---

## Current Limitations & Known Gaps

Transparency matters — here are the known limitations in `v1.2.0`:

1. **Light Mode Polish Still Evolving**: Dark Mode remains the primary, most polished experience. While `v1.2.0` fixed the Light Mode reading veil and strengthened text/card contrast, harmony over very dark or highly saturated animated wallpapers will continue to be refined.
2. **Windows-First Native Bridges**: System audio loopback spectrum (WASAPI), Now Playing (GSMTC), and Z-Order window occlusion (Win32/DWM) are currently implemented only for Windows. macOS (CoreAudio / MediaRemote / CGWindowList) and Linux (PipeWire/PulseAudio / MPRIS) bridges are not yet implemented and fall back cleanly without breaking wallpaper playback.
3. **Requires Loopback CDP Flag**: Because Aether strictly avoids patching `app.asar`, Antigravity Desktop must be launched with `--remote-debugging-port=0`.
4. **Complex Scene Shaders & `.exe` Application Wallpapers**: A small number of heavily customized Steam Workshop Scene wallpapers may exceed browser WebGL capabilities (handled gracefully via the 4-tier fallback chain). Application-type (`.exe`) wallpapers are intentionally skipped for security.
5. **Future Antigravity Major UI Refactors**: While the adaptive DOM compatibility guard automatically heals unknown full-screen opaque wrappers, drastic future Antigravity layout rewrites may still require selector updates via `npm run update`.
6. **GPU Overhead on 4K 60fps Media**: High-bitrate 4K/60fps videos or high-DPR WebGL scenes consume GPU decode/shader resources; laptop users should enable the 30fps FFmpeg cap and keep occlusion/battery auto-pause enabled.
7. **One-Click Updater Requires `tar`**: Relies on the OS `tar` binary (pre-installed on Windows 10/11, macOS, and standard Linux). On stripped environments, update via `git pull && npm run build && npm run install:plugin`.
8. **No Bundled Third-Party Wallpaper Media**: To keep the repository lightweight and copyright-clean, no copyrighted wallpaper files are bundled; users without Steam Wallpaper Engine can upload their own videos/images directly.

Issues, feedback, and PRs are warmly welcomed!

---

## License & Disclaimer

Released under the **[MIT License](./LICENSE)**. See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for complete preserved upstream copyright notices.

> **Disclaimer**: Aether is an independent open-source project and is not affiliated with or endorsed by Google LLC, Valve Corporation, or Wallpaper Engine.
