/** 界面语言偏好：跟随系统 / 简体中文 / English */
export type LangPref = 'system' | 'zh' | 'en'
export type Lang = 'zh' | 'en'

export type LayoutMode = 'logical-right' | 'logical-left' | 'mindmap' | 'org' | 'timeline' | 'fishbone'

/** 连线样式：曲线 / 直线 / 折线 */
export type EdgeStyle = 'curve' | 'straight' | 'elbow'

/** 节点形状：圆角 / 矩形 / 胶囊 / 下划线 */
export type NodeShape = 'rounded' | 'rect' | 'pill' | 'underline'

/** 拖拽落点：目标节点之前 / 之后（作为同级排序）或作为其子节点 */
export type DropPosition = 'before' | 'after' | 'child'

export interface TopicStyle {
  /** 节点填充色 */
  fill?: string
  /** 文字颜色 */
  color?: string
  bold?: boolean
  italic?: boolean
  /** 字号（px） */
  fontSize?: number
  /** 节点形状 */
  shape?: NodeShape
  /** 节点字体（FONT_OPTIONS 中的 id） */
  fontFamily?: string
  /** 支路配色（挂在根节点的第一层子节点上，整条支路继承） */
  branchColor?: string
}

/** 任务型节点：勾选状态 / 进度 / 负责人 / 截止日期 */
export interface TopicTask {
  /** 是否已完成 */
  done?: boolean
  /** 进度百分比（0~100） */
  progress?: number
  /** 负责人 */
  assignee?: string
  /** 截止日期（YYYY-MM-DD） */
  due?: string
}

/** 节点图片：内存中为 dataURL，落盘后为 .xmind 内的资源路径 */
export interface TopicImage {
  src: string
  /** 资源在 .xmind 内的路径（保存后回填） */
  path?: string
  width?: number
  height?: number
}

/** 节点附件 */
export interface TopicAttachment {
  id: string
  name: string
  /** 内存中为 dataURL，落盘后为 .xmind 内的资源路径 */
  data?: string
  path?: string
  size?: number
}

export interface Topic {
  id: string
  title: string
  children: Topic[]
  collapsed?: boolean
  note?: string
  /** 超链接 */
  href?: string
  /** 标签 */
  labels?: string[]
  /** 节点图标（emoji） */
  icon?: string
  style?: TopicStyle
  /** 任务型节点属性 */
  task?: TopicTask
  /** 节点图片 */
  image?: TopicImage
  /** 附件列表 */
  attachments?: TopicAttachment[]
  /** 手动调整的节点宽度（px），缺省按内容自动 */
  width?: number
  /** 手动拖动后的位置偏移（px），其下级节点会随布局一起跟随 */
  offsetX?: number
  offsetY?: number
  /** 独立的中心主题（可自由摆放在主中心主题之外）；此时 offsetX/offsetY 为其根节点左上角的世界坐标 */
  floatingCenter?: boolean
}

export interface Relationship {
  id: string
  from: string
  to: string
  label?: string
}

export interface Boundary {
  id: string
  topicId: string
  /** 多选分组时包含的全部根节点 id（topicId 为其中第一个） */
  topicIds?: string[]
  title?: string
}

export interface Summary {
  id: string
  topicId: string
  /** 多选概要时包含的全部根节点 id（topicId 为其中第一个） */
  topicIds?: string[]
  title?: string
}

export interface Sheet {
  id: string
  title: string
  root: Topic
  structure: LayoutMode
  /** 连线样式（缺省为曲线） */
  edgeStyle?: EdgeStyle
  /** 连线粗细（px，缺省 1.6） */
  edgeWidth?: number
  /** 画布默认字体（FONT_OPTIONS 中的 id） */
  fontFamily?: string
  relationships?: Relationship[]
  boundaries?: Boundary[]
  summaries?: Summary[]
}

export interface MapDoc {
  sheets: Sheet[]
  activeSheetId: string
}

/** 主题名：内置主题（classic 等）或自定义主题包 id（custom:xxx） */
export type ThemeName = string

export interface ThemePalette {
  name: ThemeName
  label: string
  labelEn?: string
  dark: boolean
  canvasBg: string
  grid: string
  rootFill: string
  rootText: string
  branchColors: string[]
  nodeBg: string
  nodeText: string
  edge: string
  shadow: string
  selection: string
  toggleBg: string
  toggleText: string
}

/** 打开 XMind 文件的结果（解析在 Rust 侧完成） */
export interface XmindOpenResult {
  ok: boolean
  path?: string
  name?: string
  doc?: MapDoc
  error?: string
}

export interface SaveResult {
  ok: boolean
  path?: string
  name?: string
  canceled?: boolean
  error?: string
}

export interface RecentItem {
  path: string
  name: string
  openedAt: number
  /** 文件当前是否仍存在（由后端按需检测，不落盘） */
  exists?: boolean
}

/** 旧版程序目录检测结果（用于启动后提示重命名为固定目录） */
export interface LegacyFolderInfo {
  oldDir: string
  newDir: string
  exeName: string
}

export interface ReleaseInfo {
  tag: string
  version: string
  name: string
  notes: string
  publishedAt: string
}

export interface VersionList {
  currentVersion: string
  releases: ReleaseInfo[]
  offlineCheck?: boolean
  error?: string
}

export interface UpdateInfo {
  available: boolean
  currentVersion: string
  version: string
  name: string
  notes: string
  downloadUrl?: string | null
  assetName?: string | null
  size: number
  publishedAt: string
  /** 联网失败时基于上次成功检查记录判断为已是最新版 */
  offlineCheck?: boolean
  error?: string
}

/** MCP 客户端接入信息（由 Rust 侧同一可执行文件的 --mcp 模式提供 stdio 服务） */
export interface McpInfo {
  command: string
  args: string[]
  configJson: string
  dataDir: string
  version: string
}

/** 草稿/快照上传时附带的去重资产包：hash → dataURL（仅包含后端尚未保存的图片/附件） */
export interface AssetBundle {
  assets?: Record<string, string>
}

/** MCP 写入权限设置 */
export interface McpSettings {
  allowWrite: boolean
}

/** MCP 调用记录（AI 连接 / 工具调用详情，由 --mcp 进程写入本地） */
export interface McpCallLog {
  time: number
  tool: string
  ok: boolean
  detail: string
}

/** 单个已打开文档的标签页状态 */
export interface DocTab {
  id: string
  doc: MapDoc
  path: string | null
  fileLabel: string
  dirty: boolean
  selectedId: string | null
  /** 当前选中的多个节点（含主选中节点）；旧草稿可能没有该字段 */
  selectedIds?: string[]
  past: MapDoc[]
  future: MapDoc[]
  viewNonce?: number
}

export interface Draft {
  doc: MapDoc
  path: string | null
  fileLabel: string
  dirty: boolean
  /** 文档已关闭（不显示编辑区），保留空状态 */
  closed?: boolean
  /** 多标签页持久化（不保存撤销/重做历史） */
  tabs?: DocTab[]
  activeTabId?: string | null
}

/** 本地自动保存的历史快照元信息 */
export interface SnapshotMeta {
  id: string
  time: number
  label: string
  tabCount: number
  sheetCount: number
  nodeCount: number
}

/** 快照中保存的单个标签页内容 */
export interface SnapshotTab {
  id?: string
  path: string | null
  fileLabel: string
  dirty?: boolean
  doc: MapDoc
}

/** 快照写入 payload */
export interface SnapshotPayload {
  tabs: SnapshotTab[]
  activeTabId: string | null
}

/** 读取到的完整快照内容 */
export interface SnapshotData extends SnapshotPayload, SnapshotMeta {}

/** 历史快照存储位置设置 */
export interface SnapshotSettings {
  /** 用户自定义目录；null 表示使用默认目录 */
  snapshotDir: string | null
  /** 当前实际生效的快照目录 */
  effectiveDir: string
  /** 默认目录（应用数据目录下 snapshots） */
  defaultDir: string
  /** 是否使用自定义目录 */
  custom: boolean
}

declare global {
  interface Window {
    api: {
      openXmindDialog(): Promise<XmindOpenResult | null>
      openXmindPath(filePath: string): Promise<XmindOpenResult>
      saveXmind(args: {
        path?: string | null
        name?: string
        doc: MapDoc
        saveAs?: boolean
      }): Promise<SaveResult>
      exportPng(dataUrl: string, suggestedName?: string): Promise<{ ok: boolean; path?: string; error?: string; canceled?: boolean }>
      /** 导出任意格式文件（SVG / Markdown / OPML / PDF / 主题包），内容以 base64 传入 */
      exportFile(args: {
        base64: string
        name: string
        ext: string
        filterLabel: string
      }): Promise<{ ok: boolean; path?: string; error?: string; canceled?: boolean }>
      /** 选择文本文件并读取内容（Markdown / OPML 导入） */
      importTextDialog(): Promise<{ path: string; name: string; content: string } | null>
      /** 选择本地图片文件并读取为 dataURL（用于节点插图） */
      pickImageDialog(): Promise<{ ok: boolean; dataUrl?: string; name?: string; canceled?: boolean; error?: string }>
      /** 读取指定路径的本地图片文件为 dataURL（用于拖拽插图） */
      readImageFile(filePath: string): Promise<{ ok: boolean; dataUrl?: string; name?: string; error?: string }>
      recentList(): Promise<RecentItem[]>
      recentRemove(filePath: string): Promise<RecentItem[]>
      draftGet(): Promise<Draft | null>
      draftSave(draft: Draft & AssetBundle): Promise<boolean>
      /** 列出本地已保存的图片/附件资产 hash */
      assetsList(): Promise<string[]>
      /** 保存一条自动历史快照 */
      snapshotSave(payload: SnapshotPayload & AssetBundle): Promise<SnapshotMeta | null>
      /** 列出本地历史快照（按时间倒序） */
      snapshotList(): Promise<SnapshotMeta[]>
      /** 读取指定快照的完整内容 */
      snapshotGet(id: string): Promise<SnapshotData | null>
      snapshotSettings(): Promise<SnapshotSettings | null>
      snapshotChooseDir(): Promise<SnapshotSettings | null>
      snapshotResetDir(): Promise<SnapshotSettings | null>
      /** 清空全部历史快照，返回删除数量 */
      snapshotClear(): Promise<number>
      openUrl(url: string): Promise<boolean>
      takeLaunchFile(): Promise<string | null>
      legacyFolderInfo(): Promise<LegacyFolderInfo | null>
      migrateLegacyFolder(): Promise<void>
      checkUpdate(): Promise<UpdateInfo>
      listVersions(): Promise<VersionList>
      installVersion(version: string): Promise<void>
      installUpdate(url: string, version: string): Promise<void>
      quitApp(): Promise<void>
      clipboardReadText(): Promise<string>
      clipboardWriteText(text: string): Promise<void>
      /** 读取系统剪贴板中的图片（截图/复制图片/复制图片文件），无图片时返回 null */
      clipboardReadImage(): Promise<string | null>
      /** MCP 服务接入信息（--mcp stdio 服务） */
      mcpInfo(): Promise<McpInfo>
      /** 读取 MCP 写入权限开关 */
      mcpGetSettings(): Promise<McpSettings>
      /** 设置 MCP 写入权限开关（持久化到本地，命令行 MCP 进程即时生效） */
      mcpSetSettings(allowWrite: boolean): Promise<McpSettings>
      /** 读取最近 MCP 连接与工具调用记录 */
      mcpCallLog(): Promise<McpCallLog[]>
      /** 清空 AI 连接与调用记录，返回清空前的记录数量 */
      mcpClearCallLog(): Promise<number>
      /** 回传应用侧执行写工具的结果 */
      mcpRespond(id: string, ok: boolean, text: string | null, error: string | null): Promise<void>
    }
  }
}
