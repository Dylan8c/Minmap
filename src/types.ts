export type LayoutMode = 'logical-right' | 'logical-left' | 'mindmap' | 'org'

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
  /** 支路配色（挂在根节点的第一层子节点上，整条支路继承） */
  branchColor?: string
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
  /** 手动位置偏移（方向键微调），单位 px */
  offsetX?: number
  offsetY?: number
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
  title?: string
}

export interface Summary {
  id: string
  topicId: string
  title?: string
}

export interface Sheet {
  id: string
  title: string
  root: Topic
  structure: LayoutMode
  /** 连线样式（缺省为曲线） */
  edgeStyle?: EdgeStyle
  relationships?: Relationship[]
  boundaries?: Boundary[]
  summaries?: Summary[]
}

export interface MapDoc {
  sheets: Sheet[]
  activeSheetId: string
}

export type ThemeName = 'classic' | 'business' | 'fresh' | 'dark' | 'sunset' | 'minimal'

export interface ThemePalette {
  name: ThemeName
  label: string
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
  error?: string
}

/** 单个已打开文档的标签页状态 */
export interface DocTab {
  id: string
  doc: MapDoc
  path: string | null
  fileLabel: string
  dirty: boolean
  selectedId: string | null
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
      recentList(): Promise<RecentItem[]>
      recentRemove(filePath: string): Promise<RecentItem[]>
      draftGet(): Promise<Draft | null>
      draftSave(draft: Draft): Promise<boolean>
      openUrl(url: string): Promise<boolean>
      checkUpdate(): Promise<UpdateInfo>
      installUpdate(url: string, version: string): Promise<void>
      quitApp(): Promise<void>
      clipboardReadText(): Promise<string>
      clipboardWriteText(text: string): Promise<void>
    }
  }
}
