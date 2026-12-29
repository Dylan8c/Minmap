import { FONT_IDS } from './fonts'
import type {
  LayoutMode,
  MapDoc,
  Sheet,
  Topic,
  TopicAttachment,
  TopicImage,
  TopicStyle,
  TopicTask,
} from '../types'
import { t } from './lang'

export function uid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

export function createTopic(title: string, extra: Partial<Topic> = {}): Topic {
  return { id: uid(), title, children: [], ...extra }
}

export function createSheet(title: string, structure: LayoutMode = 'logical-right', withHints = false): Sheet {
  const root = createTopic(t('中心主题', 'Central Topic'))
  if (withHints) {
    root.children = ['主题 1', '主题 2', '主题 3'].map((title, i) => createTopic(t(title, `Topic ${i + 1}`)))
  }
  return { id: uid(), title, root, structure }
}

export function createBlankDoc(withHints = true): MapDoc {
  const sheet = createSheet(t('画布 1', 'Canvas 1'), 'logical-right', withHints)
  return { sheets: [sheet], activeSheetId: sheet.id }
}

export function findTopic(root: Topic, id: string | null | undefined): Topic | null {
  if (!id) return null
  if (root.id === id) return root
  for (const c of root.children) {
    const hit = findTopic(c, id)
    if (hit) return hit
  }
  return null
}

export function findParent(root: Topic, id: string): Topic | null {
  for (const c of root.children) {
    if (c.id === id) return root
    const hit = findParent(c, id)
    if (hit) return hit
  }
  return null
}

export function isDescendant(ancestor: Topic, id: string): boolean {
  for (const c of ancestor.children) {
    if (c.id === id || isDescendant(c, id)) return true
  }
  return false
}

/** 外框 / 概要包含的根节点 id 列表（兼容旧版仅 topicId 的单节点数据） */
export function groupRootIds(g: { topicId: string; topicIds?: string[] }): string[] {
  return g.topicIds?.length ? g.topicIds : [g.topicId]
}

export function countTopics(topic: Topic): number {
  return 1 + topic.children.reduce((acc, c) => acc + countTopics(c), 0)
}

export function hasStyle(style?: TopicStyle): boolean {
  if (!style) return false
  return Object.values(style).some((v) => v !== undefined && v !== null && v !== false && v !== '')
}

const SHAPES = new Set(['rounded', 'rect', 'pill', 'underline'])

/** 规范化主题字段（去掉空样式/空备注），保证落盘干净 */
export function normalizeTopic(topic: Topic): Topic {
  const style = topic.style ? cleanStyle(topic.style) : undefined
  const labels = Array.isArray(topic.labels)
    ? Array.from(new Set(topic.labels.map((l) => String(l).trim()).filter(Boolean)))
    : []
  const ox = typeof topic.offsetX === 'number' && Number.isFinite(topic.offsetX) ? Math.round(topic.offsetX) : 0
  const oy = typeof topic.offsetY === 'number' && Number.isFinite(topic.offsetY) ? Math.round(topic.offsetY) : 0
  const tw =
    typeof topic.width === 'number' && Number.isFinite(topic.width) && topic.width > 0
      ? Math.min(900, Math.max(60, Math.round(topic.width)))
      : 0
  const task = cleanTask(topic.task)
  return {
    id: topic.id || uid(),
    title: topic.title ?? '',
    children: (topic.children || []).map(normalizeTopic),
    collapsed: topic.collapsed || undefined,
    note: topic.note && topic.note.trim() ? topic.note : undefined,
    href: topic.href && topic.href.trim() ? topic.href.trim() : undefined,
    labels: labels.length ? labels : undefined,
    icon: topic.icon && topic.icon.trim() ? topic.icon.trim() : undefined,
    style: hasStyle(style) ? style : undefined,
    task,
    image: cleanImage(topic.image),
    attachments: cleanAttachments(topic.attachments),
    offsetX: ox !== 0 ? ox : undefined,
    offsetY: oy !== 0 ? oy : undefined,
    width: tw || undefined,
    floatingCenter: topic.floatingCenter ? true : undefined,
  }
}

function cleanTask(task?: TopicTask): TopicTask | undefined {
  if (!task) return undefined
  const out: TopicTask = {}
  if (task.done) out.done = true
  if (typeof task.progress === 'number' && Number.isFinite(task.progress)) {
    const p = Math.max(0, Math.min(100, Math.round(task.progress)))
    if (p !== 0) out.progress = p
  }
  if (task.assignee && task.assignee.trim()) out.assignee = task.assignee.trim()
  if (task.due && task.due.trim()) out.due = task.due.trim()
  // 即使所有字段为空也保留（空对象表示「未开始的任务节点」）
  return out
}

function cleanImage(image?: TopicImage): TopicImage | undefined {
  if (!image || !image.src) return undefined
  const out: TopicImage = { src: image.src }
  if (image.path) out.path = image.path
  if (typeof image.width === 'number' && image.width > 0) out.width = Math.round(image.width)
  if (typeof image.height === 'number' && image.height > 0) out.height = Math.round(image.height)
  return out
}

function cleanAttachments(list?: TopicAttachment[]): TopicAttachment[] | undefined {
  if (!Array.isArray(list)) return undefined
  const out = list
    .filter((a) => a && a.id && a.name)
    .map((a) => {
      const item: TopicAttachment = { id: a.id, name: a.name }
      if (a.data) item.data = a.data
      if (a.path) item.path = a.path
      if (typeof a.size === 'number' && a.size >= 0) item.size = a.size
      return item
    })
  return out.length ? out : undefined
}

export function cleanStyle(style: TopicStyle): TopicStyle {
  const out: TopicStyle = {}
  if (style.fill) out.fill = style.fill
  if (style.color) out.color = style.color
  if (style.bold) out.bold = true
  if (style.italic) out.italic = true
  if (typeof style.fontSize === 'number' && Number.isFinite(style.fontSize)) out.fontSize = style.fontSize
  if (style.shape && SHAPES.has(style.shape)) out.shape = style.shape
  if (style.fontFamily && FONT_IDS.has(style.fontFamily)) out.fontFamily = style.fontFamily
  if (style.branchColor) out.branchColor = style.branchColor
  return out
}

/** 找到节点所在支路的根（中心主题的第一层子节点）；节点本身是中心主题时返回 null */
export function findBranchRoot(root: Topic, id: string | null | undefined): Topic | null {
  if (!id || id === root.id) return null
  for (const c of root.children) {
    if (c.id === id || findTopic(c, id)) return c
  }
  return null
}

export function getActiveSheet(doc: MapDoc): Sheet {
  return doc.sheets.find((s) => s.id === doc.activeSheetId) || doc.sheets[0]
}

export function cloneDoc(doc: MapDoc): MapDoc {
  return structuredClone(doc)
}

/** 找到主题所在的根分支索引（用于支路配色），根节点返回 -1 */
export function branchIndexOf(root: Topic, id: string): number {
  if (root.id === id) return -1
  for (let i = 0; i < root.children.length; i++) {
    const c = root.children[i]
    if (c.id === id || findTopic(c, id)) return i
  }
  return -1
}
