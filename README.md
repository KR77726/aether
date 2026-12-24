<div align="center">
  <img src="./assets/logo.png" alt="Aether Logo" width="104" height="104" />
  <h1>Aether</h1>
  <p><strong>面向 Antigravity Desktop 的原生动态壁纸引擎与 iOS 液态玻璃视觉套件</strong></p>
  <p>
    <a href="https://github.com/KR77726/aether/releases"><img src="https://img.shields.io/badge/release-v1.2.0-38bdf8?style=flat-square" alt="Release v1.2.0" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-818cf8?style=flat-square" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D22.0.0-34d399?style=flat-square" alt="Node >= 22" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-6366f1?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Agent%20Token-0%20Cost-0ea5e9?style=flat-square" alt="Zero Agent Token Cost" />
  </p>
  <p>
    零 <code>app.asar</code> 修改 · 零 Agent Token 开销 · Steam Wallpaper Engine 原生库 · WebWallGL 实时场景 · 液态玻璃界面 · 在线无感热更新
  </p>
  <p>
    <a href="./README.en.md">English Documentation</a> ·
    <a href="#效果预览">效果预览</a> ·
    <a href="#快速下载与多平台部署指南">多平台部署指南</a> ·
    <a href="#当前不足与已知限制">当前不足与已知限制</a> ·
    <a href="./THIRD_PARTY_NOTICES.md">第三方开源声明</a>
  </p>
</div>

> [!IMPORTANT]
> **特别致谢与开源来源说明（已获原作者许可）**
>
> - 由衷感谢 **[elysia395/dsh-wallpaper-engine](https://github.com/elysia395/dsh-wallpaper-engine)**（MIT License · `Copyright (c) 2026 elysia395`）！本项目在获得原作者 **elysia395** 许可后，以其开创的 Steam 创意工坊壁纸解析、WebWallGL 动态超时与四级降级链、Web 壁纸沙箱 Shim、`project.json` 属性表单与媒体桥接理念为蓝图，面向 **Antigravity Desktop** 进行了独立原生移植与零 ASAR 架构重构。
> - 由衷感谢 **[oneincase/webwallgl](https://github.com/oneincase/webwallgl)**（MIT License · `Copyright (c) 2026 oneincase`）提供浏览器端 WebGL Scene 场景壁纸核心渲染引擎。
> - 同时致谢 **Antigravity 开源社区** 在零 ASAR Sidecar + CDP 注入生态上的探索，Aether 已原生做好与 `antigravity2-cn`、`antigravity-context-viewer`、`obsidian-prism` 等社区插件的命名空间隔离与视觉共存适配。完整第三方版权与协议文本见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。

---

## 效果预览

> [!NOTE]
> 以下展示均为 **深色模式（Dark Mode）** 实拍效果。**浅色模式（Light Mode）** 虽然已内置珠光白柔雾自适应机制，但在部分明暗反差较大的动态壁纸下观感可能仍不尽如人意，后续会持续优化打磨。
> 本项目刚刚开源，肯定还有不少不完善的地方，非常欢迎各位大佬提 [Issue](https://github.com/KR77726/aether/issues) 或 PR 指正、交流改进思路！

### 1. 主界面 · 全屏动态壁纸 + 液态玻璃统计卡片

![Aether Home Dynamic Wallpaper & Liquid Glass](./docs/screenshots/home-glass.png)

### 2. Aether 控制面板 · Steam Wallpaper Engine 创意工坊壁纸库抽屉

![Aether Control Panel & Wallpaper Library Drawer](./docs/screenshots/library-drawer.png)

### 3. 上下文汇总 · 动态磨砂玻璃个人主页（无底层穿透重影）

![Aether Dynamic Frosted Profile Summary](./docs/screenshots/profile-summary.png)

### 4. 原生设置弹窗 · 液态玻璃透视融合

![Aether Liquid Glass Native Settings Modal](./docs/screenshots/settings-modal.png)

---

## 核心特性

- **零侵入 Sidecar + CDP 架构**：不修改 `app.asar`，不强杀或强制重启 `Antigravity.exe`。Antigravity 版本升级后插件依然保留；关闭或卸载即 100% 无痕恢复原生界面。
- **零 Agent Token 消耗**：插件目录不包含任何 `skills/`、`rules/`、`agents/` 或 `mcp_config.json`，所有壁纸与界面设置全部持久化在本地宿主目录（`~/.antigravity-wallpaper-engine`），不向 AI 对话注入任何上下文。
- **Steam Wallpaper Engine 原生壁纸库与自定义目录**：自动解析 Steam `libraryfolders.vdf`（Windows 同步支持注册表发现，macOS / Linux 支持常见目录），识别内置壁纸 (`defaultprojects`)、自定义工程 (`myprojects`)、创意工坊 (`431960`) 与官方播放列表；同时支持在面板「系统诊断 → 自定义壁纸目录」直接添加绿色版 WE / 任意外置壁纸文件夹，以及拖放上传本地 MP4 / WebM / 图片。
- **全类型动态渲染管线**：
  - **视频壁纸**：HTTP `206 Partial Content` 范围流式播放，支持按需 FFmpeg 帧率上限转码（`原画` / `60fps` / `30fps`，自动 `-movflags +faststart`）与自动预览图提取。
  - **Scene 场景壁纸（WebWallGL）**：通过独立本地回环 Media Origin 服务 `scene.pkg` / 散装资源，实时 WebGL 渲染；具备大包传输感知动态超时、心跳自愈、GPU 首帧缓存与四级自动降级链（`Live 实时渲染 → 内嵌 MP4 → GPU 截帧 → 静态预览图`）。
  - **Web 网页壁纸**：独立回环源沙箱隔离，自动注入 Wallpaper Engine API Shim、`crossorigin="anonymous"` 重写与按壁纸持久化保存的 `__we-storage`。
- **深浅双色自适应液态玻璃**：
  - 深色模式采用通透暗幕 + 无框清晰正文；浅色模式在 `v1.2.0` 修复了阅读区柔雾层优先级并全面增强珠光白柔雾幕、首页/侧栏文字对比度与浅色设置卡片，即使搭配深色系动态壁纸文字也更加清晰。
  - 完整适配 **Antigravity v2.43.0+** 的新版内嵌侧边分栏 (`[data-side-panel-body]`)、最大化覆盖态页签 (`[data-split-overlaid="true"]`)、原生设置弹窗，以及 `AGY-Context / Context Viewer v1.1.3` 的「上下文汇总 / 数据洞察 / 社区广场」动态磨砂全屏视图，自动避让内置浏览器渲染洞 (`[data-has-browser-hole="true"]`)。
- **极速冷启与低 GPU 开销**：Sidecar 异步非阻塞启动、签名校验磁盘库存缓存、控制面板首次点击才懒挂载（关闭状态下 `0` 离屏模糊卡片），活跃 GPU `backdrop-filter` 合成层压至最低。
- **智能省电暂停与自动轮播**：支持窗口隐藏、失焦、电池供电与 Windows 原生 Win32/DWM Z-Order 窗口遮挡自动暂停；支持按全部、收藏、自定义分组或 Steam 播放列表顺序/不重复随机轮播。
- **原生 Windows 音频频谱、正在播放与壁纸属性**：免配置 C# 原生助手（首次自动调用系统自带 `.NET 4.x csc.exe` 编译并 SHA-256 缓存），提供 **WASAPI Loopback 64 频段音频频谱**（严格受控于交互模式与开关，关闭即零采集）与 **Windows GSMTC 正在播放 / 封面 / 播放控制**，并支持动态解析与热更新壁纸 `project.json` 自定义属性。
- **Antigravity 版本自适应与在线热更新**：内置宿主版本探测与 SPA 路由感知 DOM 兼容自愈护栏（自动识别并穿透新版引入的全屏不透明遮挡容器）；支持通过 GitHub Releases（附带预构建包与 `SHA256SUMS.txt` 校验）一键无感热更新（`3 秒内自动刷新`，无需重启 Antigravity）。
- **多插件和谐共存**：与 `antigravity2-cn`（含中文窗口标题）、`AGY-Context (context-viewer v1.1.3)`、`obsidian-prism v1.1.2` 采用完全独立命名空间（`#ag-we-*` / `data-ag-we-*`），并在系统诊断中自动提示双壁纸并发冲突。

---

## 快速下载与多平台部署指南

### 前置条件（全平台通用）

1. **Node.js `>= 22.0.0`**（[nodejs.org](https://nodejs.org/)，使用原生 `fetch` / `WebSocket`）。
2. **Antigravity Desktop** 以开启本地 CDP 调试端口的方式启动（启动参数包含 `--remote-debugging-port=0`，仅监听本机回环）。
3. **FFmpeg（可选，推荐安装）**：用于高帧率视频上限转码（`60fps` / `30fps`）与无预览图视频的自动封面提取。

### 平台功能支持矩阵

| 功能模块 | Windows 10 / 11 | macOS (Apple Silicon / Intel) | Linux (X11 / Wayland) |
| --- | :---: | :---: | :---: |
| 零 ASAR Sidecar + CDP 热注入 | ✅ 完整支持 | ✅ 支持 | ✅ 支持 |
| 本地上传视频 / 图片 / 幻灯片 | ✅ 完整支持 | ✅ 支持 | ✅ 支持 |
| WebWallGL Scene 场景 & Web 沙箱壁纸 | ✅ 完整支持 | ✅ 支持 | ✅ 支持 |
| 深/浅色液态玻璃 UI & 自适应兼容护栏 | ✅ 完整支持 | ✅ 支持 | ✅ 支持 |
| Steam Wallpaper Engine 创意工坊扫描 | ✅ 自动（注册表 + VDF） | ⚠️ 手动/常规目录（需复制或挂载 431960 目录） | ✅ 自动扫描 `~/.local/share/Steam` 等目录 + 自定义目录 |
| FFmpeg 帧率上限转码 & 缩略图 | ✅ 支持（需 `ffmpeg`） | ✅ 支持（需 `ffmpeg`） | ✅ 支持（需 `ffmpeg`） |
| 窗口隐藏 / 失焦 / 电池省电暂停 | ✅ 完整支持 | ✅ 支持 | ✅ 支持 |
| Win32 / DWM 窗口遮挡自动暂停 | ✅ 原生支持 | ❌ 暂不支持（自动降级为隐藏/失焦暂停） | ❌ 暂不支持（自动降级为隐藏/失焦暂停） |
| WASAPI 64 频段系统音频频谱 | ✅ 原生免配置支持 | ❌ 暂不支持（优雅降级，不报错） | ❌ 暂不支持（优雅降级，不报错） |
| GSMTC 系统「正在播放」与媒体控制 | ✅ 原生支持 | ❌ 暂不支持（优雅降级，不报错） | ❌ 暂不支持（优雅降级，不报错） |

---

### 方式一：Windows 10 / 11 完整部署（推荐）

#### 1. 下载代码（二选一）
- **使用 Git 克隆（推荐，方便后续更新）**：
  ```powershell
  git clone https://github.com/KR77726/aether.git
  cd aether
  ```
- **或直接下载 Release 压缩包**：前往 [Releases 页面](https://github.com/KR77726/aether/releases) 下载最新源码包并解压，在解压目录打开 PowerShell。

#### 2. 安装依赖、构建并部署插件
```powershell
# 安装唯一运行依赖 (webwallgl)
npm install

# 构建压缩版浏览器客户端运行包 -> dist/client-bundle.js
npm run build

# 自动安装至 %USERPROFILE%\.gemini\config\plugins\aether
# 自动校验：零 Agent Token 结构、app.asar 未修改、多插件共存
npm run install:plugin
```

#### 3. 确认 Antigravity 开启本地 CDP 参数（Windows 已自动配置）
- 执行 `npm run install:plugin` 时，安装器会自动检测桌面与开始菜单中的 `Antigravity.lnk` 快捷方式，并安全追加 `--remote-debugging-port=0`（不触碰 `app.asar`，不强杀或重启进程；如需关闭此行为可附加 `--no-patch-shortcuts`）。
- 如果你是首次添加该参数，**下次重新打开 Antigravity** 时即自动生效；也支持手动在快捷方式「目标 (T)」末尾追加：
  ```text
  "%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe" --remote-debugging-port=0
  ```
- 可选安装 FFmpeg：`winget install Gyan.FFmpeg`（安装后重启终端或 Sidecar 即可启用帧率上限转码）。

#### 4. 在 Antigravity 中启用 Aether
1. 在 Antigravity 中打开插件管理页（或在对话中点击直达链接）：`customization://aether`
2. 开启 **Aether** 开关，Sidecar 会自动启动并在右上角标题栏出现壁纸图标（无需重启 Antigravity）。

---

### 方式二：macOS 部署（Apple Silicon / Intel）

```bash
# 1. 克隆并构建安装至 ~/.gemini/config/plugins/aether
git clone https://github.com/KR77726/aether.git
cd aether
npm install
npm run build
npm run install:plugin

# 2. （可选）安装 FFmpeg 以启用视频转码与封面提取
brew install ffmpeg

# 3. 使用 CDP 参数启动 Antigravity Desktop
open -a "Antigravity" --args --remote-debugging-port=0
```
- 启用插件：`customization://aether`。
- **壁纸来源说明**：macOS 本身无官方 Steam Wallpaper Engine 客户端，你可以直接拖拽本地 MP4 / WebM / 图片到 Aether 面板上传，或将 Windows 上的 `workshop/content/431960` 目录同步到本机并在设置中通过 `steamCustomDirs`（或环境变量 `AG_WE_STEAM_ROOT`）指定路径，WebWallGL Scene 与 Web 壁纸同样可实时渲染。

---

### 方式三：Linux 部署（Ubuntu / Arch / Fedora 等）

```bash
# 1. 克隆并构建安装至 ~/.gemini/config/plugins/aether
git clone https://github.com/KR77726/aether.git
cd aether
npm install
npm run build
npm run install:plugin

# 2. （可选）安装 FFmpeg
# Ubuntu / Debian:
sudo apt install ffmpeg
# Arch Linux:
sudo pacman -S ffmpeg

# 3. 以 CDP 参数启动 Antigravity Desktop（或写入 ~/.local/share/applications/antigravity.desktop 的 Exec= 行）
antigravity --remote-debugging-port=0
```
- 启用插件：`customization://aether`。
- 若已通过 Steam Linux（Proton/创意工坊订阅）下载了 `431960` 壁纸，Aether 会自动探测 `~/.local/share/Steam`、`~/.steam/steam` 与 Flatpak Steam 目录；也可通过环境变量 `AG_WE_STEAM_ROOT` 指定额外路径。

---

## 日常使用、更新与卸载

### 常用快捷键

| 操作 | 快捷键 / 交互 |
| --- | --- |
| 打开 / 关闭 Aether 控制面板 | `Alt + Shift + W` 或点击标题栏壁纸按钮 |
| 透视欣赏壁纸模式（隐藏 UI 欣赏纯壁纸） | `Alt + Shift + P` 或右键点击标题栏壁纸按钮 |
| 关闭控制面板 | `Esc` |

### 在线更新（支持无感热刷新）

- **面板内一键更新**：打开 `Alt + Shift + W` → **系统诊断** → 点击「检查在线更新」，有新版时点击「一键热更新」（校验通过后 3 秒内自动无感刷新界面，无需重启 Antigravity）。
- **命令行更新**：
  ```bash
  npm run update:check   # 仅检查 GitHub Releases 是否有新版
  npm run update         # 下载、校验并原地热同步
  ```

### 诊断与无痕卸载

```bash
# 只读诊断 Sidecar、CDP、Steam 与 FFmpeg 状态
node sidecars/daemon/main.mjs --check

# 无痕移除当前页面中注入的所有壁纸与样式（不关闭 Antigravity）
node sidecars/daemon/main.mjs --teardown
```
- 彻底卸载：先在 Antigravity 插件管理页关闭 **Aether**，然后删除 `~/.gemini/config/plugins/aether`（如需同时清除本地配置、缓存与上传壁纸，可一并删除 `~/.antigravity-wallpaper-engine`）。

---

## 当前不足与已知限制

为方便评估与社区共建，以下如实列出目前版本（`v1.2.0`）的不足之处与计划改进方向：

1. **浅色模式（Light Mode）观感仍在持续打磨中**：
   - 虽然 `v1.2.0` 已修复浅色阅读区柔雾保护并加强了深色文字与设置页卡片对比度，但目前主推且最精致的仍是**深色模式**；在极暗或极高饱和度动态壁纸下浅色模式仍可继续打磨，欢迎各位大佬提建议。
2. **非 Windows 平台能力尚不完整**：
   - WASAPI 音频频谱、Windows GSMTC「正在播放」与 Win32/DWM Z-Order 窗口遮挡暂停目前仅实现了 Windows 原生 C# 助手；macOS（CoreAudio / MediaRemote / CGWindowList）与 Linux（PipeWire/PulseAudio / MPRIS / X11-Wayland）原生桥接尚未实现，当前会自动优雅降级，不影响壁纸播放与液态玻璃主功能。
3. **依赖本地 CDP 调试端口**：
   - 零 `app.asar` 热注入方案要求 Antigravity 以 `--remote-debugging-port=0` 启动（读取 `DevToolsActivePort`）。若未携带该参数启动，Sidecar 无法自动挂载界面。
4. **部分高复杂度 Scene 与 Application 壁纸限制**：
   - WebWallGL 基于浏览器 WebGL 实现，极少数依赖特定专有着色器、重度粒子或脚本扩展的复杂 Scene 场景可能渲染异常或超时（Aether 会自动依次降级为 `内嵌 MP4 → GPU 截帧 → 预览图`）；出于安全原因，Steam 创意工坊中的 `.exe`（Application 类型）壁纸会被主动跳过不执行。
5. **Antigravity 宿主大版本 UI 重构的适配风险**：
   - 虽然内置了自适应 DOM 兼容护栏（可自动穿透未知全屏不透明遮挡层）与一键热更新机制，但若 Antigravity 未来大版本彻底重构核心容器或弹窗 DOM 结构，仍可能需要通过发布新版本更新 CSS 选择器。
6. **高分辨率动态壁纸的 GPU 占用**：
   - 4K 60fps 视频或高 DPR Scene 壁纸会持续占用一定显卡视频解码/渲染资源；笔记本或轻薄本建议在「播放性能」中开启 **30fps 转码上限**、降低 Scene 渲染 DPR，并保持「遮挡/隐藏/电池自动暂停」开启。
7. **在线一键热更新依赖系统 `tar` 命令**：
   - Windows 10/11、macOS 与常见 Linux 发行版均默认自带 `tar`；若极简环境缺少 `tar`，可改用 `git pull && npm run build && npm run install:plugin` 手动更新。
8. **当前尚无自带默认壁纸包**：
   - 为控制仓库体积与避免版权风险，仓库不捆绑第三方视频/壁纸素材；未安装 Steam Wallpaper Engine 的用户首次使用需拖放上传自己的视频或图片。

如果发现任何问题、兼容性 Bug 或更好的实现方案，非常欢迎各位大佬提交 [Issue](https://github.com/KR77726/aether/issues) 或 PR 一起打磨完善！

---

## 目录架构

```text
aether/
├── plugin.json                 # Antigravity 原生插件清单（零 Agent Token 入口）
├── sidecars/daemon/            # Antigravity Sidecar 守护入口
├── src/
│   ├── shared/                 # 共享契约与设置 Schema（Host/Client 共用）
│   ├── host/                   # 配置存储、PID 锁、CDP 传输、Loopback API、在线更新与守护
│   ├── media/                  # Steam 发现、壁纸扫描、磁盘缓存库存、MP4 探测、FFmpeg 转码与独立 Media Origin
│   ├── win-media/              # Windows 原生 C# WASAPI / GSMTC / DWM 助手编译器与 stdio 桥接
│   ├── webwallgl/              # WebWallGL 实时渲染页与跨源 postMessage 桥接
│   ├── client/                 # 壁纸层、Live 层、遮挡省电、轮播与双阶段高速引导器
│   └── ui/                     # 深/浅色液态玻璃引擎、自适应 DOM 兼容护栏、低开销触发器与五标签控制面板
├── scripts/                    # 客户端打包器、安装校验器、在线更新 CLI 与 12 阶段 E2E 验证器
├── docs/screenshots/           # README 展示效果图
└── test/                       # Node 内置自动化单元测试（50 项）
```

---

## 开源协议与免责声明

本项目基于 **[MIT License](./LICENSE)** 开源发布，完整上游开源许可与版权声明请查阅 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。

> **非关联声明**：Aether 为独立开源社区项目，与 Google LLC、Valve Corporation 或 Wallpaper Engine 无任何官方关联或背书关系。
