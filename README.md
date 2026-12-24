# Minmap

一款轻量、本地优先的 XMind 脑图编辑工具，基于 **Tauri v2 + Rust + React + TypeScript** 构建。

打开就是一张干净的点阵画布，专注于编辑本身：快速记录、整理层级、切换布局、导出图片，数据全部保存在你自己的电脑上。

![license](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)
![platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey.svg)

![Minmap 界面截图](docs/screenshot.png)

## 下载使用

前往 [Releases](https://github.com/Dylan8c/Minmap/releases) 下载最新版本：

- `Minmap-<version>-win-x64-portable.zip`：便携版，解压后直接运行 `Minmap.exe`

系统要求：Windows 10 / 11（x64），系统自带或已安装 Microsoft Edge WebView2 Runtime。

> 无需安装 XMind，也无需联网，所有脑图数据仅保存在本地。

## 功能特性

- **兼容 XMind 格式**：支持打开 XMind 2020+（`content.json`）与 XMind 8（`content.xml`）文件，保存为 `.xmind`
- **多标签页与多画布**：同时打开多个脑图文件，单个文件内支持多张画布
- **完整节点编辑**：添加子节点 / 同级节点、重命名、删除、折叠与展开
- **拖拽整理**：鼠标拖拽即可调整节点层级与同级顺序（拖动到节点上/下边缘排序，中间成为子节点）
- **多种布局结构**：逻辑图（向右 / 向左）、思维导图、组织结构图
- **展开层级**：一键展开到 1~6 级
- **节点样式**：填充色、字体颜色、加粗、斜体、字号、节点图标（emoji）
- **搜索定位**：`Ctrl+F` 搜索节点，自动展开折叠分支并定位高亮
- **复制粘贴**：`Ctrl+C` / `Ctrl+V` / `Ctrl+X` 复制、粘贴、剪切整棵子树
- **撤销 / 重做**：支持多步撤销与重做
- **导出 PNG**：将当前画布导出为高清图片
- **多套主题**：经典、商务、清新、深色

| 浅色主题 | 深色主题 |
| --- | --- |
| ![浅色主题](docs/screenshot.png) | ![深色主题](docs/screenshot-dark.png) |
- **自动草稿**：意外关闭后重新打开可恢复未保存内容
- **未保存校验**：关闭标签页或窗口前提示保存 / 不保存 / 取消

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Tab` | 添加子节点 |
| `Enter` | 添加同级节点 |
| `F2` / 双击节点 | 编辑节点 |
| `Delete` / `Backspace` | 删除节点 |
| `Ctrl + F` | 搜索节点 |
| `Ctrl + C` / `Ctrl + V` / `Ctrl + X` | 复制 / 粘贴 / 剪切节点 |
| `Ctrl + Z` / `Ctrl + Y` | 撤销 / 重做 |
| `Ctrl + S` / `Ctrl + Shift + S` | 保存 / 另存为 |
| `Ctrl + O` / `Ctrl + N` | 打开文件 / 新建标签页 |
| `Ctrl + W` | 关闭标签页 |
| `Ctrl + Tab` | 切换标签页 |

画布操作：双指滑动或拖拽空白处平移，`Ctrl + 滚轮` 或触控板捏合缩放，双击空白处无需操作。

## 技术栈

- **桌面容器**：Tauri v2
- **原生后端**：Rust（`.xmind` ZIP 读写、XMind 8/2020 解析与序列化、系统对话框、PNG 保存、草稿持久化）
- **前端界面**：React 19 + TypeScript + Zustand
- **画布渲染**：Canvas 2D（自研布局与绘制引擎）

## 从源码构建

环境要求：

- Node.js 18+ 与 npm
- Rust（stable）与 Cargo
- Windows 构建依赖：Visual Studio Build Tools（MSVC）或 MinGW-w64

```powershell
# 安装依赖
npm install

# 开发模式运行
npm run run

# 仅构建前端
npm run build

# 构建 Release 并打包便携版
npm run release
```

`npm run release` 调用 [scripts/build.ps1](scripts/build.ps1)，构建产物输出到：

- `release/Minmap-<version>-win-x64/`（`Minmap.exe` + `WebView2Loader.dll`）
- `release/Minmap-<version>-win-x64-portable.zip`

> 该脚本默认使用项目内 `.toolchain` 下的 MinGW 工具链；如果你使用 MSVC 工具链，可直接运行 `npx tauri build`。
>
> 当前使用 GNU 工具链构建，因此 `Minmap.exe` 依赖同目录的 `WebView2Loader.dll`，分发时请一并携带。

## 项目结构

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

