<div align="center">

<img src="https://cdn.jsdelivr.net/gh/Dylan8c/Minmap@main/docs/banner.svg" alt="Minmap — 本地优先的思维导图编辑器" width="100%" />

<br/>

[![License](https://img.shields.io/badge/license-AGPL--3.0-3f4657?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011%20x64%20%C2%B7%20macOS%2010.15%2B%20arm64-3f4657?style=flat-square)](#下载)
[![Tauri](https://img.shields.io/badge/Tauri-v2-3f4657?style=flat-square)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-stable-3f4657?style=flat-square)](src-tauri)
[![React](https://img.shields.io/badge/React-19-3f4657?style=flat-square)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3f4657?style=flat-square)](https://www.typescriptlang.org)

<br/>

一张干净的点阵画布就能开始记录：整理层级、切换布局、导出图片，一气呵成。<br/>
无需联网，不发起遥测，所有脑图都保存在你自己的磁盘上。

</div>

<br/>

## 界面预览

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.jsdelivr.net/gh/Dylan8c/Minmap@main/docs/screenshot-dark.png" />
    <img src="https://cdn.jsdelivr.net/gh/Dylan8c/Minmap@main/docs/screenshot.png" alt="Minmap 主界面" width="100%" />
  </picture>
  <br/>
  <sub>主界面 · 左侧最近文件、中间点阵画布、顶部工具栏与节点样式栏</sub>
</p>

<table>
<tr>
<td width="33%" align="center" valign="top">
  <img src="https://cdn.jsdelivr.net/gh/Dylan8c/Minmap@main/docs/screenshot-dark.png" alt="暗夜主题" width="100%" /><br/>
  <sub><b>暗夜主题</b> · 六套配色一键切换</sub>
</td>
<td width="33%" align="center" valign="top">
  <img src="https://cdn.jsdelivr.net/gh/Dylan8c/Minmap@main/docs/screenshot-panel.png" alt="节点属性" width="100%" /><br/>
  <sub><b>节点属性</b> · 备注、链接与标签</sub>
</td>
<td width="33%" align="center" valign="top">
  <img src="https://cdn.jsdelivr.net/gh/Dylan8c/Minmap@main/docs/screenshot-org.png" alt="组织结构图" width="100%" /><br/>
  <sub><b>组织结构图</b> · 与逻辑图随时切换</sub>
</td>
</tr>
</table>

## 核心能力

<table>
<tr>
<td width="50%" valign="top">

**格式互通**<br/>
直接打开与保存 `.xmind` 文件，兼容 JSON 与 XML 两种结构。

</td>
<td width="50%" valign="top">

**多文档编辑**<br/>
标签页并行编辑多个文件，单个文件支持多张画布。

</td>
</tr>
<tr>
<td width="50%" valign="top">

**布局自由**<br/>
逻辑图、思维导图、组织结构图，一键展开到 1~6 级。

</td>
<td width="50%" valign="top">

**样式细节**<br/>
六套主题、填充与字体配色、节点形状、连线样式、节点图标。

</td>
</tr>
<tr>
<td width="50%" valign="top">

**快速定位**<br/>
`Ctrl + F` 查找替换，自动展开折叠分支并高亮命中节点。

</td>
<td width="50%" valign="top">

**安心的数据**<br/>
自动草稿、关闭前提示保存、多步撤销重做；画布可导出 PNG / SVG / PDF。

</td>
</tr>
<tr>
<td width="50%" valign="top">

**模板起稿**<br/>
周报、读书笔记、项目拆解、OKR、会议纪要五套模板，打开即用。

</td>
<td width="50%" valign="top">

**大纲互通**<br/>
导入 Markdown 大纲自动生成脑图，也可导出 Markdown / OPML 交给其它大纲工具。

</td>
</tr>
<tr>
<td width="50%" valign="top">

**任务节点**<br/>
勾选框、进度条、负责人、截止日期，脑图直接当任务清单用。

</td>
<td width="50%" valign="top">

**节点宽度可调**<br/>
选中节点后拖动右侧手柄即可加宽或收窄，文字自动换行；双击手柄恢复自动宽度。

</td>
</tr>
<tr>
<td width="50%" valign="top">

**图片与附件**<br/>
节点可插入图片、挂载附件，全部随 `.xmind` 文件一起保存。

</td>
<td width="50%" valign="top">

**备注富文本**<br/>
备注支持 Markdown 语法，悬停即可预览，重点信息不再被压缩成一行。

</td>
</tr>
</table>

## 下载

前往 [Releases](https://github.com/Dylan8c/Minmap/releases) 下载最新版本：

| 产物 | 说明 |
| :--- | :--- |
| `Minmap-win-x64.zip` | Windows x64 便携版，解压后进入 `Minmap-win-x64` 文件夹直接运行 `Minmap.exe`，无需安装（版本号见 Release 标签） |
| `Minmap-mac-arm64.dmg` | macOS Apple Silicon 安装包，双击挂载后将 `Minmap` 拖入 `Applications` 即可 |
| `Minmap-mac-arm64.zip` | macOS `.app` 压缩包及同名 `.sha256`，供应用内自动更新与手动分发使用 |

系统要求：Windows 10 / 11（x64），系统自带或已安装 Microsoft Edge WebView2 Runtime；macOS 10.15+（Apple Silicon / arm64）。

> macOS 版本当前使用 ad-hoc 临时签名（未公证），首次打开如被系统拦截，请右键点击 `Minmap` 选择「打开」，或到「系统设置 → 隐私与安全性」点击「仍要打开」。

### 应用内更新

Windows 与 macOS 均可在应用内「检查更新」中下载、校验 SHA256 并自动替换重启，无需手动下载新包（需要 macOS 10.15+ 且应用放在可写位置，例如「应用程序」目录；从 DMG 卷直接运行时需先拖入「应用程序」）。

## 快捷键

| 快捷键 | 功能 | 快捷键 | 功能 |
| :--- | :--- | :--- | :--- |
| <kbd>Tab</kbd> | 添加子节点 | <kbd>Enter</kbd> | 添加同级节点 |
| <kbd>F2</kbd> | 编辑节点 | <kbd>Delete</kbd> | 删除节点 |
| <kbd>Ctrl</kbd>+<kbd>F</kbd> | 查找与替换 | <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Y</kbd> | 撤销 / 重做 |
| <kbd>Ctrl</kbd>+<kbd>S</kbd> | 保存 | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> | 另存为 |
| <kbd>Ctrl</kbd>+<kbd>O</kbd> / <kbd>N</kbd> | 打开 / 新建 | <kbd>Ctrl</kbd>+<kbd>W</kbd> | 关闭标签页 |
| <kbd>Ctrl</kbd>+<kbd>Tab</kbd> | 切换标签页 | <kbd>Esc</kbd> | 关闭弹层 |

拖拽空白处平移画布，<kbd>Ctrl</kbd> + 滚轮或触控板捏合缩放，双击节点直接编辑。

> macOS 下快捷键中的 <kbd>Ctrl</kbd> 对应 <kbd>⌘</kbd>，菜单、右键菜单与快捷键说明会自动显示为 `⌘ / ⇧ / ⌥`。

## 技术架构

```mermaid
flowchart LR
    subgraph FE["前端 · React 19 + TypeScript"]
        UI["工具栏 / 侧栏 / 标签页"]
        ST["Zustand 状态与撤销栈"]
        CV["Canvas 2D 布局与渲染引擎"]
    end

    subgraph BE["原生 · Rust"]
        CMD["Tauri 命令层"]
        XM["xmind.rs<br/>.xmind 读写与格式解析"]
        PS["store.rs<br/>最近文件与草稿持久化"]
        UD["updater.rs<br/>在线更新与 SHA256 校验"]
    end

    FS[(".xmind 文件")]
    NET(["GitHub Releases"])

    UI --> ST --> CV
    CV -- 结构变更 --> ST
    ST <--> CMD
    CMD <--> XM
    CMD <--> PS
    CMD <--> UD
    XM <--> FS
    UD <--> NET
```

| 层次 | 技术选型 |
| :--- | :--- |
| 桌面容器 | Tauri v2 |
| 原生后端 | Rust：`.xmind` ZIP 读写（含图片 / 附件资源）、JSON / XML 解析与序列化、系统对话框、PNG / SVG / PDF / Markdown 导出、草稿持久化 |
| 前端界面 | React 19 + TypeScript + Zustand |
| 画布渲染 | Canvas 2D，自研布局与绘制引擎 |

## 从源码构建

环境要求：Node.js 18+ 与 npm、Rust（stable）与 Cargo；Windows 需要 Visual Studio Build Tools 或 MinGW-w64，macOS 需要 Xcode Command Line Tools。

```powershell
npm install      # 安装依赖
npm run run      # 开发模式运行
npm run build    # 仅构建前端
npm run release  # 构建 Release 并打包便携版
```

`npm run release` 调用 [scripts/build.ps1](scripts/build.ps1)，产物输出到 `release/`：

- `Minmap-win-x64/`（`Minmap.exe`；本地 MinGW 构建时还会包含 `WebView2Loader.dll`）
- `Minmap-win-x64.zip`（及同名 `.sha256` 校验文件，上传 Release 时两者都要带上）

> 脚本默认使用项目内 `.toolchain` 下的 MinGW 工具链；GNU 工具链构建的 `Minmap.exe` 依赖同目录的 `WebView2Loader.dll`，本地分发时请一并携带。
>
> 正式发布推荐使用 GitHub Actions 的 [Windows Release](.github/workflows/windows-release.yml) 工作流：在 `windows-latest` 上用 MSVC 工具链构建，WebView2Loader 会被静态链接进可执行文件，产物只有 `Minmap-win-x64.zip`（内含单个 `Minmap.exe`）和 `.sha256`。在 Actions 页面下载 Artifact 后，把这两个文件上传到 GitHub Release 即可（推送 `v*` tag 或手动触发均可）。

### macOS（Apple Silicon）

需要在 macOS 上构建（Windows 无法交叉编译 macOS 应用），需先安装 Xcode Command Line Tools、Node.js 与 Rust：

```bash
bash scripts/build-macos.sh
```

脚本会自动合并 [src-tauri/tauri.macos.conf.json](src-tauri/tauri.macos.conf.json)，构建时通过 `--remap-path-prefix` 移除可执行文件中的本机用户名路径，产物输出到 `release/`：

- `Minmap-mac-arm64.zip`（`.app` 压缩包，及同名 `.sha256`；应用内自动更新使用）
- `Minmap-mac-arm64.dmg`（含 `Applications` 快捷方式，及同名 `.sha256`；首次安装使用）

> 默认使用 ad-hoc 临时签名（未公证），首次打开需到「系统设置 → 隐私与安全性」点击「仍要打开」；需要 Intel 版可执行 `MINMAP_MAC_TARGET=x86_64-apple-darwin bash scripts/build-macos.sh`（对应资产名 `Minmap-mac-x64.zip`）。

#### 自动更新说明（macOS / Windows 差异）

- 应用内「检查更新」与版本回退在 Windows 和 macOS 上均可用：下载对应平台的 `Minmap-*.zip` 与 `.sha256`，校验通过后由更新脚本替换并重启。
- Windows 替换 `Minmap.exe`（更新包中若带 `WebView2Loader.dll` 会一并替换，兼容旧版 GNU 包）；macOS 则原子替换整个 `Minmap.app`（应用需放在「应用程序」等可写位置，不能直接从 DMG 卷更新）。
- 未签名/未公证的 macOS 包被浏览器或系统加上隔离属性（quarantine）后，新版本替换完成首次打开仍可能需要用户手动放行；使用 Developer ID 签名并公证的包则可正常通过 Gatekeeper。
- 菜单与快捷键已统一：macOS 界面文案中的 `Ctrl` 自动映射为 `⌘`，`Alt` 映射为 `⌥`，`Shift` 映射为 `⇧`；顶栏菜单、右键菜单与快捷键一览使用同一套平台映射。

<details>
<summary><b>项目结构</b></summary>

```
minmap/
├─ src/                    # 前端（React + TypeScript）
│  ├─ components/          # 界面组件（画布、工具栏、侧栏等）
│  ├─ lib/                 # 布局、渲染、主题、树工具、Tauri API 封装
│  ├─ store.ts             # 应用状态（标签页、历史、草稿）
│  └─ styles.css
├─ src-tauri/              # Rust 原生后端
│  ├─ src/xmind.rs         # .xmind 读写与格式解析/序列化
│  ├─ src/store.rs         # 最近文件、草稿持久化
│  └─ src/lib.rs           # Tauri 命令与窗口
├─ scripts/                # 构建打包、示例文件生成、CDP 冒烟测试
├─ docs/                   # README 使用的界面截图
├─ samples/demo.xmind      # 示例脑图
└─ release/                # 本地打包输出（不提交）
```

</details>

## 开源协议

本项目基于 [GNU Affero General Public License v3.0](LICENSE) 开源，并依据 AGPL-3.0 第 7 条附加署名要求。

**署名要求（二次开发必读）**

- 任何复制、修改、分发本项目的源码或二进制，以及通过网络提供本项目或其衍生作品的服务，都必须完整保留以下署名信息，不得删除或隐藏：

  ```
  Minmap — Copyright (C) 2026 Dylan8c
  https://github.com/Dylan8c/Minmap
  ```

- 修改过的文件需标明修改内容与日期；若衍生作品含「关于 / 版权 / 帮助」等界面或文档，须在其中展示上述署名，并注明「本项目基于 Minmap 修改」及原项目地址。
- 不得以原作者名义为衍生作品背书。无法遵守上述条款时，不得分发、修改本作品或通过网络提供服务。

完整条款见 [LICENSE](LICENSE) 末尾的「Additional terms under Section 7」。

<div align="center">
<br/>

[![Star](https://img.shields.io/badge/Star-Minmap-3f4657?style=for-the-badge&logo=github)](https://github.com/Dylan8c/Minmap/stargazers)

</div>
