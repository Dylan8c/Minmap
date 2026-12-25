import type { Topic } from '../types'
import { createTopic } from './tree'

/** Markdown 大纲 → 脑图树的解析结果 */
export interface MarkdownParseResult {
  root: Topic
  /** 解析过程中的提示（例如代码块被忽略） */
  hints: string[]
}

const HEADING_RE = /^(\s*)(#{1,6})\s+(.*)$/
const BULLET_RE = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/
const TASK_RE = /^\[([ xX])\]\s+(.*)$/

function normalizeIndent(ws: string): number {
  let n = 0
  for (const ch of ws) n += ch === '\t' ? 4 : 1
  return n
}

/** 去掉行内 Markdown 标记，得到用于节点标题的纯文本 */
function stripInline(text: string): string {
  return text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 解析 Markdown 大纲为脑图树。
 * 支持标题（#）、无序/有序列表（缩进决定层级）、任务列表（- [ ] / - [x]）。
 * 非结构性文本会并入最近节点的备注，代码块内容整体忽略。
 */
export function parseMarkdownOutline(markdown: string, fallbackTitle = '导入的大纲'): MarkdownParseResult {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const virtualRoot = createTopic(fallbackTitle)
  const hints: string[] = []
  /** 结构栈：rank 越大层级越深 */
  const stack: { rank: number; topic: Topic }[] = []
  /** 列表缩进栈，用于把缩进换算成层级 */
  const itemStack: { indent: number; rank: number }[] = []
  let baseRank = 0
  let inFence = false
  let fenceLines = 0

  const topLevel: Topic[] = []

  const attach = (topic: Topic, rank: number) => {
    while (stack.length && stack[stack.length - 1].rank >= rank) stack.pop()
    if (stack.length) {
      stack[stack.length - 1].topic.children.push(topic)
    } else {
      virtualRoot.children.push(topic)
      topLevel.push(topic)
    }
    stack.push({ rank, topic })
  }

  const appendNote = (text: string) => {
    const cur = stack.length ? stack[stack.length - 1].topic : virtualRoot
    const line = stripInline(text)
    if (!line) return
    cur.note = cur.note ? `${cur.note}\n${line}` : line
  }

  for (const raw of lines) {
    const line = raw.trimEnd()
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      if (inFence) fenceLines = 0
      else if (fenceLines > 0) hints.push(`忽略 ${fenceLines} 行代码块内容`)
      continue
    }
    if (inFence) {
      fenceLines++
      continue
    }
    if (!line.trim()) continue

    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[2].length
      const title = stripInline(heading[3]) || '未命名主题'
      itemStack.length = 0
      baseRank = level
      attach(createTopic(title), level)
      continue
    }

    const bullet = BULLET_RE.exec(line)
    if (bullet) {
      const indent = normalizeIndent(bullet[1])
      let text = bullet[3].trim()
      const extra: Partial<Topic> = {}
      const task = TASK_RE.exec(text)
      if (task) {
        extra.task = task[1].toLowerCase() === 'x' ? { done: true } : {}
        text = task[2]
      }
      while (itemStack.length && itemStack[itemStack.length - 1].indent >= indent) itemStack.pop()
      const rank = itemStack.length ? itemStack[itemStack.length - 1].rank + 1 : Math.max(baseRank, 0) + 1
      itemStack.push({ indent, rank })
      const title = stripInline(text) || '未命名主题'
      attach(createTopic(title, extra), rank)
      continue
    }

    // 普通文本：并入最近节点的备注
    appendNote(line)
  }

  // 只有一个顶级节点时，直接用它作为中心主题，避免多出一层
  if (topLevel.length === 1) {
    return { root: topLevel[0], hints }
  }
  if (topLevel.length === 0) {
    hints.push('未识别到标题或列表结构，已生成空白中心主题')
  }
  return { root: virtualRoot, hints }
}

/** OPML 大纲 → 脑图树（保留嵌套结构，尽量还原 Minmap 导出的备注/任务/标签属性） */
export function parseOpmlOutline(opml: string, fallbackTitle = '导入的大纲'): MarkdownParseResult {
  const hints: string[] = []
  try {
    const doc = new DOMParser().parseFromString(opml, 'application/xml')
    if (doc.getElementsByTagName('parsererror').length > 0) {
      hints.push('OPML 内容解析失败，已生成空白中心主题')
      return { root: createTopic(fallbackTitle), hints }
    }
    const convert = (el: Element): Topic => {
      const title = (el.getAttribute('text') || el.getAttribute('title') || '').trim() || '未命名主题'
      const extra: Partial<Topic> = {}
      const note = el.getAttribute('_note') || el.getAttribute('note')
      if (note && note.trim()) extra.note = note.trim()
      const labels = el.getAttribute('_labels')
      if (labels) {
        const list = labels.split(',').map((s) => s.trim()).filter(Boolean)
        if (list.length) extra.labels = list
      }
      const task = el.getAttribute('_task')
      if (task) extra.task = task === 'done' ? { done: true } : {}
      const topic = createTopic(title, extra)
      for (const child of Array.from(el.children)) {
        if (child.tagName.toLowerCase() === 'outline') topic.children.push(convert(child))
      }
      return topic
    }
    const bodies = Array.from(doc.documentElement ? doc.documentElement.getElementsByTagName('body') : [])
    const body = bodies[0]
    const topEls = body
      ? Array.from(body.children).filter((c) => c.tagName.toLowerCase() === 'outline')
      : []
    if (topEls.length === 0) {
      hints.push('未找到 OPML 大纲节点，已生成空白中心主题')
      return { root: createTopic(fallbackTitle), hints }
    }
    if (topEls.length === 1) return { root: convert(topEls[0]), hints }
    const root = createTopic(fallbackTitle)
    topEls.forEach((el) => root.children.push(convert(el)))
    return { root, hints }
  } catch {
    hints.push('OPML 内容解析失败，已生成空白中心主题')
    return { root: createTopic(fallbackTitle), hints }
  }
}

function inlineText(text: string): string {
  return text.replace(/\s*\n+\s*/g, ' ').trim()
}

/** 脑图树 → Markdown 大纲（标题 + 缩进列表） */
export function toMarkdown(root: Topic): string {
  const out: string[] = []
  out.push(`# ${inlineText(root.title) || '中心主题'}`)
  if (root.note) {
    for (const line of root.note.split('\n')) out.push(`> ${line}`)
  }
  const walk = (topic: Topic, depth: number) => {
    const indent = '  '.repeat(depth)
    for (const child of topic.children) {
      const box = child.task ? (child.task.done ? '[x] ' : '[ ] ') : ''
      const labels = (child.labels || []).map((l) => `#${l.replace(/\s+/g, '-')}`).join(' ')
      const tail = labels ? ` ${labels}` : ''
      out.push(`${indent}- ${box}${inlineText(child.title) || '未命名主题'}${tail}`)
      if (child.note) {
        for (const line of child.note.split('\n')) out.push(`${indent}  > ${line}`)
      }
      walk(child, depth + 1)
    }
  }
  walk(root, 0)
  return `${out.join('\n')}\n`
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 脑图树 → OPML 2.0（可导入 Workflowy / 幕布 / OmniOutliner 等大纲工具） */
export function toOpml(root: Topic, docTitle = 'Minmap 脑图'): string {
  const node = (topic: Topic, depth: number): string => {
    const pad = '  '.repeat(depth)
    const attrs = [`text="${escapeXml(inlineText(topic.title) || '未命名主题')}"`]
    if (topic.note) attrs.push(`_note="${escapeXml(topic.note)}"`)
    if (topic.task) attrs.push(`_task="${topic.task.done ? 'done' : 'todo'}"`)
    if (topic.labels?.length) attrs.push(`_labels="${escapeXml(topic.labels.join(','))}"`)
    if (!topic.children.length) return `${pad}<outline ${attrs.join(' ')}/>`
    const kids = topic.children.map((c) => node(c, depth + 1)).join('\n')
    return `${pad}<outline ${attrs.join(' ')}>\n${kids}\n${pad}</outline>`
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${escapeXml(docTitle)}</title>`,
    '  </head>',
    '  <body>',
    node(root, 2),
    '  </body>',
    '</opml>',
    '',
  ].join('\n')
}
