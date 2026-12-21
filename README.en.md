<div align="center">
  <img src="./assets/logo.png" alt="Aether Logo" width="96" height="96" />
  <h1>Aether</h1>
  <p><strong>Native Wallpaper Engine &amp; iOS Liquid Glass Visual Suite for Antigravity Desktop</strong></p>
  <p>
    Zero <code>app.asar</code> Patching · Zero Agent Token Cost · Steam Workshop Library · WebWallGL Live Scenes · Adaptive Dark/Light Liquid Glass · One-Click Hot Updates
  </p>
  <p>
    <a href="./README.md">简体中文文档</a> ·
    <a href="#download--cross-platform-deployment">Cross-Platform Setup</a> ·
    <a href="#current-limitations--known-gaps">Known Limitations</a> ·
    <a href="#credits--acknowledgements">Credits &amp; Thanks</a> ·
    <a href="./THIRD_PARTY_NOTICES.md">Third-Party Notices</a>
  </p>
</div>

---

## Screenshots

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
- **Native Steam Wallpaper Engine Library**: Discovers Steam `libraryfolders.vdf` (plus Windows Registry on Windows and standard Steam roots on macOS/Linux) for built-in projects, custom projects, Workshop (`431960`), and playlists — plus drag-and-drop custom MP4 / WebM / image uploads.
- **Complete Media & Live Rendering Pipeline**:
  - **Video**: HTTP `206 Partial Content` range streaming + on-demand FFmpeg FPS-cap transcoding (`Original` / `60fps` / `30fps`, `-movflags +faststart`) and automatic thumbnail extraction.
  - **Scene (WebWallGL)**: Served via an isolated loopback media origin with byte-progress dynamic timeout budgets, stall recovery, GPU frame capture, and a 4-tier automatic fallback chain (`Live WebGL → Embedded MP4 → GPU Frame → Preview`).
  - **Web**: Sandboxed loopback origin with Wallpaper Engine API shim injection, `crossorigin="anonymous"` rewriting, and persistent per-wallpaper `__we-storage`.
- **Adaptive Dark & Light Liquid Glass**:
  - Dark mode pairs open borderless typography with balanced scrim contrast; Light mode automatically switches to a luminous **pearl-white frosted veil** and light code chips so dark ink stays crisp even over dark-toned animated wallpapers.
  - Styles conversation view, home dashboard, sidebars, native Settings dialogs, and Context Viewer full-page views while automatically yielding to native browser holes (`[data-has-browser-hole="true"]`).
- **Fast Cold Boot & Minimal GPU Cost**: Non-blocking sidecar startup, signature-cached disk inventory, lazy-mounted control panel (`0` off-screen blurred cards when closed), and minimal active `backdrop-filter` compositor layers.
- **Power Saving & Auto-Rotation**: Pauses automatically on window hidden, blur, battery discharge, and native Windows Win32/DWM occlusion; rotates sequentially or via non-repeating shuffle across All, Favorites, custom groups, or Steam playlists.
- **Native Windows Audio Spectrum, Now Playing & Wallpaper Properties**: Stock `.NET 4.x csc.exe` compiled & SHA-256 cached C# helper providing **64-band WASAPI Loopback audio spectrum** (strictly gated; zero capture when off), **Windows GSMTC Now Playing / album artwork / playback controls**, and live editing of Wallpaper Engine `project.json` user properties.
- **Host Version Resilience & Online Hot-Updates**: Built-in host version detection, adaptive DOM compatibility guard (auto-heals newly introduced opaque full-viewport wrappers after future Antigravity updates), and verified GitHub Releases hot-updates (`~3s` live refresh with no restart).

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
- Add `--remote-debugging-port=0` to your Antigravity Desktop shortcut target:
  ```text
  "%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe" --remote-debugging-port=0
  ```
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

Transparency matters — here are the known limitations in `v1.1.0`:

1. **Windows-First Native Bridges**: System audio loopback spectrum (WASAPI), Now Playing (GSMTC), and Z-Order window occlusion (Win32/DWM) are currently implemented only for Windows. macOS (CoreAudio / MediaRemote / CGWindowList) and Linux (PipeWire/PulseAudio / MPRIS) bridges are not yet implemented and fall back cleanly without breaking wallpaper playback.
2. **Requires Loopback CDP Flag**: Because Aether strictly avoids patching `app.asar`, Antigravity Desktop must be launched with `--remote-debugging-port=0`.
3. **Complex Scene Shaders & `.exe` Application Wallpapers**: A small number of heavily customized Steam Workshop Scene wallpapers may exceed browser WebGL capabilities (handled gracefully via the 4-tier fallback chain). Application-type (`.exe`) wallpapers are intentionally skipped for security.
4. **Future Antigravity Major UI Refactors**: While the adaptive DOM compatibility guard automatically heals unknown full-screen opaque wrappers, drastic future Antigravity layout rewrites may still require selector updates via `npm run update`.
5. **GPU Overhead on 4K 60fps Media**: High-bitrate 4K/60fps videos or high-DPR WebGL scenes consume GPU decode/shader resources; laptop users should enable the 30fps FFmpeg cap and keep occlusion/battery auto-pause enabled.
6. **One-Click Updater Requires `tar`**: Relies on the OS `tar` binary (pre-installed on Windows 10/11, macOS, and standard Linux). On stripped environments, update via `git pull && npm run build && npm run install:plugin`.
7. **No Bundled Third-Party Wallpaper Media**: To keep the repository lightweight and copyright-clean, no copyrighted wallpaper files are bundled; users without Steam Wallpaper Engine can upload their own videos/images directly.

Issues and PRs are warmly welcomed!

---

## Credits & Acknowledgements

Released under the **[MIT License](./LICENSE)**. See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for complete preserved upstream notices.

- **[elysia395/dsh-wallpaper-engine](https://github.com/elysia395/dsh-wallpaper-engine)** (MIT License · `Copyright (c) 2026 elysia395`) — Huge thanks to **elysia395** for pioneering the architecture, Steam Workshop discovery model, WebWallGL fallback design, Web wallpaper shim protocol, and property/media-bridge concepts that inspired this independent Antigravity Desktop port.
- **[oneincase/webwallgl](https://github.com/oneincase/webwallgl)** (MIT License · `Copyright (c) 2026 oneincase`) — Thanks to **oneincase** for the MIT-licensed browser WebGL Wallpaper Engine scene renderer.
- **Antigravity Desktop Plugin Community** — Thanks to the community for zero-ASAR Sidecar + CDP practices and coexistence conventions with `antigravity2-cn`, `antigravity-context-viewer`, and `obsidian-prism`.

> **Disclaimer**: Aether is an independent open-source project and is not affiliated with or endorsed by Google LLC, Valve Corporation, or Wallpaper Engine.
