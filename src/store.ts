import { create } from 'zustand'
import type {
  Boundary,
  DocTab,
  Draft,
  DropPosition,
  EdgeStyle,
  Lang,
  LangPref,
  LayoutMode,
  MapDoc,
  RecentItem,
  Sheet,
  SnapshotMeta,
  Summary,
  ThemeName,
  Topic,
  TopicAttachment,
  TopicImage,
  TopicStyle,
  TopicTask,
  XmindOpenResult,
} from './types'
import { resolveLang, setRuntimeLang, t as tr } from './lib/lang'
import { loadImageMeta } from './lib/images'
import {
  groupRootIds,
  cleanStyle,
  cloneDoc,
  createBlankDoc,
  createSheet,
  createTopic,
  findBranchRoot,
  findParent,
  findTopic,
  getActiveSheet,
  hasStyle,
  isDescendant,
  normalizeTopic,
  uid,
} from './lib/tree'
import { applyTheme, isThemeName } from './lib/themes'
import { FONT_IDS } from './lib/fonts'
import { buildDocFromTemplate } from './lib/templates'
import { parseMarkdownOutline, parseOpmlOutline } from './lib/markdown'
import { confirmStoredAssets, prepareForStorage } from './lib/assets'

const PREFS_KEY = 'minmap-prefs'
const HISTORY_LIMIT = 80
const AUTOSAVE_INTERVAL = 45000
/** 自动历史快照最短间隔：文档有变化时最多每分钟生成一份本地快照 */
const SNAPSHOT_INTERVAL = 60000

/** 从外框 / 概要的根节点列表中剔除被删除的节点，无剩余根节点时一并移除 */
function dropGroupRoots<T extends { topicId: string; topicIds?: string[] }>(list: T[], removed: Set<string>): T[] {
  const out: T[] = []
  for (const item of list) {
    const roots = groupRootIds(item)
    const kept = roots.filter((id) => !removed.has(id))
    if (!kept.length) continue
    if (kept.length === roots.length) {
      out.push(item)
      continue
    }
    const next: { topicId: string; topicIds?: string[] } = { ...item, topicId: kept[0] }
    if (kept.length > 1) next.topicIds = kept
    else delete next.topicIds
    out.push(next as T)
  }
  return out
}

interface Prefs {
  theme: ThemeName
  /** true：滚轮直接缩放（Ctrl+滚轮也缩放）；false：滚轮平移 */
  wheelZoom: boolean
  /** 已保存过的文件定时自动保存 */
  autoSave: boolean
  /** 界面语言偏好 */
  lang: LangPref
}

const DEFAULT_PREFS: Prefs = { theme: 'classic', wheelZoom: false, autoSave: true, lang: 'system' }

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (raw) {
      const p = JSON.parse(raw)
      return {
        theme: isThemeName(p.theme) ? p.theme : DEFAULT_PREFS.theme,
        wheelZoom: typeof p.wheelZoom === 'boolean' ? p.wheelZoom : DEFAULT_PREFS.wheelZoom,
        autoSave: typeof p.autoSave === 'boolean' ? p.autoSave : DEFAULT_PREFS.autoSave,
        lang: p.lang === 'zh' || p.lang === 'en' || p.lang === 'system' ? p.lang : DEFAULT_PREFS.lang,
      }
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_PREFS }
}

function persistPrefs(p: Prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p))
  } catch {
    /* ignore */
  }
}

function normalizeDoc(doc: MapDoc): MapDoc {
  const sheets = (doc.sheets || [])
    .filter((s) => s && s.root)
    .map((s) => {
      const clean: Sheet = {
        id: s.id,
        title: s.title || tr('画布', 'Canvas'),
        // 兼容 0.2.4 期间保存的 branch 结构，统一归并为思维导图
        structure: ((s.structure as string | undefined) === 'branch' ? 'mindmap' : s.structure || 'logical-right') as LayoutMode,
        root: normalizeTopic(s.root),
      }
      if (s.edgeStyle === 'straight' || s.edgeStyle === 'elbow') clean.edgeStyle = s.edgeStyle
      if (typeof s.edgeWidth === 'number' && Number.isFinite(s.edgeWidth) && s.edgeWidth > 0) {
        const w = Math.max(0.8, Math.min(8, s.edgeWidth))
        if (Math.abs(w - 1.6) > 0.01) clean.edgeWidth = w
      }
      if (s.fontFamily && typeof s.fontFamily === 'string' && s.fontFamily !== 'default' && FONT_IDS.has(s.fontFamily)) {
        clean.fontFamily = s.fontFamily
      }
      if (Array.isArray(s.relationships)) {
        const rels = s.relationships
          .filter((r) => r && r.id && r.from && r.to)
          .map((r) => ({ id: r.id, from: r.from, to: r.to, ...(r.label && r.label.trim() ? { label: r.label.trim() } : {}) }))
        if (rels.length) clean.relationships = rels
      }
      if (Array.isArray(s.boundaries)) {
        const bs = s.boundaries
          .filter((b) => b && b.id && b.topicId)
          .map((b) => {
            const ids = Array.isArray(b.topicIds)
              ? b.topicIds.filter((id): id is string => typeof id === 'string' && !!id)
              : []
            return {
              id: b.id,
              topicId: b.topicId,
              ...(ids.length > 1 ? { topicIds: ids } : {}),
              ...(b.title && b.title.trim() ? { title: b.title.trim() } : {}),
            }
          })
        if (bs.length) clean.boundaries = bs
      }
      if (Array.isArray(s.summaries)) {
        const ss = s.summaries
          .filter((x) => x && x.id && x.topicId)
          .map((x) => {
            const ids = Array.isArray(x.topicIds)
              ? x.topicIds.filter((id): id is string => typeof id === 'string' && !!id)
              : []
            return {
              id: x.id,
              topicId: x.topicId,
              ...(ids.length > 1 ? { topicIds: ids } : {}),
              ...(x.title && x.title.trim() ? { title: x.title.trim() } : {}),
            }
          })
        if (ss.length) clean.summaries = ss
      }
      return clean
    })
  const safeSheets = sheets.length ? sheets : createBlankDoc(false).sheets
  const active = safeSheets.some((s) => s.id === doc.activeSheetId) ? doc.activeSheetId : safeSheets[0].id
  return { sheets: safeSheets, activeSheetId: active }
}

const AUTOSAVE_DEBOUNCE = 1500
let draftTimer: ReturnType<typeof setTimeout> | null = null
let autoSaveTimer: ReturnType<typeof setInterval> | null = null
let autoSaveDebounceTimer: ReturnType<typeof setTimeout> | null = null
let autoSaving = false
let autoSaveRequested = false
let lastAutoSaveError: string | null = null
let saveQueue: Promise<void> = Promise.resolve()
let lastSnapshotAt = 0
let lastSnapshotSig = ''
let draftRevision = 0
let snapshotQueue: Promise<unknown> = Promise.resolve()

/** 快照保存串行执行，避免并发写入同一个快照签名与历史列表 */
function enqueueSnapshot<T>(task: () => Promise<T>): Promise<T> {
  const run = snapshotQueue.then(task, task)
  snapshotQueue = run.then(
    () => {},
    () => {},
  )
  return run
}

/** 所有写回 .xmind 的操作串行执行，避免自动保存与手动保存同时覆盖同一文件 */
function enqueueSave<T>(task: () => Promise<T>): Promise<T> {
  const run = saveQueue.then(task, task)
  saveQueue = run.then(
    () => {},
    () => {},
  )
  return run
}

type SaveChoice = 'save' | 'discard' | 'cancel'
let promptResolver: ((choice: SaveChoice) => void) | null = null
let tabSeq = 0
const newTabId = () => `tab-${Date.now().toString(36)}-${++tabSeq}`

/** 节点剪贴板：带前缀的 JSON（支持单个或多个节点），写入系统剪贴板后可跨窗口/跨文件粘贴 */
const CLIP_PREFIX = 'MINMAP_TOPIC_V1:'
let topicClipboard: Topic[] | null = null

/** 把待选列表整理成有效选区：过滤不存在的节点、去重，并保证主选中节点始终在选区内 */
function normalizeSelection(
  doc: MapDoc,
  ids: string[] | undefined | null,
  primary: string | null | undefined,
): { selectedId: string; selectedIds: string[] } {
  const sheet = getActiveSheet(doc)
  const valid: string[] = []
  for (const id of ids || []) {
    if (valid.includes(id)) continue
    if (id === primary || findTopic(sheet.root, id)) valid.push(id)
  }
  const p = primary && findTopic(sheet.root, primary) ? primary : valid[0] || sheet.root.id
  if (!valid.includes(p)) valid.unshift(p)
  return { selectedId: p, selectedIds: valid }
}

/** 对单个节点应用样式补丁（null 表示清除全部自定义样式） */
function applyTopicStyle(topic: Topic, patch: Partial<TopicStyle> | null) {
  if (patch === null) {
    delete topic.style
    return
  }
  const merged: TopicStyle = cleanStyle({ ...(topic.style || {}), ...patch } as TopicStyle)
  for (const key of Object.keys(patch) as (keyof TopicStyle)[]) {
    if (patch[key] === undefined) delete (merged as Record<string, unknown>)[key]
  }
  if (hasStyle(merged)) topic.style = merged
  else delete topic.style
}

/** 深拷贝子树并重新分配全部 id，避免粘贴后与源节点 id 冲突 */
function reIdTopic(topic: Topic): Topic {
  const copy = structuredClone(topic)
  const walk = (t: Topic) => {
    t.id = uid()
    t.children.forEach(walk)
  }
  walk(copy)
  return copy
}

function parseClipboardTopics(text: string | null | undefined): Topic[] {
  if (!text || !text.startsWith(CLIP_PREFIX)) return []
  try {
    const parsed = JSON.parse(text.slice(CLIP_PREFIX.length)) as Topic | Topic[]
    const list = Array.isArray(parsed) ? parsed : [parsed]
    if (list.length && list.every((t) => t && typeof t.title === 'string' && Array.isArray(t.children))) {
      return list
    }
  } catch {
    /* 忽略损坏的剪贴板内容 */
  }
  return []
}

function createTab(doc: MapDoc, path: string | null, fileLabel: string, dirty = false): DocTab {
  const rootId = getActiveSheet(doc).root.id
  return {
    id: newTabId(),
    doc,
    path,
    fileLabel,
    dirty,
    selectedId: rootId,
    selectedIds: [rootId],
    past: [],
    future: [],
  }
}

interface AppState {
  doc: MapDoc
  /** 是否打开了文档；false 时工作区显示空状态 */
  hasDoc: boolean
  path: string | null
  fileLabel: string
  dirty: boolean
  selectedId: string | null
  /** 当前选中的所有节点 id（含 selectedId 这个主选中节点） */
  selectedIds: string[]
  theme: ThemeName
  wheelZoom: boolean
  autoSave: boolean
  /** 界面语言偏好与解析后的当前语言 */
  langPref: LangPref
  lang: Lang
  focusMode: boolean
  /** 本地自动保存的历史快照列表 */
  snapshots: SnapshotMeta[]
  lastAutoSave: number | null
  /** 最近一次自动保存失败原因（成功后清空） */
  autoSaveError: string | null
  /** 顶部横幅提示（例如已恢复草稿） */
  notice: string | null
  sidebarOpen: boolean
  recent: RecentItem[]
  past: MapDoc[]
  future: MapDoc[]
  /** 视图重置信号（新建/打开/切画布/切结构时变化，触发适应画布） */
  viewNonce: number
  /** 折叠/展开节点后触发视图锚定，保持该节点在屏幕上的位置不跳动 */
  focusNonce: number
  /** 请求进入画布内联编辑（编辑按钮 / F2 触发） */
  editRequest: { id: string; nonce: number } | null
  /** 请求打开节点属性面板（备注 / 链接 / 标签） */
  metaRequest: { id: string; nonce: number } | null
  ready: boolean
  /** 未保存提示文案（非空时显示 保存 / 不保存 / 取消 弹窗） */
  savePrompt: string | null
  /** 已打开的文件标签页（当前激活标签的实时状态同步保存在顶层字段中） */
  tabs: DocTab[]
  activeTabId: string | null

  init(): Promise<void>
  refreshRecent(): Promise<void>
  setTheme(theme: ThemeName): void
  setWheelZoom(on: boolean): void
  setAutoSave(on: boolean): void
  setLangPref(pref: LangPref): void
  toggleFocusMode(on?: boolean): void
  refreshSnapshots(): Promise<void>
  saveSnapshotNow(): Promise<void>
  clearSnapshots(): Promise<number>
  restoreSnapshot(id: string): Promise<boolean>
  dismissNotice(): void
  toggleSidebar(): void

  /** 有未保存修改时弹出三选一提示；返回 true 表示可以继续（已保存或选择不保存） */
  ensureSaved(): Promise<boolean>
  /** 立即把当前状态写入草稿（关闭窗口前调用） */
  flushDraft(): Promise<void>
  /** 关闭窗口前检查所有标签页的未保存修改 */
  ensureAllSaved(): Promise<boolean>
  answerSavePrompt(choice: SaveChoice): void
  newDoc(): Promise<void>
  /** 按模板新建文档（模板 id 见 lib/templates） */
  newDocFromTemplate(templateId: string): Promise<void>
  /** 导入 Markdown / OPML 大纲，生成新的标签页 */
  importOutline(): Promise<void>
  closeDoc(): Promise<void>
  closeTab(id: string): Promise<void>
  switchTab(id: string): void
  reorderTabs(fromId: string, toId: string): void
  openFromDialog(): Promise<void>
  openPath(filePath: string): Promise<void>
  save(saveAs?: boolean): Promise<boolean>
  exportPng(dataUrl: string): Promise<void>
  removeRecent(filePath: string): Promise<void>

  undo(): void
  redo(): void

  selectTopic(id: string): void
  /** 直接设置多选节点集合（框选使用） */
  selectTopics(ids: string[], primary?: string): void
  /** Ctrl/Cmd+点击：切换节点是否加入多选 */
  toggleTopicSelection(id: string): void
  /** 批量设置节点样式（支持按节点深度动态计算补丁） */
  setTopicsStyle(
    ids: string[],
    patch: Partial<TopicStyle> | null | ((topic: Topic, depth: number) => Partial<TopicStyle> | null),
  ): void
  /** 批量设置/清除节点图标 */
  setTopicsIcon(ids: string[], icon: string | null): void
  /** 批量删除节点（自动过滤根节点与已被祖先覆盖的节点，并清理相关装饰） */
  deleteTopics(ids: string[]): void
  /** 设置节点的手动位置偏移（px，用于拖动节点自由摆放，下级一起跟随） */
  setTopicOffset(id: string, x: number, y: number): void
  /** 批量按位移量移动节点（多选拖动，一次撤销） */
  moveTopicsOffset(ids: string[], dx: number, dy: number): void
  /** 清除整张画布所有手动位置，恢复自动布局 */
  resetAllOffsets(): void
  /** 展开目标节点的所有折叠祖先并选中它（搜索定位用，不标记文档为已修改） */
  revealTopic(id: string): void
  requestEdit(id: string): void
  requestMetaEdit(id: string): void
  copySelected(): boolean
  cutSelected(): void
  pasteClipboard(): Promise<boolean>
  setTopicIcon(id: string, icon: string | null): void
  setTopicMeta(id: string, meta: { note: string; href: string; labels: string[] }): void
  /** 更新任务属性；patch 为 null 时移除任务的属性（保留空节点） */
  setTopicTask(id: string, patch: Partial<TopicTask> | null): void
  /** 设置 / 移除节点图片（src 为 dataURL） */
  setTopicImage(id: string, image: TopicImage | null): void
  /** 通过系统文件对话框为节点插入图片（默认当前选中节点） */
  insertImageFromDialog(topicId?: string): Promise<boolean>
  /** 从本地文件路径读取图片并插入节点（默认当前选中节点） */
  insertImageFromFile(filePath: string, topicId?: string): Promise<boolean>
  /** 从 dataURL 插入图片到节点并自动计算展示尺寸 */
  insertImageFromDataUrl(dataUrl: string, topicId?: string): Promise<boolean>
  /** 追加附件 */
  addAttachments(id: string, list: TopicAttachment[]): void
  removeAttachment(id: string, attachmentId: string): void
  /** 整体替换节点附件列表（属性面板保存时使用） */
  setTopicAttachments(id: string, list: TopicAttachment[]): void
  expandToLevel(id: string, level: number): void
  expandAll(): void
  collapseAll(): void
  addChild(parentId: string | null, title: string): string | null
  addSibling(id: string, title: string): string | null
  /** 在主中心主题之外新建一个独立中心主题（offsetX/offsetY 为其根节点左上角世界坐标） */
  addCenterTopic(offsetX: number, offsetY: number, title?: string): string | null
  renameTopic(id: string, title: string): void
  /** 在指定父节点下插入整棵子树（MCP 批量大纲写入，一次撤销） */
  insertSubtree(parentId: string, root: Topic): string | null
  /** 把模板作为一个新画布加入当前文档 */
  addSheetFromTemplate(templateId: string): string | null
  deleteTopic(id: string): void
  toggleCollapse(id: string): void
  setTopicStyle(id: string, patch: Partial<TopicStyle> | null): void
  /** 提交节点宽度；传 null 恢复按内容自动 */
  setTopicWidth(id: string, width: number | null): void
  setBranchColor(topicId: string, color: string | undefined): void
  resetTopicOffset(id: string): void
  moveTopic(id: string, newParentId: string): boolean
  moveTopicTo(id: string, targetId: string, position: DropPosition): boolean
  setStructure(mode: LayoutMode): void
  setEdgeStyle(mode: EdgeStyle): void
  setEdgeWidth(width: number): void
  /** 设置画布默认字体（null 恢复默认无衬线） */
  setSheetFont(family: string | null): void
  /** 把字体应用到全部节点（清除单节点字体覆盖，统一使用画布字体） */
  setAllFontFamily(family: string | null): void

  addRelationship(from: string, to: string, label?: string): string | null
  updateRelationship(id: string, label: string): void
  removeRelationship(id: string): void
  addBoundary(topicIds: string[], title?: string): void
  removeBoundaryByTopic(topicId: string): void
  /** 修改外框标题（空字符串表示清除标题） */
  setBoundaryTitle(id: string, title: string): void
  addSummary(topicIds: string[], title?: string): void
  removeSummaryByTopic(topicId: string): void
  /** 修改概要文字（空字符串表示恢复默认「概要」） */
  setSummaryTitle(id: string, title: string): void

  /** 替换节点标题/备注中的文字；targetId 为 null 时替换全部匹配 */
  replaceText(query: string, replacement: string, targetId: string | null): number

  setSheetTitle(sheetId: string, title: string): void
  addSheet(): void
  deleteSheet(sheetId: string): void
  setActiveSheet(sheetId: string): void
}

const bootPrefs = loadPrefs()
setRuntimeLang(resolveLang(bootPrefs.lang))
const initialDoc = createBlankDoc(true)
const initialTab = createTab(initialDoc, null, tr('未命名', 'Untitled'))

export const useStore = create<AppState>((set, get) => {
  const savePrefs = () => {
    const s = get()
    persistPrefs({ theme: s.theme, wheelZoom: s.wheelZoom, autoSave: s.autoSave, lang: s.langPref })
  }

  const scheduleAutoSaveSoon = () => {
    if (autoSaveDebounceTimer) clearTimeout(autoSaveDebounceTimer)
    autoSaveDebounceTimer = setTimeout(() => {
      autoSaveDebounceTimer = null
      void runAutoSave()
    }, AUTOSAVE_DEBOUNCE)
  }

  /** 自动保存：仅保存已有磁盘路径且存在修改的标签页；失败时保留 dirty 并提示，不丢修改 */
  const runAutoSave = async () => {
    const s0 = get()
    if (!s0.autoSave || promptResolver) return
    if (autoSaving) {
      autoSaveRequested = true
      return
    }
    const targetIds = s0.tabs.filter((t) => t.dirty && t.path).map((t) => t.id)
    if (targetIds.length === 0) return
    autoSaving = true
    let savedAny = false
    let firstError: string | null = null
    try {
      for (const tabId of targetIds) {
        await enqueueSave(async () => {
          const cur = get()
          const tab = cur.tabs.find((t) => t.id === tabId)
          if (!tab || !tab.dirty || !tab.path) return
          const snapshot = tab.doc
          const res = await window.api.saveXmind({
            path: tab.path,
            name: tab.fileLabel,
            doc: normalizeDoc(snapshot),
            saveAs: false,
          })
          if (!res.ok) {
            firstError = firstError || res.error || tr('写入文件失败', 'Failed to write file')
            return
          }
          const after = get()
          let found = false
          const tabs = after.tabs.map((t) => {
            if (t.id !== tabId) return t
            found = true
            // 保存期间若又有新修改，保留 dirty，稍后继续写盘
            return {
              ...t,
              path: res.path || t.path,
              fileLabel: res.name || t.fileLabel,
              dirty: t.doc !== snapshot,
            }
          })
          if (!found) return
          const active = tabs.find((t) => t.id === after.activeTabId)
          set(active ? { tabs, path: active.path, fileLabel: active.fileLabel, dirty: active.dirty } : { tabs })
          savedAny = true
        })
      }
      if (savedAny) {
        set({ lastAutoSave: Date.now(), autoSaveError: null })
        scheduleDraft()
      }
      if (firstError) {
        set({ autoSaveError: firstError })
        if (lastAutoSaveError !== firstError) {
          lastAutoSaveError = firstError
          set({
            notice: tr(
              `自动保存失败：${firstError}。修改仍保留在文档中，请检查磁盘空间或权限后手动保存。`,
              `Auto-save failed: ${firstError}. Your changes are still in the document — check disk space or permissions, then save manually.`,
            ),
          })
        }
      } else {
        lastAutoSaveError = null
      }
    } finally {
      autoSaving = false
      if (autoSaveRequested) {
        autoSaveRequested = false
        scheduleAutoSaveSoon()
      } else if (savedAny && get().tabs.some((t) => t.dirty && t.path)) {
        // 保存过程中又产生了新修改，继续下一轮
        scheduleAutoSaveSoon()
      }
    }
  }

  const configureAutoSave = (enabled: boolean) => {
    if (autoSaveTimer) {
      clearInterval(autoSaveTimer)
      autoSaveTimer = null
    }
    if (autoSaveDebounceTimer) {
      clearTimeout(autoSaveDebounceTimer)
      autoSaveDebounceTimer = null
    }
    if (enabled) {
      autoSaveTimer = setInterval(() => {
        void runAutoSave()
      }, AUTOSAVE_INTERVAL)
    }
  }

  const buildSnapshotPayload = () => {
    const s = get()
    return {
      tabs: s.tabs.map((t) => ({
        id: t.id,
        path: t.path,
        fileLabel: t.fileLabel,
        dirty: t.dirty,
        doc: t.doc,
      })),
      activeTabId: s.activeTabId,
    }
  }

  /** 剥离图片/附件 dataURL 并保存快照；签名基于剥离后的轻量 JSON，避免常驻大字符串 */
  const persistSnapshot = async (payload: ReturnType<typeof buildSnapshotPayload>) => {
    const prepared = await prepareForStorage(payload)
    const sig = JSON.stringify(prepared.value)
    if (sig === lastSnapshotSig) return null
    const stored = prepared.assets ? { ...prepared.value, assets: prepared.assets } : prepared.value
    const meta = await window.api.snapshotSave(stored)
    if (!meta) return null
    confirmStoredAssets(prepared)
    lastSnapshotSig = sig
    return meta
  }

  /** 文档有变化时按固定间隔写入一条本地历史快照 */
  const maybeSnapshot = () => {
    const s = get()
    if (!s.hasDoc || s.tabs.length === 0) return
    const now = Date.now()
    if (now - lastSnapshotAt < SNAPSHOT_INTERVAL) return
    lastSnapshotAt = now
    const payload = buildSnapshotPayload()
    void enqueueSnapshot(() => persistSnapshot(payload)).then((meta) => {
      if (!meta) return
      set((cur) => ({ snapshots: [meta, ...cur.snapshots.filter((x) => x.id !== meta.id)].slice(0, 20) }))
    })
  }

  const buildDraft = (): Draft => {
    const s = get()
    // 草稿不保存撤销/重做历史，避免 store.json 过大
    const tabs = s.tabs.map((t) => ({ ...t, past: [], future: [] }))
    const closed = !s.hasDoc || tabs.length === 0
    return {
      // 空状态下不把已丢弃的文档内容写进草稿
      doc: closed ? createBlankDoc(false) : s.doc,
      path: closed ? null : s.path,
      fileLabel: closed ? tr('未命名', 'Untitled') : s.fileLabel,
      dirty: closed ? false : s.dirty,
      closed,
      tabs,
      activeTabId: s.activeTabId,
    }
  }

  const persistDraft = async (draft: Draft, revision: number) => {
    const prepared = await prepareForStorage(draft)
    // 准备或防抖期间又有新的编辑/立即落盘，丢弃过期草稿
    if (revision !== draftRevision) return
    const stored = prepared.assets ? { ...prepared.value, assets: prepared.assets } : prepared.value
    const ok = await window.api.draftSave(stored)
    if (ok) confirmStoredAssets(prepared)
  }

  const writeDraft = async () => {
    draftRevision++
    await persistDraft(buildDraft(), draftRevision)
  }

  const scheduleDraft = () => {
    const revision = ++draftRevision
    if (draftTimer) clearTimeout(draftTimer)
    draftTimer = setTimeout(() => {
      draftTimer = null
      void persistDraft(buildDraft(), revision)
      maybeSnapshot()
    }, 300)
    const s = get()
    if (s.autoSave && s.tabs.some((t) => t.dirty && t.path)) scheduleAutoSaveSoon()
  }

  /** 立即落盘草稿：关闭窗口或丢弃修改后调用，避免防抖窗口内的旧内容残留 */
  const flushDraft = async () => {
    if (draftTimer) {
      clearTimeout(draftTimer)
      draftTimer = null
    }
    await writeDraft()
  }

  const ensureSelection = (doc: MapDoc, id: string | null): string => {
    const sheet = getActiveSheet(doc)
    if (id && findTopic(sheet.root, id)) return id
    return sheet.root.id
  }

  /** 更新当前激活标签页，并同步顶层镜像字段 */
  const patchActive = (patch: Partial<DocTab>, extra: Partial<AppState> = {}) => {
    const s = get()
    const id = s.activeTabId
    const nextPatch: Partial<DocTab> = { ...patch }
    // 只传了 selectedId 时默认单选；批量操作会显式同时传 selectedIds 以保留多选
    if ('selectedId' in patch && !('selectedIds' in patch)) {
      nextPatch.selectedIds = patch.selectedId ? [patch.selectedId] : []
    }
    const tabs = id ? s.tabs.map((t) => (t.id === id ? { ...t, ...nextPatch } : t)) : s.tabs
    set({ ...nextPatch, tabs, ...extra } as Partial<AppState>)
  }

  /** 切换到指定标签页并把其状态加载到顶层字段 */
  const activateTab = (tab: DocTab, tabs: DocTab[], extra: Partial<AppState> = {}) => {
    const doc = tab.doc
    const sel = normalizeSelection(tab.doc, tab.selectedIds, tab.selectedId)
    set({
      tabs,
      activeTabId: tab.id,
      doc,
      hasDoc: true,
      path: tab.path,
      fileLabel: tab.fileLabel,
      dirty: tab.dirty,
      selectedId: sel.selectedId,
      selectedIds: sel.selectedIds,
      past: tab.past,
      future: tab.future,
      viewNonce: Date.now(),
      ...extra,
    })
  }

  const commit = (next: MapDoc, selectedId?: string | null, history = true, selectedIds?: string[]) => {
    const cur = get()
    const newPast = history ? [...cur.past.slice(-(HISTORY_LIMIT - 1)), cloneDoc(cur.doc)] : cur.past
    let sel: { selectedId: string; selectedIds: string[] }
    if (selectedId === undefined) {
      sel = normalizeSelection(next, cur.selectedIds, cur.selectedId)
    } else {
      const primary = ensureSelection(next, selectedId)
      sel = selectedIds ? normalizeSelection(next, selectedIds, primary) : { selectedId: primary, selectedIds: [primary] }
    }
    patchActive({
      doc: next,
      past: newPast,
      future: [],
      dirty: true,
      selectedId: sel.selectedId,
      selectedIds: sel.selectedIds,
    })
    scheduleDraft()
  }

  const applyOpenResult = (res: XmindOpenResult | null) => {
    if (!res) return
    if (!res.ok || !res.doc) {
      window.alert(res.error || tr('打开 XMind 文件失败', 'Failed to open XMind file'))
      get().refreshRecent()
      return
    }
    const doc = normalizeDoc(res.doc)
    const path = res.path || null
    const label = res.name || tr('未命名', 'Untitled')

    // 文件已在某个标签页打开：有未保存修改则直接切过去，否则按磁盘最新内容刷新
    const existing = path ? get().tabs.find((t) => t.path === path) : undefined
    if (existing) {
      if (existing.dirty) {
        activateTab(existing, get().tabs)
      } else {
        const refreshed: DocTab = {
          ...existing,
          doc,
          path,
          fileLabel: label,
          dirty: false,
          selectedId: getActiveSheet(doc).root.id,
          selectedIds: [getActiveSheet(doc).root.id],
          past: [],
          future: [],
        }
        const tabs = get().tabs.map((t) => (t.id === existing.id ? refreshed : t))
        activateTab(refreshed, tabs)
      }
      get().refreshRecent()
      scheduleDraft()
      return
    }

    const tab = createTab(doc, path, label)
    activateTab(tab, [...get().tabs, tab])
    get().refreshRecent()
    scheduleDraft()
  }

  /** 「不保存」：丢弃当前标签的未保存修改（有磁盘文件则回到磁盘版本，未命名则关闭标签） */
  const discardUnsavedTab = async () => {
    const s = get()
    const id = s.activeTabId
    const tab = id ? s.tabs.find((t) => t.id === id) : null
    if (!tab) return
    let tabs: DocTab[]
    if (tab.path) {
      // 已保存过的文件：重新读回磁盘版本，丢弃内存中的修改
      const res = await window.api.openXmindPath(tab.path)
      if (res.ok && res.doc) {
        const doc = normalizeDoc(res.doc)
        tabs = get().tabs.map((t) =>
          t.id === id
            ? { ...t, doc, dirty: false, past: [], future: [], path: res.path || t.path, fileLabel: res.name || t.fileLabel, viewNonce: (t.viewNonce || 0) + 1 }
            : t,
        )
      } else {
        // 文件已不可读：至少不再作为未保存修改恢复
        tabs = get().tabs.map((t) => (t.id === id ? { ...t, dirty: false, past: [], future: [] } : t))
      }
    } else {
      // 从未保存过：直接关闭该标签
      tabs = get().tabs.filter((t) => t.id !== id)
    }
    if (tabs.length === 0) {
      set({
        hasDoc: false,
        tabs: [],
        activeTabId: null,
        path: null,
        fileLabel: tr('未命名', 'Untitled'),
        dirty: false,
        selectedId: null,
        selectedIds: [],
        past: [],
        future: [],
      })
    } else {
      const cur = get()
      const active = tabs.find((t) => t.id === cur.activeTabId) || tabs[tabs.length - 1]
      set({
        hasDoc: true,
        tabs,
        activeTabId: active.id,
        doc: active.doc,
        path: active.path,
        fileLabel: active.fileLabel,
        dirty: active.dirty,
        selectedId: active.selectedId,
        selectedIds: active.selectedIds || [],
        past: active.past,
        future: active.future,
      })
    }
    // 立即落盘，确保退出前草稿里不再残留这份未保存内容
    await flushDraft()
  }

  const ensureSaved = async (): Promise<boolean> => {
    const cur = get()
    if (!cur.hasDoc || !cur.dirty) return true
    // 已保存过且有磁盘路径：开启自动保存时直接写回原文件，不再拦人确认；失败则中止后续操作
    if (cur.autoSave && cur.path) {
      return await get().save(false)
    }
    const name = cur.fileLabel || tr('当前脑图', 'Current mind map')
    const choice = await new Promise<SaveChoice>((resolve) => {
      promptResolver = resolve
      set({
        savePrompt: tr(
          `「${name}」有未保存的修改，是否先保存？`,
          `"${name}" has unsaved changes. Save before continuing?`,
        ),
      })
    })
    set({ savePrompt: null })
    if (choice === 'cancel') return false
    if (choice === 'discard') {
      await discardUnsavedTab()
      return true
    }
    return await get().save(false)
  }

  return {
    doc: initialDoc,
    hasDoc: true,
    path: null,
    fileLabel: tr('未命名', 'Untitled'),
    dirty: false,
    selectedId: initialTab.selectedId,
    selectedIds: initialTab.selectedIds || [],
    theme: bootPrefs.theme,
    wheelZoom: bootPrefs.wheelZoom,
    autoSave: bootPrefs.autoSave,
    langPref: bootPrefs.lang,
    lang: resolveLang(bootPrefs.lang),
    focusMode: false,
    snapshots: [],
    lastAutoSave: null,
    autoSaveError: null,
    notice: null,
    sidebarOpen: true,
    recent: [],
    past: [],
    future: [],
    viewNonce: 0,
    focusNonce: 0,
    editRequest: null,
    metaRequest: null,
    ready: false,
    savePrompt: null,
    tabs: [initialTab],
    activeTabId: initialTab.id,

    async init() {
      const prefs = loadPrefs()
      const lang = resolveLang(prefs.lang)
      applyTheme(prefs.theme)
      setRuntimeLang(lang)
      set({ theme: prefs.theme, wheelZoom: prefs.wheelZoom, autoSave: prefs.autoSave, langPref: prefs.lang, lang })
      const recent = await window.api.recentList()
      const draft = await window.api.draftGet()
      const rawTabs = draft && Array.isArray(draft.tabs) ? draft.tabs : null
      if (rawTabs && rawTabs.length > 0) {
        const tabs: DocTab[] = rawTabs
          .filter((t) => t && t.doc)
          .map((t) => {
            const doc = normalizeDoc(t.doc)
            const sel = normalizeSelection(doc, t.selectedIds, t.selectedId)
            return {
              id: t.id || newTabId(),
              doc,
              path: t.path ?? null,
              fileLabel: t.fileLabel || tr('未命名', 'Untitled'),
              dirty: !!t.dirty,
              selectedId: sel.selectedId,
              selectedIds: sel.selectedIds,
              past: [],
              future: [],
            }
          })
        if (tabs.length > 0) {
          const active = tabs.find((t) => t.id === draft?.activeTabId) || tabs[0]
          const restored = tabs.some((t) => t.dirty)
          activateTab(active, tabs, {
            recent,
            ready: true,
            notice: restored
              ? tr('已恢复上次未保存的草稿，保存过的文件会自动写回原文件', 'Restored the unsaved draft from last session; previously saved files will still write back to their original files.')
              : null,
          })
        } else {
          set({ recent, tabs: [], activeTabId: null, hasDoc: false, path: null, fileLabel: tr('未命名', 'Untitled'), dirty: false, selectedId: null, selectedIds: [], past: [], future: [], ready: true })
        }
      } else if (draft && draft.closed) {
        set({
          recent,
          tabs: [],
          activeTabId: null,
          hasDoc: false,
          path: null,
          fileLabel: tr('未命名', 'Untitled'),
          dirty: false,
          selectedId: null,
          selectedIds: [],
          past: [],
          future: [],
          ready: true,
        })
      } else if (draft && draft.doc && Array.isArray(draft.doc.sheets) && draft.doc.sheets.length > 0) {
        // 兼容旧版单文档草稿
        const doc = normalizeDoc(draft.doc)
        const tab = createTab(doc, draft.path ?? null, draft.fileLabel || tr('未命名', 'Untitled'), !!draft.dirty)
        activateTab(tab, [tab], {
          recent,
          ready: true,
          notice: draft.dirty
            ? tr('已恢复上次未保存的草稿，保存过的文件会自动写回原文件', 'Restored the unsaved draft from last session; previously saved files will still write back to their original files.')
            : null,
        })
      } else {
        const tab = createTab(createBlankDoc(true), null, tr('未命名', 'Untitled'))
        activateTab(tab, [tab], { recent, ready: true })
      }
      if (!draft) scheduleDraft()
      configureAutoSave(get().autoSave)
      if (get().autoSave && get().tabs.some((t) => t.dirty && t.path)) scheduleAutoSaveSoon()
    },

    async refreshRecent() {
      const recent = await window.api.recentList()
      set({ recent })
    },

    setTheme(theme) {
      applyTheme(theme)
      set({ theme })
      savePrefs()
    },

    setWheelZoom(on) {
      set({ wheelZoom: on })
      savePrefs()
    },

    setLangPref(pref) {
      const lang = resolveLang(pref)
      setRuntimeLang(lang)
      set({ langPref: pref, lang })
      savePrefs()
    },

    setAutoSave(on) {
      set({ autoSave: on })
      configureAutoSave(on)
      savePrefs()
      if (on && get().tabs.some((t) => t.dirty && t.path)) scheduleAutoSaveSoon()
    },

    toggleFocusMode(on) {
      set((s) => ({ focusMode: on === undefined ? !s.focusMode : on }))
    },

    async refreshSnapshots() {
      const snapshots = await window.api.snapshotList()
      set({ snapshots })
    },

    async saveSnapshotNow() {
      const s = get()
      if (!s.hasDoc || s.tabs.length === 0) return
      const payload = buildSnapshotPayload()
      const meta = await enqueueSnapshot(() => persistSnapshot(payload))
      if (!meta) return
      lastSnapshotAt = Date.now()
      const snapshots = await window.api.snapshotList()
      set({ snapshots })
    },

    async clearSnapshots() {
      const removed = await window.api.snapshotClear()
      lastSnapshotAt = 0
      lastSnapshotSig = ''
      set({ snapshots: [] })
      return removed
    },

    async restoreSnapshot(id) {
      const data = await window.api.snapshotGet(id)
      if (!data || !Array.isArray(data.tabs) || data.tabs.length === 0) return false
      let activeRestored: DocTab | null = null
      const restored: DocTab[] = []
      for (const t of data.tabs) {
        if (!t || !t.doc) continue
        const doc = normalizeDoc(structuredClone(t.doc))
        const sel = normalizeSelection(doc, undefined, null)
        const tab: DocTab = {
          id: newTabId(),
          doc,
          path: t.path ?? null,
          fileLabel: t.fileLabel || tr('未命名', 'Untitled'),
          // 快照内容可能未写入原文件，恢复后标记为已修改，避免误以为已保存
          dirty: true,
          selectedId: sel.selectedId,
          selectedIds: sel.selectedIds,
          past: [],
          future: [],
        }
        restored.push(tab)
        if (t.id && t.id === data.activeTabId) activeRestored = tab
      }
      if (!restored.length) return false
      const cur = get()
      const tabs = cur.hasDoc && cur.tabs.length > 0 ? [...cur.tabs, ...restored] : restored
      activateTab(activeRestored || restored[0], tabs, {
        notice: tr(
          `已从历史快照恢复 ${restored.length} 个标签页（标记为未保存，确认后请手动保存）`,
          `Restored ${restored.length} tab(s) from a snapshot (marked as unsaved — save manually after checking).`,
        ),
        viewNonce: Date.now(),
      })
      return true
    },

    dismissNotice() {
      set({ notice: null })
    },

    toggleSidebar() {
      set({ sidebarOpen: !get().sidebarOpen })
    },

    ensureSaved,
    flushDraft,

    async ensureAllSaved() {
      const dirtyIds = get().tabs.filter((t) => t.dirty).map((t) => t.id)
      for (const id of dirtyIds) {
        const s = get()
        if (!s.tabs.some((t) => t.id === id && t.dirty)) continue
        if (s.activeTabId !== id) s.switchTab(id)
        const ok = await get().ensureSaved()
        if (!ok) return false
      }
      return true
    },

    answerSavePrompt(choice) {
      const resolve = promptResolver
      promptResolver = null
      resolve?.(choice)
    },

    async newDoc() {
      if (!(await ensureSaved())) return
      const doc = createBlankDoc(true)
      const tab = createTab(doc, null, tr('未命名', 'Untitled'))
      activateTab(tab, [...get().tabs, tab])
      scheduleDraft()
    },

    async newDocFromTemplate(templateId) {
      if (!(await ensureSaved())) return
      const doc = normalizeDoc(buildDocFromTemplate(templateId))
      const tab = createTab(doc, null, tr('未命名', 'Untitled'))
      activateTab(tab, [...get().tabs, tab])
      scheduleDraft()
    },

    async importOutline() {
      const res = await window.api.importTextDialog()
      if (!res) return
      const isOpml = /^\s*(?:<\?xml|<opml[\s>])/i.test(res.content)
      const parsed = isOpml
        ? parseOpmlOutline(res.content, res.name)
        : parseMarkdownOutline(res.content, res.name)
      const sheet: Sheet = {
        id: uid(),
        title: res.name || tr('导入的大纲', 'Imported Outline'),
        structure: 'logical-right',
        root: parsed.root,
      }
      const doc: MapDoc = { sheets: [sheet], activeSheetId: sheet.id }
      const label = res.name || tr('导入的大纲', 'Imported Outline')
      const tab = createTab(normalizeDoc(doc), null, label, true)
      activateTab(tab, [...get().tabs, tab])
      scheduleDraft()
      set({
        notice: parsed.hints.length
          ? tr(`已导入「${label}」：${parsed.hints[0]}`, `Imported "${label}": ${parsed.hints[0]}`)
          : tr(
              `已从「${label}」导入大纲，保存后会存为 .xmind 文件`,
              `Imported outline from "${label}"; save it to store as an .xmind file.`,
            ),
      })
    },

    async closeDoc() {
      const id = get().activeTabId
      if (!id) return
      await get().closeTab(id)
    },

    async closeTab(id) {
      const cur = get()
      const target = cur.tabs.find((t) => t.id === id)
      if (!target) return
      const prevId = cur.activeTabId
      if (prevId !== id) activateTab(target, cur.tabs)
      const ok = await ensureSaved()
      if (!ok) {
        if (prevId && prevId !== id) {
          const s = get()
          const prevTab = s.tabs.find((t) => t.id === prevId)
          if (prevTab) activateTab(prevTab, s.tabs)
        }
        return
      }
      const s = get()
      const idx = s.tabs.findIndex((t) => t.id === id)
      if (idx < 0) return
      const remaining = s.tabs.filter((t) => t.id !== id)
      if (remaining.length === 0) {
        set({
          tabs: [],
          activeTabId: null,
          hasDoc: false,
          path: null,
          fileLabel: tr('未命名', 'Untitled'),
          dirty: false,
          selectedId: null,
          selectedIds: [],
          past: [],
          future: [],
        })
      } else {
        const next = remaining[Math.min(idx, remaining.length - 1)]
        activateTab(next, remaining)
      }
      scheduleDraft()
    },

    switchTab(id) {
      const cur = get()
      if (cur.activeTabId === id) return
      const target = cur.tabs.find((t) => t.id === id)
      if (!target) return
      activateTab(target, cur.tabs)
      scheduleDraft()
    },

    reorderTabs(fromId, toId) {
      const cur = get()
      if (fromId === toId) return
      const from = cur.tabs.findIndex((t) => t.id === fromId)
      const to = cur.tabs.findIndex((t) => t.id === toId)
      if (from < 0 || to < 0) return
      const next = [...cur.tabs]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      set({ tabs: next })
      scheduleDraft()
    },

    async openFromDialog() {
      if (!(await ensureSaved())) return
      const res = await window.api.openXmindDialog()
      applyOpenResult(res)
    },

    async openPath(filePath) {
      if (!(await ensureSaved())) return
      const res = await window.api.openXmindPath(filePath)
      applyOpenResult(res)
    },

    async save(saveAs = false) {
      if (!get().hasDoc || !get().activeTabId) return false
      const tabId = get().activeTabId
      const { doc, path, fileLabel } = get()
      try {
        const res = await enqueueSave(() =>
          window.api.saveXmind({
            path: saveAs ? null : path,
            name: fileLabel,
            doc: normalizeDoc(doc),
            saveAs,
          }),
        )
        if (!res.ok) {
          if (!res.canceled) window.alert(res.error || tr('保存失败', 'Save failed'))
          return false
        }
        const cur = get()
        let found = false
        const tabs = cur.tabs.map((t) => {
          if (t.id !== tabId) return t
          found = true
          // 保存期间若又有编辑，保留 dirty，避免把新修改误标成已保存
          return {
            ...t,
            path: res.path || t.path,
            fileLabel: res.name || t.fileLabel,
            dirty: t.doc !== doc,
          }
        })
        if (!found) return true
        lastAutoSaveError = null
        if (cur.activeTabId === tabId) {
          const active = tabs.find((t) => t.id === tabId)
          if (active) {
            set({
              tabs,
              path: active.path,
              fileLabel: active.fileLabel,
              dirty: active.dirty,
              autoSaveError: null,
            })
          } else {
            set({ tabs, autoSaveError: null })
          }
        } else {
          set({ tabs, autoSaveError: null })
        }
        get().refreshRecent()
        scheduleDraft()
        return true
      } catch (err) {
        window.alert(tr('保存失败：', 'Save failed: ') + String(err instanceof Error ? err.message : err))
        return false
      }
    },

    async exportPng(dataUrl) {
      const res = await window.api.exportPng(dataUrl, get().fileLabel)
      if (!res.ok && !res.canceled) window.alert(res.error || tr('导出 PNG 失败', 'Failed to export PNG'))
    },

    async removeRecent(filePath) {
      const recent = await window.api.recentRemove(filePath)
      set({ recent })
    },

    undo() {
      const { past, doc, future, selectedId, selectedIds } = get()
      if (past.length === 0) return
      const prev = past[past.length - 1]
      const sel = normalizeSelection(prev, selectedIds, ensureSelection(prev, selectedId))
      patchActive({
        doc: prev,
        past: past.slice(0, -1),
        future: [cloneDoc(doc), ...future].slice(0, HISTORY_LIMIT),
        dirty: true,
        selectedId: sel.selectedId,
        selectedIds: sel.selectedIds,
      })
      scheduleDraft()
    },

    redo() {
      const { past, doc, future, selectedId, selectedIds } = get()
      if (future.length === 0) return
      const next = future[0]
      const sel = normalizeSelection(next, selectedIds, ensureSelection(next, selectedId))
      patchActive({
        doc: next,
        past: [...past.slice(-(HISTORY_LIMIT - 1)), cloneDoc(doc)],
        future: future.slice(1),
        dirty: true,
        selectedId: sel.selectedId,
        selectedIds: sel.selectedIds,
      })
      scheduleDraft()
    },

    selectTopic(id) {
      patchActive({ selectedId: id, selectedIds: [id] })
    },

    selectTopics(ids, primary) {
      const cur = get()
      if (!cur.hasDoc) return
      const sheet = getActiveSheet(cur.doc)
      const valid = Array.from(new Set(ids)).filter((id) => !!findTopic(sheet.root, id))
      if (!valid.length) return
      const p = primary && valid.includes(primary) ? primary : valid[0]
      patchActive({ selectedId: p, selectedIds: valid })
    },

    toggleTopicSelection(id) {
      const cur = get()
      if (!cur.hasDoc) return
      const sheet = getActiveSheet(cur.doc)
      if (!findTopic(sheet.root, id)) return
      const base = cur.selectedIds?.length ? cur.selectedIds : cur.selectedId ? [cur.selectedId] : []
      const ids = base.filter((x) => !!findTopic(sheet.root, x))
      const idx = ids.indexOf(id)
      if (idx >= 0) {
        if (ids.length === 1) {
          // 预留至少一个选中项：取消最后一个非根节点时回退到根节点，避免静默无响应
          if (id !== sheet.root.id) {
            patchActive({ selectedId: sheet.root.id, selectedIds: [sheet.root.id] })
          }
          return
        }
        ids.splice(idx, 1)
        const primary = cur.selectedId === id ? ids[ids.length - 1] : cur.selectedId || ids[0]
        patchActive({ selectedId: primary, selectedIds: ids })
      } else {
        ids.push(id)
        patchActive({ selectedId: id, selectedIds: ids })
      }
    },

    revealTopic(id) {
      const cur = get()
      if (!cur.hasDoc) return
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      const ancestors: Topic[] = []
      const findPath = (node: Topic, trail: Topic[]): boolean => {
        if (node.id === id) {
          ancestors.push(...trail)
          return true
        }
        return node.children.some((c) => findPath(c, [...trail, node]))
      }
      if (!findPath(sheet.root, [])) return
      let changed = false
      for (const a of ancestors) {
        if (a.collapsed) {
          delete a.collapsed
          changed = true
        }
      }
      if (changed) {
        patchActive({ doc, selectedId: id })
        scheduleDraft()
      } else {
        patchActive({ selectedId: id })
      }
    },

    requestEdit(id) {
      patchActive({ selectedId: id }, { editRequest: { id, nonce: Date.now() } })
    },

    requestMetaEdit(id) {
      patchActive({ selectedId: id }, { metaRequest: { id, nonce: Date.now() } })
    },

    copySelected() {
      const cur = get()
      if (!cur.hasDoc) return false
      const sheet = getActiveSheet(cur.doc)
      const rawIds = cur.selectedIds?.length ? cur.selectedIds : cur.selectedId ? [cur.selectedId] : []
      const selectedSet = new Set(rawIds)
      const topics: Topic[] = []
      for (const id of rawIds) {
        const topic = findTopic(sheet.root, id)
        if (!topic) continue
        // 若祖先也同时被选中，只复制最上层的节点，避免粘贴出重复子树
        let coveredByAncestor = false
        let p = findParent(sheet.root, id)
        while (p) {
          if (selectedSet.has(p.id)) {
            coveredByAncestor = true
            break
          }
          p = findParent(sheet.root, p.id)
        }
        if (!coveredByAncestor) topics.push(topic)
      }
      if (topics.length === 0) return false
      topicClipboard = structuredClone(topics)
      try {
        const text = CLIP_PREFIX + JSON.stringify(topicClipboard)
        void window.api.clipboardWriteText(text)
      } catch {
        /* 系统剪贴板不可用时仅使用应用内剪贴板 */
      }
      return true
    },

    cutSelected() {
      if (!get().copySelected()) return
      const s = get()
      const sheet = getActiveSheet(s.doc)
      const ids = (s.selectedIds?.length ? s.selectedIds : s.selectedId ? [s.selectedId] : []).filter(
        (id) => id !== sheet.root.id,
      )
      if (ids.length) s.deleteTopics(ids)
    },

    async pasteClipboard() {
      const cur = get()
      if (!cur.hasDoc || !cur.activeTabId) return false
      let topics: Topic[] = []
      // 1. 优先检查系统剪贴板文本是否为 Minmap 节点数据
      try {
        const text = await window.api.clipboardReadText()
        topics = parseClipboardTopics(text)
      } catch {
        /* 读取系统剪贴板失败时忽略 */
      }
      // 2. 非节点文本时，尝试读取系统剪贴板中的图片（截图 / 复制图片 / 复制图片文件）
      if (topics.length === 0) {
        try {
          const imgDataUrl = await window.api.clipboardReadImage()
          if (imgDataUrl) {
            return await get().insertImageFromDataUrl(imgDataUrl)
          }
        } catch {
          /* 读取剪贴板图片失败时忽略 */
        }
      }
      // 3. 兜底：若系统剪贴板写入曾失败，回退使用应用内剪贴板
      if (topics.length === 0 && topicClipboard?.length) {
        topics = topicClipboard
      }
      if (topics.length === 0) return false
      const latest = get()
      if (!latest.hasDoc || !latest.activeTabId) return false
      const doc = cloneDoc(latest.doc)
      const sheet = getActiveSheet(doc)
      const parent = findTopic(sheet.root, latest.selectedId) || sheet.root
      const copies = topics.map((t) => reIdTopic(t))
      parent.children.push(...copies)
      delete parent.collapsed
      const pastedIds = copies.map((c) => c.id)
      commit(doc, pastedIds[0], true, pastedIds)
      return true
    },

    setTopicIcon(id, icon) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic) return
      if (icon && icon.trim()) topic.icon = icon.trim()
      else delete topic.icon
      commit(doc, id)
    },

    setTopicsIcon(ids, icon) {
      const cur = get()
      if (!cur.hasDoc) return
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      const targetSet = new Set(ids)
      const apply = (t: Topic) => {
        if (targetSet.has(t.id)) {
          if (icon && icon.trim()) t.icon = icon.trim()
          else delete t.icon
        }
        t.children.forEach(apply)
      }
      apply(sheet.root)
      const sel = normalizeSelection(doc, cur.selectedIds, cur.selectedId)
      commit(doc, sel.selectedId, true, sel.selectedIds)
    },

    setTopicMeta(id, meta) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic) return
      const note = meta.note.trim()
      if (note) topic.note = note
      else delete topic.note
      const href = meta.href.trim()
      if (href) topic.href = href
      else delete topic.href
      const labels = Array.from(new Set(meta.labels.map((l) => l.trim()).filter(Boolean)))
      if (labels.length) topic.labels = labels
      else delete topic.labels
      commit(doc, id)
    },

    setTopicTask(id, patch) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic) return
      if (patch === null) {
        delete topic.task
        commit(doc, id)
        return
      }
      const merged: TopicTask = { ...(topic.task || {}), ...patch }
      if (typeof merged.progress === 'number') merged.progress = Math.max(0, Math.min(100, Math.round(merged.progress)))
      // 显式取消完成时，即便进度为 100 也允许改成未完成，并把进度回落到 90；
      // 显式标记完成时进度同步为 100；只把进度拉到 100 则自动视为完成。
      if (patch.done === true) {
        merged.done = true
        merged.progress = 100
      } else if (patch.done === false) {
        if (merged.progress === 100) merged.progress = 90
        merged.done = false
      } else if (typeof patch.progress === 'number') {
        // 只更新进度时：拉到 100 自动视为完成，低于 100 则不再保持已完成状态
        merged.done = merged.progress === 100 ? true : false
      } else if (merged.progress === 100) {
        merged.done = true
      }
      for (const key of Object.keys(merged) as (keyof TopicTask)[]) {
        const val = merged[key]
        if (val === undefined || val === '' || val === false || val === 0) delete (merged as Record<string, unknown>)[key]
      }
      // 允许空对象：表示「未开始的任务节点」，渲染一个未勾选的复选框
      topic.task = merged
      commit(doc, id)
    },

    setTopicImage(id, image) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic) return
      if (!image || !image.src) delete topic.image
      else topic.image = image
      commit(doc, id)
    },

    async insertImageFromDataUrl(dataUrl, topicId) {
      const cur = get()
      if (!cur.hasDoc || !dataUrl) return false
      const sheet = getActiveSheet(cur.doc)
      const targetId = topicId || cur.selectedId || sheet.root.id
      if (!findTopic(sheet.root, targetId)) return false
      const { width, height } = await loadImageMeta(dataUrl)
      get().setTopicImage(targetId, { src: dataUrl, width, height })
      return true
    },

    async insertImageFromDialog(topicId) {
      const cur = get()
      if (!cur.hasDoc) return false
      const res = await window.api.pickImageDialog()
      if (!res.ok) {
        if (!res.canceled && res.error) set({ notice: res.error })
        return false
      }
      if (!res.dataUrl) return false
      return await get().insertImageFromDataUrl(res.dataUrl, topicId)
    },

    async insertImageFromFile(filePath, topicId) {
      const cur = get()
      if (!cur.hasDoc || !filePath) return false
      const res = await window.api.readImageFile(filePath)
      if (!res.ok || !res.dataUrl) {
        if (res.error) set({ notice: res.error })
        return false
      }
      return await get().insertImageFromDataUrl(res.dataUrl, topicId)
    },

    addAttachments(id, list) {
      if (!list.length) return
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic) return
      topic.attachments = [...(topic.attachments || []), ...list]
      commit(doc, id)
    },

    removeAttachment(id, attachmentId) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic?.attachments) return
      const rest = topic.attachments.filter((a) => a.id !== attachmentId)
      if (rest.length) topic.attachments = rest
      else delete topic.attachments
      commit(doc, id)
    },

    setTopicAttachments(id, list) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic) return
      if (list.length) topic.attachments = list
      else delete topic.attachments
      commit(doc, id)
    },

    expandToLevel(id, level) {
      const maxLevel = Math.max(1, Math.min(9, Math.floor(level)))
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const target = findTopic(sheet.root, id)
      if (!target) return
      delete target.collapsed
      const apply = (t: Topic, depth: number) => {
        if (depth >= maxLevel) {
          if (t.children.length > 0) t.collapsed = true
          else delete t.collapsed
        } else {
          delete t.collapsed
        }
        for (const c of t.children) apply(c, depth + 1)
      }
      for (const c of target.children) apply(c, 1)
      commit(doc, id)
      set({ focusNonce: Date.now() })
    },

    expandAll() {
      if (!get().hasDoc) return
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const walk = (t: Topic) => {
        delete t.collapsed
        t.children.forEach(walk)
      }
      walk(sheet.root)
      commit(doc, get().selectedId)
      set({ focusNonce: Date.now() })
    },

    collapseAll() {
      if (!get().hasDoc) return
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const walk = (t: Topic, depth: number) => {
        if (depth >= 1 && t.children.length > 0) t.collapsed = true
        else delete t.collapsed
        t.children.forEach((c) => walk(c, depth + 1))
      }
      walk(sheet.root, 0)
      delete sheet.root.collapsed
      commit(doc, get().selectedId)
      set({ focusNonce: Date.now() })
    },

    addChild(parentId, title) {
      if (!get().hasDoc) return null
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const parent = findTopic(sheet.root, parentId) || sheet.root
      const topic = createTopic(title.trim() || tr('新主题', 'New Topic'))
      parent.children.push(topic)
      parent.collapsed = false
      commit(doc, topic.id)
      return topic.id
    },

    addSibling(id, title) {
      if (!get().hasDoc) return null
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const parent = findParent(sheet.root, id)
      const target = findTopic(sheet.root, id)
      // 额外中心主题的同级节点也应是中心主题，放在其下方并略微错开
      const makeCenter = !!target?.floatingCenter
      const topic = createTopic(
        title.trim() || (makeCenter ? tr('中心主题', 'Central Topic') : tr('新主题', 'New Topic')),
        makeCenter
          ? {
              floatingCenter: true,
              offsetX: target?.offsetX || 0,
              offsetY: (target?.offsetY || 0) + 160,
            }
          : {},
      )
      if (!parent) {
        sheet.root.children.push(topic)
        sheet.root.collapsed = false
        commit(doc, topic.id)
        return topic.id
      }
      const idx = parent.children.findIndex((c) => c.id === id)
      parent.children.splice(idx + 1, 0, topic)
      commit(doc, topic.id)
      return topic.id
    },

    addCenterTopic(offsetX, offsetY, title) {
      if (!get().hasDoc) return null
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = createTopic(title?.trim() || tr('中心主题', 'Central Topic'), {
        floatingCenter: true,
        offsetX: Math.round(offsetX),
        offsetY: Math.round(offsetY),
      })
      sheet.root.children.push(topic)
      sheet.root.collapsed = false
      commit(doc, topic.id)
      return topic.id
    },

    renameTopic(id, title) {
      const text = title.trim()
      if (!text) return
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic) return
      topic.title = text
      commit(doc, id)
    },

    insertSubtree(parentId, root) {
      const cur = get()
      if (!cur.hasDoc || !root) return null
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      const parent = findTopic(sheet.root, parentId) || sheet.root
      const subtree = structuredClone(root)
      parent.children.push(subtree)
      parent.collapsed = false
      commit(doc, subtree.id)
      return subtree.id
    },

    addSheetFromTemplate(templateId) {
      const cur = get()
      if (!cur.hasDoc) return null
      const built = buildDocFromTemplate(templateId)
      const source = built.sheets[0]
      if (!source) return null
      const doc = cloneDoc(cur.doc)
      const sheet = structuredClone(source)
      sheet.id = uid()
      const baseTitle = sheet.title || '画布'
      let title = baseTitle
      let seq = 2
      while (doc.sheets.some((s) => s.title === title)) {
        title = `${baseTitle} ${seq}`
        seq++
      }
      sheet.title = title
      doc.sheets.push(sheet)
      doc.activeSheetId = sheet.id
      commit(doc, sheet.root.id)
      set({ viewNonce: Date.now() })
      return title
    },

    deleteTopic(id) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      if (sheet.root.id === id) return
      const parent = findParent(sheet.root, id)
      if (!parent) return
      parent.children = parent.children.filter((c) => c.id !== id)
      // 同时清理与被删节点相关的装饰结构
      if (sheet.relationships) {
        const rels = sheet.relationships.filter((r) => r.from !== id && r.to !== id)
        if (rels.length) sheet.relationships = rels
        else delete sheet.relationships
      }
      if (sheet.boundaries) {
        const bs = dropGroupRoots(sheet.boundaries, new Set([id]))
        if (bs.length) sheet.boundaries = bs
        else delete sheet.boundaries
      }
      if (sheet.summaries) {
        const ss = dropGroupRoots(sheet.summaries, new Set([id]))
        if (ss.length) sheet.summaries = ss
        else delete sheet.summaries
      }
      commit(doc, parent.id)
    },

    deleteTopics(ids) {
      const cur = get()
      if (!cur.hasDoc) return
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      const targetSet = new Set(ids.filter((id) => id !== sheet.root.id))
      if (targetSet.size === 0) return
      const removed = new Set<string>()
      let fallbackPrimary: string | null = null
      const prune = (node: Topic) => {
        const kept: Topic[] = []
        for (const c of node.children) {
          if (targetSet.has(c.id)) {
            if (!fallbackPrimary) fallbackPrimary = node.id
            const collect = (x: Topic) => {
              removed.add(x.id)
              x.children.forEach(collect)
            }
            collect(c)
          } else {
            kept.push(c)
            prune(c)
          }
        }
        node.children = kept
      }
      prune(sheet.root)
      if (removed.size === 0) return
      if (sheet.relationships) {
        const rels = sheet.relationships.filter((r) => !removed.has(r.from) && !removed.has(r.to))
        if (rels.length) sheet.relationships = rels
        else delete sheet.relationships
      }
      if (sheet.boundaries) {
        const bs = dropGroupRoots(sheet.boundaries, removed)
        if (bs.length) sheet.boundaries = bs
        else delete sheet.boundaries
      }
      if (sheet.summaries) {
        const ss = dropGroupRoots(sheet.summaries, removed)
        if (ss.length) sheet.summaries = ss
        else delete sheet.summaries
      }
      const remaining = (cur.selectedIds || []).filter(
        (id) => !removed.has(id) && !!findTopic(sheet.root, id),
      )
      let primary = remaining[0] || fallbackPrimary || sheet.root.id
      if (!findTopic(sheet.root, primary)) primary = sheet.root.id
      commit(doc, primary, true, remaining.length ? remaining : [primary])
    },

    toggleCollapse(id) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic || topic.children.length === 0) return
      topic.collapsed = topic.collapsed ? undefined : true
      commit(doc, id)
      set({ focusNonce: Date.now() })
    },

    setTopicStyle(id, patch) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic) return
      applyTopicStyle(topic, patch)
      commit(doc, id)
    },

    setTopicsStyle(ids, patch) {
      const cur = get()
      if (!cur.hasDoc) return
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      const targetSet = new Set(ids)
      const apply = (t: Topic, depth: number) => {
        if (targetSet.has(t.id)) {
          const resolved = typeof patch === 'function' ? patch(t, depth) : patch
          applyTopicStyle(t, resolved)
        }
        t.children.forEach((c) => apply(c, depth + 1))
      }
      apply(sheet.root, 0)
      const sel = normalizeSelection(doc, cur.selectedIds, cur.selectedId)
      commit(doc, sel.selectedId, true, sel.selectedIds)
    },

    setTopicWidth(id, width) {
      const doc = cloneDoc(get().doc)
      const topic = findTopic(getActiveSheet(doc).root, id)
      if (!topic) return
      if (width === null) delete topic.width
      else topic.width = Math.max(60, Math.min(900, Math.round(width)))
      commit(doc, id)
    },

    setBranchColor(topicId, color) {
      const cur = get()
      if (!cur.hasDoc) return
      const branch = findBranchRoot(getActiveSheet(cur.doc).root, topicId)
      if (!branch) return
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      const target = findBranchRoot(sheet.root, topicId)
      if (!target) return
      if (color) {
        target.style = cleanStyle({ ...(target.style || {}), branchColor: color })
      } else if (target.style) {
        const st = { ...target.style }
        delete st.branchColor
        if (hasStyle(st)) target.style = cleanStyle(st)
        else delete target.style
      }
      commit(doc, topicId)
    },

    setTopicOffset(id, x, y) {
      if (!get().hasDoc) return
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic) return
      const ox = Math.round(x)
      const oy = Math.round(y)
      if ((topic.offsetX || 0) === ox && (topic.offsetY || 0) === oy) return
      if (ox === 0) delete topic.offsetX
      else topic.offsetX = ox
      if (oy === 0) delete topic.offsetY
      else topic.offsetY = oy
      commit(doc, id)
    },

    moveTopicsOffset(ids, dx, dy) {
      const cur = get()
      if (!cur.hasDoc) return
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      const topics: Topic[] = []
      const seen = new Set<string>()
      for (const id of ids) {
        if (id === sheet.root.id || seen.has(id)) continue
        const t = findTopic(sheet.root, id)
        if (t) {
          seen.add(id)
          topics.push(t)
        }
      }
      if (!topics.length) return
      // 同时选中父节点和子节点时，只移动最上层节点，避免位移叠加
      const top = topics.filter((t) => !topics.some((other) => other !== t && isDescendant(other, t.id)))
      let changed = false
      for (const t of top) {
        const ox = Math.round((t.offsetX || 0) + dx)
        const oy = Math.round((t.offsetY || 0) + dy)
        if (ox === (t.offsetX || 0) && oy === (t.offsetY || 0)) continue
        changed = true
        if (ox === 0) delete t.offsetX
        else t.offsetX = ox
        if (oy === 0) delete t.offsetY
        else t.offsetY = oy
      }
      if (!changed) return
      const sel = normalizeSelection(doc, cur.selectedIds, cur.selectedId)
      commit(doc, sel.selectedId, true, sel.selectedIds)
    },

    resetTopicOffset(id) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const topic = findTopic(sheet.root, id)
      if (!topic) return
      let changed = false
      const clear = (t: Topic) => {
        if (t.offsetX !== undefined || t.offsetY !== undefined) changed = true
        delete t.offsetX
        delete t.offsetY
        t.children.forEach(clear)
      }
      clear(topic)
      if (!changed) return
      commit(doc, id)
    },

    resetAllOffsets() {
      const cur = get()
      if (!cur.hasDoc) return
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      let changed = false
      const clear = (t: Topic) => {
        if (t.offsetX !== undefined || t.offsetY !== undefined) changed = true
        delete t.offsetX
        delete t.offsetY
        t.children.forEach(clear)
      }
      clear(sheet.root)
      if (!changed) return
      commit(doc, cur.selectedId, true, cur.selectedIds)
      set({ viewNonce: Date.now() })
    },

    moveTopic(id, newParentId) {
      return get().moveTopicTo(id, newParentId, 'child')
    },

    moveTopicTo(id, targetId, position) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      if (id === sheet.root.id || id === targetId) return false
      const topic = findTopic(sheet.root, id)
      const target = findTopic(sheet.root, targetId)
      if (!topic || !target) return false
      if (isDescendant(topic, targetId)) return false
      const oldParent = findParent(sheet.root, id)
      if (!oldParent) return false
      const isRootTarget = target.id === sheet.root.id
      const pos: DropPosition = isRootTarget ? 'child' : position

      const wasFloating = !!topic.floatingCenter
      if (pos === 'child') {
        if (wasFloating) {
          delete topic.floatingCenter
          delete topic.offsetX
          delete topic.offsetY
        }
        oldParent.children = oldParent.children.filter((c) => c.id !== id)
        target.children.push(topic)
        target.collapsed = false
        commit(doc, id)
        set({ focusNonce: Date.now() })
        return true
      }

      const parent = findParent(sheet.root, targetId)
      if (!parent) return false
      oldParent.children = oldParent.children.filter((c) => c.id !== id)
      const idx = parent.children.findIndex((c) => c.id === targetId)
      if (idx < 0) return false
      // 在额外中心主题前后同级排序时保持中心主题身份；否则视为普通节点并清除自由坐标
      const keepCenter = wasFloating && parent.id === sheet.root.id && !!target.floatingCenter
      if (wasFloating && !keepCenter) {
        delete topic.floatingCenter
        delete topic.offsetX
        delete topic.offsetY
      }
      parent.children.splice(pos === 'before' ? idx : idx + 1, 0, topic)
      commit(doc, id)
      set({ focusNonce: Date.now() })
      return true
    },

    setStructure(mode: LayoutMode) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      if (sheet.structure === mode) return
      sheet.structure = mode
      commit(doc)
      patchActive({ viewNonce: Date.now() })
    },

    setEdgeStyle(mode: EdgeStyle) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const cur = sheet.edgeStyle || 'curve'
      if (cur === mode) return
      if (mode === 'curve') delete sheet.edgeStyle
      else sheet.edgeStyle = mode
      commit(doc)
    },

    setEdgeWidth(width: number) {
      if (!Number.isFinite(width)) return
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const next = Math.max(0.8, Math.min(8, Math.round(width * 10) / 10))
      const cur = sheet.edgeWidth ?? 1.6
      if (Math.abs(cur - next) < 0.01) return
      if (Math.abs(next - 1.6) < 0.01) delete sheet.edgeWidth
      else sheet.edgeWidth = next
      commit(doc)
    },

    setSheetFont(family) {
      if (!get().hasDoc) return
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const next = family && family !== 'default' && FONT_IDS.has(family) ? family : undefined
      if (sheet.fontFamily === next) return
      if (next) sheet.fontFamily = next
      else delete sheet.fontFamily
      commit(doc)
    },

    setAllFontFamily(family) {
      if (!get().hasDoc) return
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const next = family && family !== 'default' && FONT_IDS.has(family) ? family : undefined
      if (next) sheet.fontFamily = next
      else delete sheet.fontFamily
      const walk = (t: Topic) => {
        if (t.style && t.style.fontFamily) {
          const st = { ...t.style }
          delete st.fontFamily
          if (hasStyle(st)) t.style = cleanStyle(st)
          else delete t.style
        }
        t.children.forEach(walk)
      }
      walk(sheet.root)
      commit(doc)
    },

    addRelationship(from, to, label) {
      const cur = get()
      if (!cur.hasDoc || from === to) return null
      const sheet0 = getActiveSheet(cur.doc)
      if (!findTopic(sheet0.root, from) || !findTopic(sheet0.root, to)) return null
      if (sheet0.relationships?.some((r) => r.from === from && r.to === to)) return null
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      const id = uid()
      const rel = { id, from, to, ...(label && label.trim() ? { label: label.trim() } : {}) }
      sheet.relationships = [...(sheet.relationships || []), rel]
      commit(doc)
      return id
    },

    updateRelationship(id, label) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const rel = sheet.relationships?.find((r) => r.id === id)
      if (!rel) return
      const text = label.trim()
      if (text) rel.label = text
      else delete rel.label
      commit(doc)
    },

    removeRelationship(id) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      if (!sheet.relationships) return
      const rels = sheet.relationships.filter((r) => r.id !== id)
      if (rels.length) sheet.relationships = rels
      else delete sheet.relationships
      commit(doc)
    },

    addBoundary(topicIds, title) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const ids = [...new Set(topicIds)].filter((id) => !!findTopic(sheet.root, id))
      if (!ids.length) return
      // 根节点集合完全相同的分组不重复添加
      const existing = sheet.boundaries?.some((b) => {
        const roots = groupRootIds(b)
        return roots.length === ids.length && ids.every((id) => roots.includes(id))
      })
      if (existing) return
      const b: Boundary = {
        id: uid(),
        topicId: ids[0],
        ...(ids.length > 1 ? { topicIds: ids } : {}),
        ...(title && title.trim() ? { title: title.trim() } : {}),
      }
      sheet.boundaries = [...(sheet.boundaries || []), b]
      commit(doc)
    },

    removeBoundaryByTopic(topicId) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      if (!sheet.boundaries) return
      const bs = sheet.boundaries.filter((b) => !groupRootIds(b).includes(topicId))
      if (bs.length) sheet.boundaries = bs
      else delete sheet.boundaries
      commit(doc)
    },

    setBoundaryTitle(id, title) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const b = sheet.boundaries?.find((x) => x.id === id)
      if (!b) return
      const text = title.trim()
      if (text) b.title = text
      else delete b.title
      commit(doc)
    },

    setSummaryTitle(id, title) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const s = sheet.summaries?.find((x) => x.id === id)
      if (!s) return
      const text = title.trim()
      if (text) s.title = text
      else delete s.title
      commit(doc)
    },

    addSummary(topicIds, title) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const ids = [...new Set(topicIds)].filter((id) => !!findTopic(sheet.root, id))
      if (!ids.length) return
      // 根节点集合完全相同的概要分组不重复添加
      const existing = sheet.summaries?.some((s) => {
        const roots = groupRootIds(s)
        return roots.length === ids.length && ids.every((id) => roots.includes(id))
      })
      if (existing) return
      const s: Summary = {
        id: uid(),
        topicId: ids[0],
        ...(ids.length > 1 ? { topicIds: ids } : {}),
        title: title && title.trim() ? title.trim() : tr('概要', 'Summary'),
      }
      sheet.summaries = [...(sheet.summaries || []), s]
      commit(doc)
    },

    removeSummaryByTopic(topicId) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      if (!sheet.summaries) return
      const ss = sheet.summaries.filter((s) => !groupRootIds(s).includes(topicId))
      if (ss.length) sheet.summaries = ss
      else delete sheet.summaries
      commit(doc)
    },

    replaceText(query, replacement, targetId) {
      const q = query.trim()
      if (!q) return 0
      const cur = get()
      if (!cur.hasDoc) return 0
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      let count = 0
      const walk = (t: Topic) => {
        if (!targetId || t.id === targetId) {
          const nextTitle = t.title.replace(re, () => {
            count++
            return replacement
          })
          if (nextTitle !== t.title) t.title = nextTitle
          if (t.note) {
            const nextNote = t.note.replace(re, () => {
              count++
              return replacement
            })
            if (nextNote !== t.note) t.note = nextNote
          }
        }
        t.children.forEach(walk)
      }
      walk(sheet.root)
      if (count > 0) commit(doc, cur.selectedId)
      return count
    },

    setSheetTitle(sheetId, title) {
      const text = title.trim()
      if (!text) return
      const doc = cloneDoc(get().doc)
      const sheet = doc.sheets.find((s) => s.id === sheetId)
      if (!sheet) return
      sheet.title = text
      commit(doc)
    },

    addSheet() {
      const doc = cloneDoc(get().doc)
      const sheet = createSheet(tr(`画布 ${doc.sheets.length + 1}`, `Canvas ${doc.sheets.length + 1}`))
      doc.sheets.push(sheet)
      doc.activeSheetId = sheet.id
      commit(doc, sheet.root.id)
      patchActive({ viewNonce: Date.now() })
    },

    deleteSheet(sheetId) {
      const cur = get()
      if (cur.doc.sheets.length <= 1) return
      if (!window.confirm(tr('删除该画布及其中的所有内容？此操作可通过撤销恢复。', 'Delete this sheet and all of its contents? You can undo this action.'))) return
      const doc = cloneDoc(cur.doc)
      const idx = doc.sheets.findIndex((s) => s.id === sheetId)
      if (idx < 0) return
      doc.sheets.splice(idx, 1)
      if (doc.activeSheetId === sheetId) {
        doc.activeSheetId = doc.sheets[Math.max(0, idx - 1)].id
      }
      const active: Sheet = getActiveSheet(doc)
      commit(doc, active.root.id)
      patchActive({ viewNonce: Date.now() })
    },

    setActiveSheet(sheetId) {
      const doc = cloneDoc(get().doc)
      if (!doc.sheets.some((s) => s.id === sheetId)) return
      doc.activeSheetId = sheetId
      const active = getActiveSheet(doc)
      patchActive({ doc, selectedId: active.root.id, viewNonce: Date.now() })
      scheduleDraft()
    },
  }
})

export function selectedTopicOf(state: Pick<AppState, 'doc' | 'selectedId'>): Topic | null {
  const sheet = getActiveSheet(state.doc)
  return findTopic(sheet.root, state.selectedId)
}
