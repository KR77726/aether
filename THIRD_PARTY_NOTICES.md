# Third-Party Open Source Notices & Attributions

> **Non-Affiliation & Trademark Disclaimer**
>
> **Aether** is an independent open-source plugin for Antigravity Desktop and is **not affiliated with, sponsored by, or endorsed by Google LLC, Valve Corporation, or Wallpaper Engine (Kristjan Skutta)**.
> "Antigravity", "Google", "Steam", and "Wallpaper Engine" are trademarks or product names of their respective owners, referenced solely to describe compatibility.

---

## 1. Upstream Open-Source Projects & Dependencies

Aether is licensed under the **MIT License** ([`LICENSE`](./LICENSE)). It integrates and credits the following MIT-licensed open-source projects, with their original copyright notices and license permissions preserved in full below:

### 1.1 `oneincase/webwallgl` (Runtime Dependency — MIT License)
- **Repository**: <https://github.com/oneincase/webwallgl>
- **Copyright**: `Copyright (c) 2026 oneincase <462534624@qq.com>`
- **License**: MIT License
- **Usage**: Installed as a standard npm dependency (`webwallgl`) and served via Aether's isolated loopback media origin to render Wallpaper Engine `.pkg` Scene wallpapers in WebGL.

### 1.2 `elysia395/dsh-wallpaper-engine` (Architectural Inspiration & Protocol Reference — MIT License)
- **Repository**: <https://github.com/elysia395/dsh-wallpaper-engine>
- **Copyright**: `Copyright (c) 2026 elysia395`
- **License**: MIT License (published with original author `elysia395`'s kind permission)
- **Scope & Attribution**: Aether was inspired by the feature design and Wallpaper Engine integration model pioneered by `dsh-wallpaper-engine` (Steam Workshop scanning, WebWallGL Scene live fallback chain, sandboxed Web wallpaper API shims, `project.json` user property schemas, and media-bridge audio/Now Playing concepts). Aether is an independent Antigravity Desktop implementation built on Antigravity's official zero-ASAR Sidecar + CDP architecture, a native Windows C# WASAPI/GSMTC/DWM helper, and an Antigravity Liquid Glass & adaptive DOM compatibility engine.

---

## 2. Preserved MIT License Text for Third-Party Notices

```text
MIT License

Copyright (c) 2026 oneincase <462534624@qq.com> (webwallgl)
Copyright (c) 2026 elysia395 (dsh-wallpaper-engine)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
