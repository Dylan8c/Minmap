/**
 * 备注富文本渲染：把少量 Markdown 语法转成安全的 HTML。
 * 始终先转义原始文本，只放行白名单语法，链接仅允许 http(s) / mailto。
 */
const SAFE_URL = /^(https?:\/\/|mailto:)/i

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function inline(raw: string): string {
  let s = escapeHtml(raw)
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>')
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>')
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, text: string, url: string) => {
    const decoded = url.replace(/&amp;/g, '&')
    if (!SAFE_URL.test(decoded)) return text
    return `<a href="${escapeHtml(decoded)}" target="_blank" rel="noreferrer noopener">${text}</a>`
  })
  return s
}

/** 备注文本 → 安全 HTML（可用于 dangerouslySetInnerHTML） */
export function renderNoteHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let listType: 'ul' | 'ol' | null = null
  let inCode = false
  const codeBuf: string[] = []

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`)
      listType = null
    }
  }

  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      if (inCode) {
        out.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`)
        codeBuf.length = 0
        inCode = false
      } else {
        closeList()
        inCode = true
      }
      continue
    }
    if (inCode) {
      codeBuf.push(raw)
      continue
    }
    const line = raw.trimEnd()
    if (!line.trim()) {
      closeList()
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      closeList()
      out.push(`<div class="note-h">${inline(heading[2])}</div>`)
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      closeList()
      out.push(`<blockquote>${inline(line.replace(/^\s*>\s?/, ''))}</blockquote>`)
      continue
    }
    const ul = /^\s*[-*+]\s+(.*)$/.exec(line)
    if (ul) {
      if (listType !== 'ul') {
        closeList()
        out.push('<ul>')
        listType = 'ul'
      }
      out.push(`<li>${inline(ul[1])}</li>`)
      continue
    }
    const ol = /^\s*\d{1,3}[.)]\s+(.*)$/.exec(line)
    if (ol) {
      if (listType !== 'ol') {
        closeList()
        out.push('<ol>')
        listType = 'ol'
      }
      out.push(`<li>${inline(ol[1])}</li>`)
      continue
    }
    closeList()
    out.push(`<p>${inline(line)}</p>`)
  }
  if (inCode && codeBuf.length) {
    out.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`)
  }
  closeList()
  return out.join('')
}

/**
 * Release 说明 Markdown → 安全 HTML：支持标题、段落、嵌套有序/无序列表、引用、分割线、
 * 代码块与行内格式（粗体、斜体、行内代码、链接），用于更新弹窗保持与 GitHub Release 一致的层级。
 */
export function renderReleaseNotesHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  const stack: { type: 'ul' | 'ol'; indent: number; liOpen: boolean }[] = []
  let inCode = false
  const codeBuf: string[] = []

  const closeList = () => {
    const top = stack.pop()
    if (!top) return
    if (top.liOpen) out.push('</li>')
    out.push(`</${top.type}>`)
  }
  const closeAllLists = () => {
    while (stack.length) closeList()
  }

  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      if (inCode) {
        out.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`)
        codeBuf.length = 0
        inCode = false
      } else {
        closeAllLists()
        inCode = true
      }
      continue
    }
    if (inCode) {
      codeBuf.push(raw)
      continue
    }
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) {
      closeAllLists()
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      closeAllLists()
      const level = heading[1].length
      out.push(`<div class="release-h release-h${level}">${inline(heading[2])}</div>`)
      continue
    }
    if (/^\s*---+\s*$/.test(line)) {
      closeAllLists()
      out.push('<hr/>')
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      closeAllLists()
      out.push(`<blockquote>${inline(line.replace(/^\s*>\s?/, ''))}</blockquote>`)
      continue
    }
    const ul = /^(\s*)[-*+]\s+(.*)$/.exec(line)
    const ol = /^(\s*)\d{1,3}[.)]\s+(.*)$/.exec(line)
    if (ul || ol) {
      const type: 'ul' | 'ol' = ul ? 'ul' : 'ol'
      const indent = (ul ? ul[1] : ol![1]).length
      const content = ul ? ul[2] : ol![2]
      while (stack.length && stack[stack.length - 1].indent > indent) closeList()
      if (!stack.length || stack[stack.length - 1].indent < indent) {
        out.push(`<${type}>`)
        stack.push({ type, indent, liOpen: false })
      } else if (stack[stack.length - 1].type !== type) {
        closeList()
        out.push(`<${type}>`)
        stack.push({ type, indent, liOpen: false })
      } else if (stack[stack.length - 1].liOpen) {
        out.push('</li>')
      }
      out.push(`<li>${inline(content)}`)
      stack[stack.length - 1].liOpen = true
      continue
    }
    closeAllLists()
    out.push(`<p>${inline(line)}</p>`)
  }
  if (inCode && codeBuf.length) {
    out.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`)
  }
  closeAllLists()
  return out.join('')
}
