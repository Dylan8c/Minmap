import { useStore } from '../store'
import type { DropPosition, Topic, TopicStyle, TopicTask } from '../types'
import { findTopic, getActiveSheet } from './tree'
import { parseMarkdownOutline } from './markdown'
import { TEMPLATES } from './templates'

export interface McpActionResult {
  ok: boolean
  text?: string
  error?: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function currentSheet() {
  return getActiveSheet(useStore.getState().doc)
}

/** 把 update_topic 的字段补丁应用到指定节点，返回已更新的字段名 */
function applyTopicFields(
  id: string,
  args: Record<string, unknown>,
  allowTitle: boolean,
): { updated: string[]; error?: string } {
  const get = () => useStore.getState()
  const cur = findTopic(currentSheet().root, id)
  if (!cur) return { updated: [], error: `未找到节点：${id}` }
  const updated: string[] = []

  if (allowTitle && args.title !== undefined) {
    if (typeof args.title !== 'string' || !args.title.trim()) {
      return { updated, error: 'title 必须是非空字符串' }
    }
    get().renameTopic(id, args.title)
    updated.push('title')
  }

  const hasNote = args.note !== undefined
  const hasHref = args.href !== undefined
  const hasLabels = args.labels !== undefined
  if (hasNote || hasHref || hasLabels) {
    const note = hasNote ? (args.note === null ? '' : String(args.note)) : cur.note || ''
    const href = hasHref ? (args.href === null ? '' : String(args.href)) : cur.href || ''
    let labels: string[] = cur.labels || []
    if (hasLabels) {
      if (args.labels === null) labels = []
      else if (!Array.isArray(args.labels)) return { updated, error: 'labels 必须是字符串数组' }
      else labels = args.labels.map((x) => String(x))
    }
    get().setTopicMeta(id, { note, href, labels })
    if (hasNote) updated.push('note')
    if (hasHref) updated.push('href')
    if (hasLabels) updated.push('labels')
  }

  if (args.icon !== undefined) {
    const icon = args.icon === null ? '' : String(args.icon).trim()
    get().setTopicIcon(id, icon || null)
    updated.push('icon')
  }

  if (args.task !== undefined) {
    if (args.task === null) {
      get().setTopicTask(id, null)
    } else if (isRecord(args.task)) {
      const t = args.task
      const patch: Partial<TopicTask> = {}
      if (t.done !== undefined) patch.done = !!t.done
      if (t.progress !== undefined) {
        const n = Number(t.progress)
        if (!Number.isFinite(n)) return { updated, error: 'task.progress 必须是数字' }
        patch.progress = Math.max(0, Math.min(100, Math.round(n)))
      }
      if (t.assignee !== undefined) patch.assignee = t.assignee === null ? '' : String(t.assignee)
      if (t.due !== undefined) patch.due = t.due === null ? '' : String(t.due)
      if (!Object.keys(patch).length) {
        return { updated, error: 'task 没有可更新的字段（done / progress / assignee / due）' }
      }
      get().setTopicTask(id, patch)
    } else {
      return { updated, error: 'task 必须是对象或 null' }
    }
    updated.push('task')
  }

  if (args.style !== undefined) {
    if (args.style === null) {
      get().setTopicsStyle([id], null)
    } else if (isRecord(args.style)) {
      const st = args.style
      const patch: Partial<TopicStyle> = {}
      if (st.fill !== undefined) patch.fill = st.fill === null ? undefined : String(st.fill)
      if (st.color !== undefined) patch.color = st.color === null ? undefined : String(st.color)
      if (st.bold !== undefined) patch.bold = st.bold === null ? undefined : !!st.bold
      if (st.italic !== undefined) patch.italic = st.italic === null ? undefined : !!st.italic
      if (st.shape !== undefined) {
        const shape = st.shape === null ? '' : String(st.shape)
        if (shape && !['rounded', 'rect', 'pill', 'underline'].includes(shape)) {
          return { updated, error: 'style.shape 仅支持 rounded / rect / pill / underline' }
        }
        patch.shape = shape ? (shape as TopicStyle['shape']) : undefined
      }
      if (st.fontFamily !== undefined) {
        patch.fontFamily = st.fontFamily === null || st.fontFamily === '' ? undefined : String(st.fontFamily)
      }
      if (st.branchColor !== undefined) {
        patch.branchColor = st.branchColor === null ? undefined : String(st.branchColor)
      }
      if (st.fontSize !== undefined) {
        const n = Number(st.fontSize)
        if (!Number.isFinite(n)) return { updated, error: 'style.fontSize 必须是数字' }
        patch.fontSize = Math.max(11, Math.min(48, Math.round(n)))
      }
      if (!Object.keys(patch).length) {
        return { updated, error: 'style 没有可更新的字段（fill/color/bold/italic/fontSize/shape/fontFamily/branchColor）' }
      }
      get().setTopicsStyle([id], patch)
    } else {
      return { updated, error: 'style 必须是对象或 null' }
    }
    updated.push('style')
  }

  return { updated }
}

function createTopic(args: unknown): McpActionResult {
  if (!isRecord(args)) return { ok: false, error: '参数必须是对象' }
  const title = typeof args.title === 'string' ? args.title.trim() : ''
  if (!title) return { ok: false, error: '缺少必填参数 title' }
  const state = useStore.getState()
  if (!state.hasDoc) return { ok: false, error: 'Minmap 当前没有打开的思维导图' }
  const sheet = getActiveSheet(state.doc)
  const parentArg = typeof args.parent_id === 'string' ? args.parent_id.trim() : ''
  const parentId = parentArg || sheet.root.id
  if (!findTopic(sheet.root, parentId)) return { ok: false, error: `未找到父节点：${parentId}` }
  const id = state.addChild(parentId, title)
  if (!id) return { ok: false, error: '创建节点失败' }
  const extra: Record<string, unknown> = { ...args }
  delete extra.parent_id
  delete extra.title
  let updated: string[] = []
  if (Object.keys(extra).length) {
    const res = applyTopicFields(id, extra, false)
    if (res.error) {
      return { ok: false, error: `节点已创建（id=${id}），但附加字段设置失败：${res.error}` }
    }
    updated = res.updated
  }
  return {
    ok: true,
    text: `已创建节点：\n${JSON.stringify({ id, parentId, title, fields: updated }, null, 2)}`,
  }
}

function updateTopic(args: unknown): McpActionResult {
  if (!isRecord(args)) return { ok: false, error: '参数必须是对象' }
  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (!id) return { ok: false, error: '缺少必填参数 id' }
  if (!findTopic(currentSheet().root, id)) return { ok: false, error: `未找到节点：${id}` }
  const rest: Record<string, unknown> = { ...args }
  delete rest.id
  if (!Object.keys(rest).length) {
    return { ok: false, error: '没有提供可更新的字段（title/note/href/labels/icon/task/style）' }
  }
  const res = applyTopicFields(id, rest, true)
  if (res.error) return { ok: false, error: res.error }
  return { ok: true, text: `已更新节点 ${id}：${res.updated.join(', ')}` }
}

function deleteTopic(args: unknown): McpActionResult {
  if (!isRecord(args)) return { ok: false, error: '参数必须是对象' }
  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (!id) return { ok: false, error: '缺少必填参数 id' }
  const state = useStore.getState()
  if (!state.hasDoc) return { ok: false, error: 'Minmap 当前没有打开的思维导图' }
  const sheet = getActiveSheet(state.doc)
  if (id === sheet.root.id) return { ok: false, error: '不能删除根节点（中心主题）' }
  const target = findTopic(sheet.root, id)
  if (!target) return { ok: false, error: `未找到节点：${id}` }
  state.deleteTopics([id])
  return { ok: true, text: `已删除节点：${id}（${target.title}）` }
}

function moveTopic(args: unknown): McpActionResult {
  if (!isRecord(args)) return { ok: false, error: '参数必须是对象' }
  const id = typeof args.id === 'string' ? args.id.trim() : ''
  const targetId = typeof args.target_id === 'string' ? args.target_id.trim() : ''
  if (!id) return { ok: false, error: '缺少必填参数 id' }
  if (!targetId) return { ok: false, error: '缺少必填参数 target_id' }
  if (id === targetId) return { ok: false, error: '不能把节点移动到自身' }
  const posRaw = typeof args.position === 'string' ? args.position.trim() : 'child'
  if (!['child', 'before', 'after'].includes(posRaw)) {
    return { ok: false, error: 'position 仅支持 child / before / after' }
  }
  const position = posRaw as DropPosition
  const state = useStore.getState()
  if (!state.hasDoc) return { ok: false, error: 'Minmap 当前没有打开的思维导图' }
  const sheet = getActiveSheet(state.doc)
  if (id === sheet.root.id) return { ok: false, error: '不能移动根节点（中心主题）' }
  if (!findTopic(sheet.root, id)) return { ok: false, error: `未找到节点：${id}` }
  if (!findTopic(sheet.root, targetId)) return { ok: false, error: `未找到目标节点：${targetId}` }
  const ok = state.moveTopicTo(id, targetId, position)
  if (!ok) return { ok: false, error: '移动失败（不能把节点移动到它自己的子节点下）' }
  const posLabel = position === 'child' ? '的子节点下' : position === 'before' ? '之前' : '之后'
  return { ok: true, text: `已将节点 ${id} 移动到 ${targetId} ${posLabel}` }
}

function createOutline(args: unknown): McpActionResult {
  if (!isRecord(args)) return { ok: false, error: '参数必须是对象' }
  const outline = typeof args.outline === 'string' ? args.outline : ''
  if (!outline.trim()) return { ok: false, error: '缺少必填参数 outline（Markdown 大纲文本）' }
  const state = useStore.getState()
  if (!state.hasDoc) return { ok: false, error: 'Minmap 当前没有打开的思维导图' }
  const sheet = getActiveSheet(state.doc)
  const parentId = typeof args.parent_id === 'string' && args.parent_id.trim() ? args.parent_id.trim() : sheet.root.id
  if (!findTopic(sheet.root, parentId)) return { ok: false, error: `未找到父节点：${parentId}` }
  const fallbackTitle = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : '大纲'
  const parsed = parseMarkdownOutline(outline, fallbackTitle)
  const rootTopic: Topic = parsed.root
  const id = state.insertSubtree(parentId, rootTopic)
  if (!id) return { ok: false, error: '创建大纲失败' }
  const count = (t: Topic): number => 1 + t.children.reduce((acc, c) => acc + count(c), 0)
  const hint = parsed.hints.length ? `（${parsed.hints[0]}）` : ''
  return {
    ok: true,
    text: `已在父节点 ${parentId} 下创建大纲「${rootTopic.title}」，根节点 id=${id}，共 ${count(rootTopic)} 个节点${hint}`,
  }
}

function applyTemplate(args: unknown): McpActionResult {
  if (!isRecord(args)) return { ok: false, error: '参数必须是对象' }
  const raw = typeof args.template_id === 'string' ? args.template_id.trim() : ''
  if (!raw) return { ok: false, error: '缺少必填参数 template_id' }
  const tpl = TEMPLATES.find((t) => t.id === raw)
  if (!tpl) {
    return { ok: false, error: `未找到模板：${raw}（可用：${TEMPLATES.map((t) => t.id).join('、')}）` }
  }
  const state = useStore.getState()
  if (!state.hasDoc) return { ok: false, error: 'Minmap 当前没有打开的思维导图' }
  const title = state.addSheetFromTemplate(raw)
  if (!title) return { ok: false, error: '应用模板失败' }
  return { ok: true, text: `已根据模板「${tpl.name}」(${raw}) 新建画布「${title}」并切换到该画布` }
}

function setView(args: unknown): McpActionResult {
  if (!isRecord(args)) return { ok: false, error: '参数必须是对象' }
  const state = useStore.getState()
  if (!state.hasDoc) return { ok: false, error: 'Minmap 当前没有打开的思维导图' }
  const sheet = getActiveSheet(state.doc)
  const id = typeof args.topic_id === 'string' ? args.topic_id.trim() : typeof args.id === 'string' ? args.id.trim() : ''
  let target: Topic | null = id ? findTopic(sheet.root, id) : null
  if (!target) {
    const title = typeof args.title === 'string' ? args.title.trim().toLowerCase() : ''
    if (title) {
      const find = (t: Topic): Topic | null => {
        if ((t.title || '').toLowerCase() === title) return t
        for (const c of t.children) {
          const r = find(c)
          if (r) return r
        }
        return null
      }
      target = find(sheet.root)
    }
  }
  if (!target) return { ok: false, error: '未找到要定位的节点（请提供 topic_id 或 title）' }
  state.revealTopic(target.id)
  state.selectTopic(target.id)
  return { ok: true, text: `已定位并选中节点：${target.title}（id=${target.id}）` }
}

/** 应用侧执行 MCP 写入 / 界面定位工具 */
export function applyMcpWrite(tool: string, args: unknown): McpActionResult {
  switch (tool) {
    case 'create_topic':
      return createTopic(args)
    case 'update_topic':
      return updateTopic(args)
    case 'delete_topic':
      return deleteTopic(args)
    case 'move_topic':
      return moveTopic(args)
    case 'create_outline':
      return createOutline(args)
    case 'apply_template':
      return applyTemplate(args)
    case 'set_view':
      return setView(args)
    default:
      return { ok: false, error: `未知工具：${tool}` }
  }
}
