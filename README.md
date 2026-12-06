<div align="center">
  <img src="docs/assets/logo.png" alt="Kilo for Android Logo" width="116" />

  <h1>Kilo for Android</h1>

  <p>
    <strong>Full Kilo Desktop Agentic IDE Workbench + Native <code>@kilocode/cli-linux-arm64 v7.8.40</code> Engine Engineered for Standalone ARM64 Android</strong><br />
    Created and engineered by <a href="https://github.com/Yhoanes"><strong>Yhoanes</strong></a>
  </p>

  <p>
    <code>v1.0.0-r2</code> &bull;
    <code>Android 9.0+ (API 28+)</code> &bull;
    <code>Direct Kernel execve() ARM64</code> &bull;
    <code>Kilo Desktop 13-Plugin Kernel + Ghostty WASM PTY</code><br />
    <code>EN / ES / ZH / AR (Full RTL)</code> &bull;
    <code>Android Keystore AES-256-GCM</code> &bull;
    <code>Native Rust Zstd Bootstrap</code> &bull;
    <code>17 Native ARM64 MCP Plugins</code> &bull;
    <code>RSA-4096 GitHub Releases OTA</code>
  </p>

  <!-- arm64-suite-badges -->
  <p align="center">
    <a href="https://yhoanes.github.io/kilo-android/"><img src="https://img.shields.io/badge/Website-yhoanes.github.io-f8f675?style=flat-square&amp;labelColor=0d1117" alt="Official Website" /></a>
    <a href="https://github.com/Yhoanes/kilo-android/releases/latest"><img src="https://img.shields.io/github/v/release/Yhoanes/kilo-android?label=APK%20Release&amp;color=34d399&amp;labelColor=0d1117&amp;style=flat-square" alt="Latest APK Release" /></a>
    <a href="https://discord.gg/BuMGkGCtBv"><img src="https://img.shields.io/badge/Discord-ARM64%20%26%20AI%20Lab-5865F2?style=flat-square&amp;logo=discord&amp;logoColor=white&amp;labelColor=0d1117" alt="Discord Community" /></a>
    <a href="https://yhoanes.github.io/#support"><img src="https://img.shields.io/badge/Sponsor-USDT%20%C2%B7%20Binance-4c8dff?style=flat-square&amp;logo=tether&amp;logoColor=white&amp;labelColor=0d1117" alt="Sponsor Project" /></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/hero.jpg" alt="Kilo for Android — Native Agentic Workbench, 335-Tool Rust Reversing &amp; Native ARM64 Marketplace" width="98%" />
</p>

---

## Architectural Overview

**Kilo for Android** is a standalone, native `arm64-v8a` Android port of the complete **Kilo Desktop** agentic IDE workbench (`kilo.core`, `kilo.shell`, `kilo.work-sessions`, `kilo.chat`, `kilo.git`, `kilo.files`, `kilo.terminal`, `kilo.browser`, `kilo.marketplace`, `kilo.local-inference`, `kilo.workspace-board`, `kilo.developer`, and `kilo.domain-map`) paired with the official native **`@kilocode/cli-linux-arm64` (`v7.8.40`)** agent engine. Rather than wrapping a remote web shell or running inside `PRoot`, QEMU, or Termux, the entire Kilo Desktop kernel, local Kilo CLI agent server, SQLite state engine, PTY terminal multiplexer, Git diff engine, local GGUF inference router, and MCP plugin host execute **directly on the Android Linux kernel (`execve()`)** inside the application's private sandbox (`com.kl.ide`, loopback port `45257`).

By preserving exact 10-byte package-prefix parity (`len("com.kl.ide") == len("com.termux") == 10`), the first-run native Rust + Zstandard bootstrap engine (`libkl_bootstrap.so`, 16 KB page-aligned for Android 15/16) streams `ZIP_STORED` archives directly from the APK via zero-copy `mmap()`, provisioning an isolated ARM64 `glibc 2.44` + Node.js `v24.22.3` (`ABI 137`) runtime and unmodified Bun-compiled `kilo.elf` (`v7.8.40`) alongside a complete Bionic Linux CLI toolchain (`git`, `bash`, `rg`, `kl-box`, `pkg`/`apt`, and Shizuku `rish`).

```mermaid
flowchart TB
    subgraph UI["Android Host Shell (com.kl.ide — API 28+, 16 KB Page-Aligned)"]
        WV["Chromium WebView + __kl_android_boot.js<br/>Kilo Desktop 13-Plugin React 19 Workbench + Ghostty WASM PTY + Pure Black OLED"]
        KS["Hardware Keystore SecretStore<br/>AES-256-GCM Encrypted Keychain &amp; Chrome Custom Tabs Device OAuth"]
        OTA["Native GitHub Releases OTA<br/>Settings &rarr; About &rarr; Check for updates + RSA-4096 Cert Pinning"]
        JNI["libkl_bootstrap.so (Rust + libzstd)<br/>Zero-Copy APK mmap() Streaming Extractor"]
    end

    subgraph CORE["Loopback Kilo Desktop Kernel &amp; CLI Engine (127.0.0.1:45257 / 4096 — Direct Kernel execve)"]
        SRV["kilo-serve.mjs + android-kernel.mjs<br/>Zero-Electron Desktop MainKernel + Multiplexed WebSocket (/ __kl_kernel)"]
        CLI["kilo.elf (@kilocode/cli-linux-arm64 v7.8.40)<br/>500+ Frontier &amp; Free Models, Local GGUF Server, BYOK, Tree-Sitter WASM"]
        NATIVE["ARM64 Native Addons (Node v24.22.3 / glibc 2.44)<br/>better-sqlite3 + node-pty + @parcel/watcher + ws"]
        MKT["android-arm64-marketplace.mjs<br/>Native kilo.marketplace/marketplace Merging 327 Official + 17 ARM64 Plugins"]
    end

    subgraph USR["Standalone Bionic &amp; Rust Userspace ($PREFIX = /data/data/com.kl.ide/files/usr)"]
        BOX["kl-box (Rust Multicall) + git + bash + ripgrep + pkg/apt"]
        PLUGS["17 Native ARM64 Rust MCP Servers &amp; Skills<br/>Craft Anything + Ghidra, Blender 3D, PeakCut, Remotion, ARTEX, Godot, Unity"]
        RISH["Optional Shizuku / ADB Bridge rish (uid=2000 Shell)"]
    end

    WV <-->|"HTTP / WS /__kl_kernel / Capability Bridge"| SRV
    KS <-->|"AES-256-GCM KernelKeychain &amp; Device OAuth"| SRV
    OTA <-->|"kernel/updater State Sync &amp; APK Installer"| SRV
    JNI -->|"First-Boot Extraction"| CORE
    JNI -->|"First-Boot Extraction"| USR
    SRV <-->|"Local HTTP / SSE (127.0.0.1:4096)"| CLI
    SRV <--> NATIVE
    SRV <--> MKT
    MKT -->|"1-Tap SHA-256 Verified Install &amp; Hot Reload"| PLUGS
    CLI -->|"Direct execve() PTY, Git &amp; Tooling"| BOX
    BOX -.-> RISH
```

---

## Core Engineering Pillars

| Subsystem | Engineering Implementation |
| :--- | :--- |
| **Zero-PRoot Native Execution** | Direct Linux kernel `execve()` execution of `node.elf` (`v24.22.3` ARM64 + `glibc 2.44`), unmodified `kilo.elf` (`@kilocode/cli-linux-arm64 v7.8.40` via explicit `ld-linux-aarch64.so.1`), and Bionic utilities under `targetSdkVersion 28` (`com.kl.ide`). Zero `ptrace` syscall translation overhead and zero external Termux dependency. |
| **Zero-Electron Desktop Kernel** | Custom `android-kernel.mjs` and `kilo-serve.mjs` run all 13 official Kilo Desktop plugins over loopback HTTP + multiplexed WebSocket (`/__kl_kernel`), including `ghostty-web` WASM PTY (`/__kl_embedded/terminal`), Git patch streaming (`/__kl_protocol/kilo-git/diff/patch`), and embedded `<iframe>` workspace previews (`/__kl_local_file/*`). |
| **100% Native UI Integration** | Zero bolted-on floating buttons or custom wrapper modals: all **17 ARM64 MCP plugins** live directly inside **Settings &rarr; Agent Behavior** (`Kilo Marketplace`), **OTA updates** run natively inside **Settings &rarr; About &rarr; Check for updates** (`kernel/updater`), and **Pure black (OLED)** sits as a native switch row inside **Settings &rarr; Appearance**. |
| **Rust Zero-Copy `mmap()` Bootstrap** | `libkl_bootstrap.so` (compiled with `-C target-feature=-lse` and `-Wl,-z,max-page-size=16384` for universal ARMv8.0+ and Android 15/16 16 KB page compatibility) streams `kilo-core.tar.zst` and `bootstrap.tar.zst` directly out of the APK in ~2 seconds on first launch. |
| **Hardware Keystore &amp; Device OAuth** | `SecretStore.java` + `KernelKeychain` seal API keys and credentials with `AES-256-GCM`, while Device OAuth automatically launches Chrome Custom Tabs and returns seamlessly to the workbench (`kilo-desktop://` / `kilocode://` / `kilo://`). |
| **Adaptive Tablet/Phone Touch Chrome** | Responsive mobile `Sheet` side drawer (`< 768px`), 100% full-width `Changes` Diff Viewer &amp; workspace tabs on phones, adaptive Settings layouts, Android SAF directory picking (`KernelDialogs.open`), and **EN / ES / ZH / AR (`dir="rtl"`)**. |
| **Native RSA-4096 GitHub Releases OTA** | `AppUpdateManager.java` queries `Yhoanes/kilo-android` releases, renders markdown release notes natively in **Settings &rarr; About**, and verifies the downloaded APK's RSA-4096 signing certificate SHA-256 before in-place installation. |
| **Gradle-Free Deterministic Builder** | `build.py` orchestrates a reproducible 12-phase build (`aapt`, `javac --release 17`, `D8/R8`, `zipalign -P 16 4`, `apksigner` v3 RSA-4096) and automatically reassembles GitHub-safe `<=70 MiB` `.part-*` archive chunks on Windows, Linux, and macOS. |

---

## Visual Walkthrough

### 1. First-Launch Onboarding, Device OAuth &amp; Workspace Provisioning
Launch into Kilo Desktop's native onboarding flow, sign in via Chrome Custom Tabs Device OAuth (or skip and connect any provider later), select **Review first** or **High autonomy** execution style, and clone from **GitHub**, any **Git URL**, or pick a **Local folder** via Android's Storage Access Framework.

<p align="center">
  <img src="docs/assets/01-welcome-splash.jpg" alt="Kilo for Android — Welcome Splash" width="24%" />
  <img src="docs/assets/02-signin-device-oauth.jpg" alt="Kilo for Android — Native Device OAuth Sign-In" width="24%" />
  <img src="docs/assets/03-autonomy-mode.jpg" alt="Kilo for Android — Review First vs High Autonomy" width="24%" />
  <img src="docs/assets/04-create-workspace.jpg" alt="Kilo for Android — GitHub, Git URL &amp; Local Folder Workspaces" width="24%" />
</p>

### 2. Multi-Pane Workbench, Frontier Cloud Routing &amp; Private On-Device Models
Open **Agent**, **Ghostty WASM Terminal**, **Browser**, and **Files** side-by-side in Split Tiles or touch-swipeable Carousel mode. Switch effortlessly between **Auto Free**, **Auto Frontier**, **Auto Balanced**, **500+ cloud models**, BYOK API keys, or **100% private local GGUF models** running directly on your device (`kilo.local-inference`).

<p align="center">
  <img src="docs/assets/05-workbench-home.jpg" alt="Kilo for Android — Clean Agentic Workbench with Terminal, Browser &amp; Files" width="32%" />
  <img src="docs/assets/06-model-selector.jpg" alt="Kilo for Android — Auto Free, Auto Frontier &amp; 500+ Model Selector" width="32%" />
  <img src="docs/assets/07-local-on-device-ai.jpg" alt="Kilo for Android — Private On-Device GGUF Model Inference" width="32%" />
</p>

### 3. Native 17-Plugin ARM64 Marketplace &amp; Live 335-Tool Binary Reversing
Open **Settings &rarr; Agent Behavior (`🏠`) &rarr; `+ Add`** to browse all **17 native Android ARM64 Rust MCP plugins** ([`Yhoanes/antigravity-android-plugins`](https://github.com/Yhoanes/antigravity-android-plugins)) right alongside Kilo's 327 official catalog entries. Installing any ARM64 plugin verifies its SHA-256 digest, extracts `aarch64` binaries and `SKILL.md` workflows, updates `~/.config/kilo/kilo.json`, and hot-reloads `kilo.elf` immediately with zero restart required.

<p align="center">
  <img src="docs/assets/08-native-arm64-plugins.jpg" alt="Kilo for Android — Native Settings > Agent Behavior Showing Installed Craft Anything + Ghidra MCP &amp; Skills" width="49%" />
  <img src="docs/assets/09-craft-anything-reversing.jpg" alt="Kilo for Android — Live On-Device Reverse Engineering Session with 335 Native Rust ARM64 Tools" width="49%" />
</p>

---

## Native ARM64 Rust MCP Plugins (`17/17` Integrated in Kilo Marketplace)

| Plugin | Version | Native ARM64 Capabilities |
| :--- | :---: | :--- |
| **Video Studio 3D (Rust)** | `3.0.2` | 18 Rust MCP tools + headless **Blender 5.0.0** (Cycles + OpenImageDenoise), procedural 3D scene director, 48 kHz audio synthesis, and GPU `h264_mediacodec`. |
| **PeakCut Pro: Live &amp; AI Clipper** | `1.0.0` | 12 Rust MCP tools for live stream (YouTube/Twitch/Kick) &amp; long-form clipping into 9:16 Shorts with active face tracking, karaoke captions, and offline `sherpa-onnx`. |
| **Device Hub (Rescue Bridge)** | `1.0.0` | 14 Rust MCP tools + `agy-hub` CLI for cross-device PC/Android diagnostics over LAN, Tailscale, USB-C OTG, wireless ADB, and USB-Serial UART. |
| **Remotion Studio Android** | `1.0.1` | 10 Rust MCP tools + **Remotion 4.0.544** (Rust `musl` compositor + Headless Chromium + GPU `h264_mediacodec`) for programmatic 60 FPS React/TS video rendering. |
| **Craft Anything + Ghidra** | `0.5.0` | **335 Rust MCP tools** for static binary &amp; firmware reversing (ELF, PE, Mach-O, APK/DEX, .NET/NativeAOT, WASM, Unity IL2CPP, Godot `.pck`, ESP32) + on-demand **Ghidra 12.1.4**. |
| **CLI-Anything Studio &amp; Hub** | `1.0.0` | 10 Rust MCP tools + `cli-hub` (`HKUDS/CLI-Anything`) to browse, validate, and install 103+ agent-native CLI harnesses in under 3 seconds. |
| **ARTEX Audit Core &amp; Dual-Graph** | `1.0.0` | 12 Rust MCP tools + SQLite WAL dual-graph authorized security auditing engine (`Asset Graph` + `Exploration Graph`) and local dashboard (`127.0.0.1:8787`). |
| **ARTEX API &amp; Surface Recon** | `1.0.0` | 6 Rust MCP tools for non-destructive JS/Vite/Webpack bundle harvesting, SPA route &amp; RBAC mapping, and OpenAPI shadow-endpoint diffing. |
| **ARTEX Blue-Team Defense &amp; Triage** | `1.0.0` | 6 Rust MCP tools for Sigma rule correlation, Suricata IDS signatures, MISP IoC catalogs, MITRE ATT&amp;CK v16 matrices, and Shizuku `rish` host triage. |
| **Unity Studio Android** | `1.0.0` | 13 Rust MCP tools + official Unity CLI `v1.0.0` for Unity 6.3 LTS 2D/3D scene/GUID auditing, zero-cost cloud CI builds, and live `rish` debugging. |
| **Game Studio 2D/3D** | `2.0.0` | 16 Rust MCP tools + GDExtension &amp; local offline APK compiler for **Godot 4.7 Vulkan** (120–144 FPS), MultiMesh GPU instancing, sprite atlases, and WAV DSP. |
| **ADB Bridge** | `1.0.1` | Self-contained wireless debugging pairing &amp; persistent local ADB daemon (`uid=2000`) directly on-device without a PC. |
| **GitHub** | `2.1.1` | 91 native ARM64 GitHub MCP tools (repositories, PRs, code review, issues, Actions CI/CD, security &amp; code search) without Docker. |
| **Chrome DevTools** | `1.10.4` | Native ARM64 headless Chromium automation, DOM/network inspection, screenshots, and Core Web Vitals debugging via CDP. |
| **Office Studio (Rust ARM64)** | `1.0.0` | 12 native Rust ARM64 Bionic tools (zero Python/LibreOffice) for Word (`.docx`), Excel (`.xlsx` formulas), PowerPoint (`.pptx`), and PDF 1.4 engineering. |
| **Android CLI** | `1.0` | On-device Android CLI bridge, Shizuku `rish` utilities, and official Android architecture skills adapted for ARM64. |
| **Science** | `1.3.2` | Curated scientific computing, data analysis, genomics, structural biology, and research workflow skills. |

---

## System Requirements

| Component | Minimum | Recommended |
| :--- | :--- | :--- |
| **OS Version** | Android 9.0 Pie (`API 28`) | Android 12 – 16+ (16 KB page-size ready) |
| **CPU Architecture** | `arm64-v8a` (`aarch64`) | Snapdragon 8+ Gen 1 / 8 Gen 2+ / Tensor G3+ / Dimensity 9200+ |
| **Memory (RAM)** | `4 GB` | `8 GB – 16 GB` (recommended for local GGUF models, Blender 5.0, Ghidra 12.1.4, or Chromium) |
| **Free Storage** | `1.0 GB` (`~150 MiB` APK + extracted runtime) | `4 GB+` (when installing `openjdk-21`, `clang`, `rust`, local models, or Ghidra) |
| **Root Access** | **Not Required** | Optional **ADB Bridge** or **Shizuku** (`rish`) for `uid=2000(shell)` |

---

## Installation &amp; Building From Source

### Option A — Install Official Signed Release APK (OTA-Enabled)
1. Download `Kilo-v1.0.0-r2.apk` from [**GitHub Releases**](https://github.com/Yhoanes/kilo-android/releases/latest).
2. Install on your Android tablet or phone (future updates install seamlessly in-place via **Settings &rarr; About &rarr; Check for updates** while preserving all accounts, sessions, encrypted credentials, installed MCP plugins, and workspaces):
   ```bash
   # Via ADB from PC:
   adb install -r Kilo-v1.0.0-r2.apk

   # Or on-device via Shizuku / ADB Bridge:
   rish -c "pm install -r /sdcard/Download/Kilo-v1.0.0-r2.apk"
   ```

### Option B — Gradle-Free Deterministic Build Pipeline
**Kilo for Android** builds deterministically from source **without Gradle or Android Studio** on Windows, Linux, or macOS using Python `3.14+` (`compression.zstd`), JDK `17+` (`javac`, `java`, `keytool`), and Android SDK Build-Tools (`aapt`, `zipalign`, `apksigner`).

> [!NOTE]
> To stay strictly below GitHub's 100 MB per-file limit without requiring Git LFS, `core/kilo-core.tar.zst` is stored in the repository as SHA-256 verified `<=64 MiB` chunks (`core/kilo-core.tar.zst.part-aa` .. `part-ab`). Running `python build.py` automatically reassembles and verifies `core/kilo-core.tar.zst` on the first run.

Place your production signing configuration at `../.kilo-keystore/keystore.env` or `~/.keys/kilo-signing.env` (or set `KL_RELEASE_KEYSTORE_ENV=/path/to/keystore.env`), or pass `--dev` to build a debug-signed side-by-side edition:

```bash
git clone https://github.com/Yhoanes/kilo-android.git
cd kilo-android

# Production Release APK -> dist/Kilo-v1.0.0-r2.apk (package: com.kl.ide, port: 45257, RSA-4096 v3)
python build.py

# Side-by-Side Dev APK -> dist/Kilo-dev-v1.0.0-r2.apk (package: com.kl.dev, port: 45258)
python build.py --dev
```

*(Optional)* To recompile the native Rust JNI Zstandard bootstrap library (`libkl_bootstrap.so`) from source using Android NDK + `rustc` (`aarch64-linux-android`):

```bash
python scripts/build_rust.py
```

---

## Frequently Asked Questions

**Does Kilo for Android require Root, Termux, or PRoot?**  
No. It runs **100% natively in Android userspace** inside its own standalone sandbox (`com.kl.ide`, port `45257`) via direct Linux kernel `execve()` calls — with zero `PRoot` overhead, zero Termux dependency, and full side-by-side coexistence alongside `MiniMax Code`, `Claude`, `OpenCode`, `Antigravity`, `Qwen Code`, and other native ARM64 IDEs.

**Where do I find and install the 17 Native ARM64 Plugins?**  
Open **Settings (`⚙️`) &rarr; Agent Behavior (`🏠` storefront icon) &rarr; `+ Add` (or `Browse Marketplace`)**. All 17 native Android ARM64 plugins appear right at the top under **Android Arm64** categories alongside Kilo's official catalog, syncing live with [`Yhoanes/antigravity-android-plugins`](https://github.com/Yhoanes/antigravity-android-plugins) with offline fallback via `web/__kl_plugins_catalog.json`.

**How do OTA updates and Pure Black OLED mode work?**  
- **OTA Updates:** Open **Settings &rarr; About &rarr; Check for updates**. Kilo queries `Yhoanes/kilo-android` GitHub Releases, displays release notes directly inside the native `Version` card, verifies the APK's RSA-4096 signing certificate SHA-256 against the installed build, and upgrades in-place without touching `$HOME`, `~/.kilo`, `~/.config/kilo`, or your workspaces.
- **Pure Black OLED (`#000000`):** Open **Settings &rarr; Appearance** and toggle **Pure black (OLED)** right below `Sidebar vibrancy`.

---

## Repository Structure

```text
kilo-android/
├── app/src/main/           # Native Java Android Host (com.kl.ide), SecretStore, SAF, OAuth & OTA
├── build.py                # Deterministic 12-phase Gradle-free APK builder + chunk reassembler
├── build/tools/            # BuildConfig.java & res/values/gen.xml generator (gen_android_config.py)
├── config/                 # Single-source identity & SDK floor/ceiling configuration (app.env)
├── core/
│   ├── bundled-skills/     # Built-in Android environment & document engineering skills (docx/pptx/xlsx/pdf)
│   ├── certs/              # Mozilla CA bundle for standalone TLS verification
│   ├── host/               # Zero-Electron Kilo Desktop kernel host, upstream patches & ARM64 Marketplace
│   ├── seed/               # Default global AGENTS.md workspace instructions
│   ├── tools/              # Bionic/glibc wrappers (node, kilo, kilocode, xdg-open, rish, bwrap shim)
│   └── kilo-core.tar.zst.part-*  # GitHub-safe <=64 MiB chunks of the ARM64 Kilo core + .sha256
├── docs/assets/            # Official Kilo logo & sanitized live Android tablet screenshots
├── env/                    # Standalone Bionic bootstrap.tar.zst, Rust kl-box, ripgrep, TLS & pkg/apt
├── scripts/                # Rust NDK cross-compiler (build_rust.py) & core packer (pack_kilo_core.py)
├── tools/                  # Self-contained android.jar, r8.jar & Rust JNI bootstrap source/prebuilt
└── web/                    # Native Android WebView bridge (__kl_android_boot.js) & ARM64 plugin catalog
```

---

## License, Copyright &amp; Attribution Terms

**Copyright &copy; 2026 [Yhoanes](https://github.com/Yhoanes)** — Created and engineered by **Yhoanes**. All rights reserved over the standalone Android host architecture, hardware Android Keystore `SecretStore` &amp; `KernelKeychain` integration, native Rust `libkl_bootstrap.so` Zstandard bootstrap engine, `kl-box` multicall runtime, zero-Electron Kilo Desktop kernel &amp; WebSocket host bridge, native 17-plugin ARM64 MCP Marketplace integration, RSA-4096 GitHub Releases OTA updater, Gradle-free build pipeline, documentation, visual assets, and compiled APK distributions.

See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) for full licensing terms and third-party software notices:

* **Mandatory Attribution (`BY`):** Any copy, fork, redistribution, modified version, derivative work, or binary/APK distribution **must** retain the [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) files intact, prominently credit **Yhoanes** as the original creator and author of **Kilo for Android**, and include a visible link to [https://github.com/Yhoanes/kilo-android](https://github.com/Yhoanes/kilo-android).
* **Strict Non-Commercial Use Only (`NC`):** Selling, monetizing, charging any fee/subscription/paywall, commercial hardware/software bundling, or commercial distribution of this software, modified versions, or its compiled APK binaries is **strictly prohibited** without prior written authorization from **Yhoanes**.

<div align="center">
  <p><font color="#7d8590">Copyright &copy; 2026 <a href="https://github.com/Yhoanes">Yhoanes</a> &nbsp;&bull;&nbsp; <a href="LICENSE">Non-Commercial &amp; Mandatory Attribution License (BY-NC)</a></font></p>
</div>
