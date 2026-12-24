import { create } from 'zustand'
import type { DocTab, Draft, DropPosition, LayoutMode, MapDoc, RecentItem, Sheet, ThemeName, Topic, TopicStyle, XmindOpenResult } from './types'
import {
  cleanStyle,
  cloneDoc,
  createBlankDoc,
  createSheet,
  createTopic,
  findParent,
  findTopic,
  getActiveSheet,
  hasStyle,
  isDescendant,
  normalizeTopic,
  uid,
} from './lib/tree'
import { applyTheme } from './lib/themes'

const PREFS_KEY = 'minmap-prefs'
const HISTORY_LIMIT = 80

function loadTheme(): ThemeName {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (raw) {
      const t = JSON.parse(raw).theme
      if (t === 'classic' || t === 'business' || t === 'fresh' || t === 'dark') return t
    }
  } catch {
    /* ignore */
  }
  return 'classic'
}

function saveTheme(theme: ThemeName) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ theme }))
  } catch {
    /* ignore */
  }
}

function normalizeDoc(doc: MapDoc): MapDoc {
  const sheets = (doc.sheets || [])
    .filter((s) => s && s.root)
    .map((s) => ({
      id: s.id,
      title: s.title || '画布',
      structure: s.structure || 'logical-right',
      root: normalizeTopic(s.root),
    }))
  const safeSheets = sheets.length ? sheets : createBlankDoc(false).sheets
  const active = safeSheets.some((s) => s.id === doc.activeSheetId) ? doc.activeSheetId : safeSheets[0].id
  return { sheets: safeSheets, activeSheetId: active }
}

let draftTimer: ReturnType<typeof setTimeout> | null = null
type SaveChoice = 'save' | 'discard' | 'cancel'
let promptResolver: ((choice: SaveChoice) => void) | null = null
let tabSeq = 0
const newTabId = () => `tab-${Date.now().toString(36)}-${++tabSeq}`

/** 节点剪贴板：带前缀的 JSON，写入系统剪贴板后可跨窗口/跨文件粘贴 */
const CLIP_PREFIX = 'MINMAP_TOPIC_V1:'
let topicClipboard: Topic | null = null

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

function parseClipboardTopic(text: string | null | undefined): Topic | null {
  if (!text || !text.startsWith(CLIP_PREFIX)) return null
  try {
    const parsed = JSON.parse(text.slice(CLIP_PREFIX.length)) as Topic
    if (parsed && typeof parsed.title === 'string' && Array.isArray(parsed.children)) return parsed
  } catch {
    /* 忽略损坏的剪贴板内容 */
  }
  return null
}

function createTab(doc: MapDoc, path: string | null, fileLabel: string, dirty = false): DocTab {
  return {
    id: newTabId(),
    doc,
    path,
    fileLabel,
    dirty,
    selectedId: getActiveSheet(doc).root.id,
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
  theme: ThemeName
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
  ready: boolean
  /** 未保存提示文案（非空时显示 保存 / 不保存 / 取消 弹窗） */
  savePrompt: string | null
  /** 已打开的文件标签页（当前激活标签的实时状态同步保存在顶层字段中） */
  tabs: DocTab[]
  activeTabId: string | null

  init(): Promise<void>
  refreshRecent(): Promise<void>
  setTheme(theme: ThemeName): void
  toggleSidebar(): void

  /** 有未保存修改时弹出三选一提示；返回 true 表示可以继续（已保存或选择不保存） */
  ensureSaved(): Promise<boolean>
  /** 关闭窗口前检查所有标签页的未保存修改 */
  ensureAllSaved(): Promise<boolean>
  answerSavePrompt(choice: SaveChoice): void
  newDoc(): Promise<void>
  closeDoc(): Promise<void>
  closeTab(id: string): Promise<void>
  switchTab(id: string): void
  openFromDialog(): Promise<void>
  openPath(filePath: string): Promise<void>
  save(saveAs?: boolean): Promise<boolean>
  exportPng(dataUrl: string): Promise<void>
  removeRecent(filePath: string): Promise<void>

  undo(): void
  redo(): void

  selectTopic(id: string): void
  /** 展开目标节点的所有折叠祖先并选中它（搜索定位用，不标记文档为已修改） */
  revealTopic(id: string): void
  requestEdit(id: string): void
  copySelected(): boolean
  cutSelected(): void
  pasteClipboard(): Promise<boolean>
  setTopicIcon(id: string, icon: string | null): void
  expandToLevel(id: string, level: number): void
  addChild(parentId: string | null, title: string): void
  addSibling(id: string, title: string): void
  renameTopic(id: string, title: string): void
  deleteTopic(id: string): void
  toggleCollapse(id: string): void
  setTopicStyle(id: string, patch: Partial<TopicStyle> | null): void
  moveTopic(id: string, newParentId: string): boolean
  moveTopicTo(id: string, targetId: string, position: DropPosition): boolean
  setStructure(mode: LayoutMode): void

  setSheetTitle(sheetId: string, title: string): void
  addSheet(): void
  deleteSheet(sheetId: string): void
  setActiveSheet(sheetId: string): void
}

const initialDoc = createBlankDoc(true)
const initialTab = createTab(initialDoc, null, '未命名')

export const useStore = create<AppState>((set, get) => {
  const scheduleDraft = () => {
    if (draftTimer) clearTimeout(draftTimer)
    draftTimer = setTimeout(() => {
      draftTimer = null
      const s = get()
      // 草稿不保存撤销/重做历史，避免 store.json 过大
      const tabs = s.tabs.map((t) => ({ ...t, past: [], future: [] }))
      const draft: Draft = {
        doc: s.doc,
        path: s.path,
        fileLabel: s.fileLabel,
        dirty: s.dirty,
        closed: !s.hasDoc || tabs.length === 0,
        tabs,
        activeTabId: s.activeTabId,
      }
      window.api.draftSave(draft)
    }, 300)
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
    const tabs = id ? s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) : s.tabs
    set({ ...patch, tabs, ...extra } as Partial<AppState>)
  }

  /** 切换到指定标签页并把其状态加载到顶层字段 */
  const activateTab = (tab: DocTab, tabs: DocTab[], extra: Partial<AppState> = {}) => {
    const doc = tab.doc
    set({
      tabs,
      activeTabId: tab.id,
      doc,
      hasDoc: true,
      path: tab.path,
      fileLabel: tab.fileLabel,
      dirty: tab.dirty,
      selectedId: tab.selectedId && findTopic(getActiveSheet(doc).root, tab.selectedId) ? tab.selectedId : getActiveSheet(doc).root.id,
      past: tab.past,
      future: tab.future,
      viewNonce: Date.now(),
      ...extra,
    })
  }

  const commit = (next: MapDoc, selectedId?: string | null, history = true) => {
    const cur = get()
    const newPast = history ? [...cur.past.slice(-(HISTORY_LIMIT - 1)), cloneDoc(cur.doc)] : cur.past
    patchActive({
      doc: next,
      past: newPast,
      future: [],
      dirty: true,
      selectedId: selectedId === undefined ? cur.selectedId : ensureSelection(next, selectedId),
    })
    scheduleDraft()
  }

  const applyOpenResult = (res: XmindOpenResult | null) => {
    if (!res) return
    if (!res.ok || !res.doc) {
      window.alert(res.error || '打开 XMind 文件失败')
      return
    }
    const doc = normalizeDoc(res.doc)
    const path = res.path || null
    const label = res.name || '未命名'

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

  const ensureSaved = async (): Promise<boolean> => {
    const cur = get()
    if (!cur.hasDoc || !cur.dirty) return true
    const name = cur.fileLabel || '当前脑图'
    const choice = await new Promise<SaveChoice>((resolve) => {
      promptResolver = resolve
      set({ savePrompt: `「${name}」有未保存的修改，是否先保存？` })
    })
    set({ savePrompt: null })
    if (choice === 'cancel') return false
    if (choice === 'discard') return true
    return await get().save(false)
  }

  return {
    doc: initialDoc,
    hasDoc: true,
    path: null,
    fileLabel: '未命名',
    dirty: false,
    selectedId: initialTab.selectedId,
    theme: 'classic',
    sidebarOpen: true,
    recent: [],
    past: [],
    future: [],
    viewNonce: 0,
    focusNonce: 0,
    editRequest: null,
    ready: false,
    savePrompt: null,
    tabs: [initialTab],
    activeTabId: initialTab.id,

    async init() {
      const theme = loadTheme()
      applyTheme(theme)
      set({ theme })
      const recent = await window.api.recentList()
      const draft = await window.api.draftGet()
      const rawTabs = draft && Array.isArray(draft.tabs) ? draft.tabs : null
      if (rawTabs && rawTabs.length > 0) {
        const tabs: DocTab[] = rawTabs
          .filter((t) => t && t.doc)
          .map((t) => {
            const doc = normalizeDoc(t.doc)
            const sel = t.selectedId && findTopic(getActiveSheet(doc).root, t.selectedId) ? t.selectedId : getActiveSheet(doc).root.id
            return {
              id: t.id || newTabId(),
              doc,
              path: t.path ?? null,
              fileLabel: t.fileLabel || '未命名',
              dirty: !!t.dirty,
              selectedId: sel,
              past: [],
              future: [],
            }
          })
        if (tabs.length > 0) {
          const active = tabs.find((t) => t.id === draft?.activeTabId) || tabs[0]
          activateTab(active, tabs, { recent, ready: true })
        } else {
          set({ recent, tabs: [], activeTabId: null, hasDoc: false, path: null, fileLabel: '未命名', dirty: false, selectedId: null, past: [], future: [], ready: true })
        }
      } else if (draft && draft.closed) {
        set({
          recent,
          tabs: [],
          activeTabId: null,
          hasDoc: false,
          path: null,
          fileLabel: '未命名',
          dirty: false,
          selectedId: null,
          past: [],
          future: [],
          ready: true,
        })
      } else if (draft && draft.doc && Array.isArray(draft.doc.sheets) && draft.doc.sheets.length > 0) {
        // 兼容旧版单文档草稿
        const doc = normalizeDoc(draft.doc)
        const tab = createTab(doc, draft.path ?? null, draft.fileLabel || '未命名', !!draft.dirty)
        activateTab(tab, [tab], { recent, ready: true })
      } else {
        const tab = createTab(createBlankDoc(true), null, '未命名')
        activateTab(tab, [tab], { recent, ready: true })
      }
      if (!draft) scheduleDraft()
    },

    async refreshRecent() {
      const recent = await window.api.recentList()
      set({ recent })
    },

    setTheme(theme) {
      applyTheme(theme)
      set({ theme })
      saveTheme(theme)
    },

    toggleSidebar() {
      set({ sidebarOpen: !get().sidebarOpen })
    },

    ensureSaved,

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
      const tab = createTab(doc, null, '未命名')
      activateTab(tab, [...get().tabs, tab])
      scheduleDraft()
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
          fileLabel: '未命名',
          dirty: false,
          selectedId: null,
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
      const { doc, path, fileLabel } = get()
      try {
        const res = await window.api.saveXmind({
          path: saveAs ? null : path,
          name: fileLabel,
          doc: normalizeDoc(doc),
          saveAs,
        })
        if (!res.ok) {
          if (!res.canceled) window.alert(res.error || '保存失败')
          return false
        }
        patchActive({ path: res.path || path, fileLabel: res.name || fileLabel, dirty: false })
        get().refreshRecent()
        scheduleDraft()
        return true
      } catch (err) {
        window.alert('保存失败：' + String(err instanceof Error ? err.message : err))
        return false
      }
    },

    async exportPng(dataUrl) {
      const res = await window.api.exportPng(dataUrl, get().fileLabel)
      if (!res.ok && !res.canceled) window.alert(res.error || '导出 PNG 失败')
    },

    async removeRecent(filePath) {
      const recent = await window.api.recentRemove(filePath)
      set({ recent })
    },

    undo() {
      const { past, doc, future, selectedId } = get()
      if (past.length === 0) return
      const prev = past[past.length - 1]
      patchActive({
        doc: prev,
        past: past.slice(0, -1),
        future: [cloneDoc(doc), ...future].slice(0, HISTORY_LIMIT),
        dirty: true,
        selectedId: ensureSelection(prev, selectedId),
      })
      scheduleDraft()
    },

    redo() {
      const { past, doc, future, selectedId } = get()
      if (future.length === 0) return
      const next = future[0]
      patchActive({
        doc: next,
        past: [...past.slice(-(HISTORY_LIMIT - 1)), cloneDoc(doc)],
        future: future.slice(1),
        dirty: true,
        selectedId: ensureSelection(next, selectedId),
      })
      scheduleDraft()
    },

    selectTopic(id) {
      patchActive({ selectedId: id })
    },

    revealTopic(id) {
      const cur = get()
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

    copySelected() {
      const topic = selectedTopicOf(get())
      if (!topic) return false
      topicClipboard = structuredClone(topic)
      try {
        const text = CLIP_PREFIX + JSON.stringify(topicClipboard)
        void navigator.clipboard?.writeText(text).catch(() => {})
      } catch {
        /* 系统剪贴板不可用时仅使用应用内剪贴板 */
      }
      return true
    },

    cutSelected() {
      if (!get().copySelected()) return
      const s = get()
      const sheet = getActiveSheet(s.doc)
      if (s.selectedId && s.selectedId !== sheet.root.id) s.deleteTopic(s.selectedId)
    },

    async pasteClipboard() {
      let topic: Topic | null = topicClipboard
      if (!topic) {
        try {
          const text = await navigator.clipboard?.readText()
          topic = parseClipboardTopic(text)
        } catch {
          /* 读取系统剪贴板失败时忽略 */
        }
      }
      if (!topic) return false
      const cur = get()
      if (!cur.hasDoc || !cur.activeTabId) return false
      const doc = cloneDoc(cur.doc)
      const sheet = getActiveSheet(doc)
      const parent = findTopic(sheet.root, cur.selectedId) || sheet.root
      const copy = reIdTopic(topic)
      parent.children.push(copy)
      delete parent.collapsed
      commit(doc, copy.id)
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

    addChild(parentId, title) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const parent = findTopic(sheet.root, parentId) || sheet.root
      const topic = createTopic(title.trim() || '新主题')
      parent.children.push(topic)
      parent.collapsed = false
      commit(doc, topic.id)
    },

    addSibling(id, title) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      const parent = findParent(sheet.root, id)
      const topic = createTopic(title.trim() || '新主题')
      if (!parent) {
        sheet.root.children.push(topic)
        sheet.root.collapsed = false
        commit(doc, topic.id)
        return
      }
      const idx = parent.children.findIndex((c) => c.id === id)
      parent.children.splice(idx + 1, 0, topic)
      commit(doc, topic.id)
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

    deleteTopic(id) {
      const doc = cloneDoc(get().doc)
      const sheet = getActiveSheet(doc)
      if (sheet.root.id === id) return
      const parent = findParent(sheet.root, id)
      if (!parent) return
      parent.children = parent.children.filter((c) => c.id !== id)
      commit(doc, parent.id)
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
      if (patch === null) {
        delete topic.style
      } else {
        const merged: TopicStyle = cleanStyle({ ...(topic.style || {}), ...patch } as TopicStyle)
        for (const key of Object.keys(patch) as (keyof TopicStyle)[]) {
          if (patch[key] === undefined) delete (merged as Record<string, unknown>)[key]
        }
        if (hasStyle(merged)) topic.style = merged
        else delete topic.style
      }
      commit(doc, id)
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

      if (pos === 'child') {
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
      const sheet = createSheet(`画布 ${doc.sheets.length + 1}`)
      doc.sheets.push(sheet)
      doc.activeSheetId = sheet.id
      commit(doc, sheet.root.id)
      patchActive({ viewNonce: Date.now() })
    },

    deleteSheet(sheetId) {
      const cur = get()
      if (cur.doc.sheets.length <= 1) return
      if (!window.confirm('删除该画布及其中的所有内容？此操作可通过撤销恢复。')) return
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
