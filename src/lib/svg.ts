import type { GraphLayout, NodeBox } from './layout'
import type { NodeShape, Sheet, ThemePalette } from '../types'
import { branchColor, boxFill, boxTextColor, contrastText, edgeGeometry, hexToRgba, imageBoxRect, subtreeBounds } from './render'
import { groupRootIds } from './tree'
import { t } from './lang'

const FONT_FAMILY = "'Segoe UI', 'Microsoft YaHei', 'PingFang SC', sans-serif"
const EMOJI_FAMILY = "'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif"

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function nodeShape(box: NodeBox): NodeShape {
  const s = box.topic.style?.shape
  return s === 'rect' || s === 'pill' || s === 'underline' || s === 'rounded' ? s : 'rounded'
}

function shapeRadius(box: NodeBox, shape: NodeShape): number {
  if (shape === 'rect') return 0
  if (shape === 'pill') return Math.min(box.h / 2, 22)
  if (shape === 'underline') return 6
  return box.depth === 0 ? 12 : 9
}

function textAttrs(fontSize: number, bold: boolean, italic: boolean, fill: string, family = FONT_FAMILY, extra = ''): string {
  const weight = bold ? ' font-weight="600"' : ''
  const style = italic ? ' font-style="italic"' : ''
  return `font-family="${esc(family)}" font-size="${fontSize}"${weight}${style} fill="${fill}"${extra}`
}

/** 截止日期只显示到日：2026-01-08 → 01-08 */
function shortDue(due: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due.trim())
  return m ? `${m[2]}-${m[3]}` : due.trim()
}

/** 粗略估算文本宽度：中文按 1 个字宽，其余按 0.56 */
function textWidth(text: string, fontSize: number): number {
  let w = 0
  for (const ch of text) w += /[\u3000-\u9fff]/.test(ch) ? fontSize : fontSize * 0.56
  return w
}

/** 把当前脑图导出为独立 SVG 字符串（不含脚本，可直接用浏览器/矢量工具打开） */
export function renderToSvg(layout: GraphLayout, palette: ThemePalette, sheet?: Sheet, padding = 48): string {
  const W = Math.ceil(layout.width + padding * 2)
  const H = Math.ceil(layout.height + padding * 2)
  const out: string[] = []
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`)
  out.push(`<rect width="${W}" height="${H}" fill="${palette.canvasBg}"/>`)
  out.push(`<g transform="translate(${padding - layout.minX},${padding - layout.minY})">`)

  const byId = new Map<string, NodeBox>()
  for (const b of layout.boxes) byId.set(b.topic.id, b)
  const parentOf = new Map<string, string | null>()
  for (const b of layout.boxes) parentOf.set(b.topic.id, b.parentId)

  // 1. 外框（分组）
  for (const boundary of sheet?.boundaries || []) {
    const roots = groupRootIds(boundary)
    const rootSet = new Set(roots)
    const rootBox = roots.map((id) => byId.get(id)).find(Boolean)
    if (!rootBox) continue
    let minX = rootBox.x
    let minY = rootBox.y
    let maxX = rootBox.x + rootBox.w
    let maxY = rootBox.y + rootBox.h
    for (const b of layout.boxes) {
      let inBranch = rootSet.has(b.topic.id)
      let cur: string | null = parentOf.get(b.topic.id) || null
      let guard = 0
      while (!inBranch && cur && guard++ < 1000) {
        if (rootSet.has(cur)) inBranch = true
        cur = parentOf.get(cur) || null
      }
      if (!inBranch) continue
      minX = Math.min(minX, b.x)
      minY = Math.min(minY, b.y)
      maxX = Math.max(maxX, b.x + b.w)
      maxY = Math.max(maxY, b.y + b.h)
    }
    const pad = 16
    const x = minX - pad
    const y = minY - pad
    const w = maxX - minX + pad * 2
    const h = maxY - minY + pad * 2
    const color = branchColor(palette, rootBox)
    out.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${color}" fill-opacity="${palette.dark ? 0.1 : 0.07}" stroke="${color}" stroke-opacity="0.6" stroke-width="1.6" stroke-dasharray="6 4"/>`,
    )
    if (boundary.title) {
      const tw = boundary.title.length * 11 + 14
      out.push(`<rect x="${x + 10}" y="${y - 10}" width="${tw}" height="20" rx="10" fill="${color}"/>`)
      out.push(
        `<text x="${x + 17}" y="${y + 1}" ${textAttrs(11, true, false, '#ffffff')} dominant-baseline="middle">${esc(boundary.title)}</text>`,
      )
    }
  }

  // 2. 连线
  const edgeStyle = sheet?.edgeStyle || 'curve'
  const edgeWidth = sheet?.edgeWidth ?? 1.6
  for (const e of layout.edges) {
    const color = branchColor(palette, e.to)
    const g = edgeGeometry(e.from, e.to, layout.mode, edgeStyle, edgeWidth)
    if (g.fill) {
      out.push(`<path d="${g.d}" fill="${color}" fill-opacity="0.78"/>`)
    } else {
      out.push(
        `<path d="${g.d}" fill="none" stroke="${color}" stroke-opacity="0.72" stroke-width="${g.width}" stroke-linecap="round" stroke-linejoin="round"/>`,
      )
    }
  }

  // 3. 概要括号
  for (const s of sheet?.summaries || []) {
    const roots = groupRootIds(s)
    const box = roots.map((id) => byId.get(id)).find(Boolean)
    if (!box) continue
    // 概要范围与画布一致：各根节点 + 全部可见子孙
    const r = subtreeBounds(roots, layout) || { x: box.x, y: box.y, w: box.w, h: box.h }
    const color = branchColor(palette, box)
    const horizontal = layout.mode !== 'org'
    let d = ''
    let labelX = 0
    let labelY = 0
    if (horizontal) {
      const leftSide = layout.mode === 'logical-left' || box.dir < 0
      const bx = leftSide ? r.x - 18 : r.x + r.w + 18
      const tickX = leftSide ? bx - 8 : bx + 8
      const outerX = leftSide ? r.x - 8 : r.x + r.w + 8
      const midY = r.y + r.h / 2
      d = `M${outerX} ${r.y} L${bx} ${r.y} L${bx} ${r.y + r.h} L${outerX} ${r.y + r.h} M${bx} ${midY} L${tickX} ${midY}`
      labelX = leftSide ? bx - 46 : bx + 46
      labelY = midY
    } else {
      const by = r.y + r.h + 18
      const midX = r.x + r.w / 2
      d = `M${r.x} ${r.y + r.h + 8} L${r.x} ${by} L${r.x + r.w} ${by} L${r.x + r.w} ${r.y + r.h + 8} M${midX} ${by} L${midX} ${by + 8}`
      labelX = midX
      labelY = by + 22
    }
    out.push(`<path d="${d}" fill="none" stroke="${color}" stroke-opacity="0.85" stroke-width="1.8"/>`)
    const text = s.title || t('概要', 'Summary')
    const tw = text.length * 11 + 14
    out.push(`<rect x="${labelX - tw / 2}" y="${labelY - 10}" width="${tw}" height="20" rx="10" fill="${palette.dark ? '#2a3040' : '#ffffff'}" stroke="${color}" stroke-opacity="0.55"/>`)
    out.push(
      `<text x="${labelX}" y="${labelY + 1}" text-anchor="middle" ${textAttrs(11, true, false, color)} dominant-baseline="middle">${esc(text)}</text>`,
    )
  }

  // 4. 关系线
  for (const rel of sheet?.relationships || []) {
    const from = byId.get(rel.from)
    const to = byId.get(rel.to)
    if (!from || !to) continue
    const c0 = { x: from.x + from.w / 2, y: from.y + from.h / 2 }
    const c2 = { x: to.x + to.w / 2, y: to.y + to.h / 2 }
    const p0 = rectEdgePoint(from, c2)
    const p2 = rectEdgePoint(to, c0)
    const len = Math.hypot(c2.x - c0.x, c2.y - c0.y) || 1
    const ux = (c2.x - c0.x) / len
    const uy = (c2.y - c0.y) / len
    const mx = (p0.x + p2.x) / 2
    const my = (p0.y + p2.y) / 2
    const bend = Math.min(64, Math.max(22, len * 0.16)) * (ux >= 0 ? 1 : -1)
    const p1 = { x: mx - uy * bend * 0.6, y: my + ux * bend * 0.6 }
    const color = palette.selection
    out.push(
      `<path d="M${p0.x} ${p0.y} Q${p1.x} ${p1.y} ${p2.x} ${p2.y}" fill="none" stroke="${color}" stroke-width="1.8" stroke-dasharray="6 4"/>`,
    )
    const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x)
    const headLen = 9
    const h1 = `${p2.x - headLen * Math.cos(angle - 0.45)},${p2.y - headLen * Math.sin(angle - 0.45)}`
    const h2 = `${p2.x - headLen * Math.cos(angle + 0.45)},${p2.y - headLen * Math.sin(angle + 0.45)}`
    out.push(`<polygon points="${p2.x},${p2.y} ${h1} ${h2}" fill="${color}"/>`)
    if (rel.label && rel.label.trim()) {
      const mid = {
        x: 0.25 * p0.x + 0.5 * p1.x + 0.25 * p2.x,
        y: 0.25 * p0.y + 0.5 * p1.y + 0.25 * p2.y - 12,
      }
      const text = rel.label.trim()
      const tw = text.length * 11 + 14
      out.push(`<rect x="${mid.x - tw / 2}" y="${mid.y - 10}" width="${tw}" height="20" rx="10" fill="${palette.dark ? '#2a3040' : '#ffffff'}" stroke="${color}" stroke-opacity="0.55"/>`)
      out.push(
        `<text x="${mid.x}" y="${mid.y + 1}" text-anchor="middle" ${textAttrs(11, true, false, color)} dominant-baseline="middle">${esc(text)}</text>`,
      )
    }
  }

  // 5. 节点
  for (const box of layout.boxes) {
    const fill = boxFill(box, palette)
    const textColor = boxTextColor(box, palette)
    const shape = nodeShape(box)
    const radius = shapeRadius(box, shape)
    const color = branchColor(palette, box)
    const strike = !!box.topic.task?.done

    if (shape === 'underline') {
      out.push(
        `<line x1="${box.x}" y1="${box.y + box.h - 1.5}" x2="${box.x + box.w}" y2="${box.y + box.h - 1.5}" stroke="${color}" stroke-width="2.6"/>`,
      )
    } else {
      const stroke =
        box.depth >= 2
          ? ` stroke="${box.topic.style?.fill ? color : color}" stroke-opacity="${box.topic.style?.fill ? 0.5 : 0.8}" stroke-width="1.4"`
          : ''
      out.push(`<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="${radius}" fill="${fill}"${stroke}/>`)
    }

    if (box.icon) {
      out.push(
        `<text x="${box.x + box.padX}" y="${box.y + box.padY + box.lineHeight * 0.5 + box.fontSize * 0.35}" font-family="${EMOJI_FAMILY}" font-size="${box.fontSize + 1}" fill="${textColor}">${esc(box.icon)}</text>`,
      )
    }

    const textX = box.x + box.padX + box.iconWidth
    for (let i = 0; i < box.lines.length; i++) {
      const ty = box.y + box.padY + box.lineHeight * (i + 0.5) + box.fontSize * 0.35
      out.push(`<text x="${textX}" y="${ty}" ${textAttrs(box.fontSize, box.bold, box.italic, textColor, box.fontFamily)}>${esc(box.lines[i])}</text>`)
      if (strike && box.lines[i]) {
        const w = box.lines[i].length * box.fontSize * 0.92
        out.push(
          `<line x1="${textX}" y1="${ty - box.fontSize * 0.3}" x2="${textX + w}" y2="${ty - box.fontSize * 0.3}" stroke="${textColor}" stroke-opacity="0.55" stroke-width="1"/>`,
        )
      }
    }

    // 标签行：有填充底色的节点使用高对比前景色
    if (box.labels.length > 0) {
      const rowTop = box.y + box.padY + box.lines.length * box.lineHeight + (box.labelHeight - 14) / 2
      const hasSurfaceFill = shape !== 'underline' && (box.depth <= 1 || !!box.topic.style?.fill)
      const labelTextColor = hasSurfaceFill ? textColor : palette.dark ? '#e7ebf5' : color
      const labelIsLight = contrastText(labelTextColor) === '#1f2937'
      const labelBg = hasSurfaceFill
        ? labelIsLight
          ? 'rgba(0,0,0,0.24)'
          : 'rgba(255,255,255,0.5)'
        : hexToRgba(color, palette.dark ? 0.24 : 0.12)
      let lx = box.x + box.padX
      for (const label of box.labels) {
        const cw = textWidth(label, box.labelFontSize) + 10
        out.push(`<rect x="${lx}" y="${rowTop}" width="${cw}" height="14" rx="7" fill="${labelBg}"/>`)
        out.push(
          `<text x="${lx + 5}" y="${rowTop + 10.5}" ${textAttrs(box.labelFontSize, false, false, labelTextColor, box.fontFamily)}>${esc(label)}</text>`,
        )
        lx += cw + 4
      }
    }

    // 任务行
    const task = box.topic.task
    if (task && box.taskRowHeight > 0) {
      const top = box.y + box.padY + box.lines.length * box.lineHeight + box.labelHeight
      const cbox = { x: box.x + box.padX, y: top + (box.taskRowHeight - 14) / 2, w: 14, h: 14 }
      const cy = cbox.y + 7
      // 与画布渲染保持一致：有填充底色的节点使用高对比前景色
      const hasSurfaceFill = shape !== 'underline' && (box.depth <= 1 || !!box.topic.style?.fill)
      const accent = hasSurfaceFill ? textColor : color
      const trackColor = hasSurfaceFill
        ? hexToRgba(accent, 0.32)
        : hexToRgba(color, palette.dark ? 0.24 : 0.18)
      const idleBoxBg = hasSurfaceFill
        ? hexToRgba(accent, 0.24)
        : palette.dark
          ? 'rgba(255,255,255,0.06)'
          : '#ffffff'
      const muted = hasSurfaceFill ? hexToRgba(accent, 0.88) : palette.dark ? '#a8b3cf' : '#6b7488'
      out.push(
        `<rect x="${cbox.x}" y="${cbox.y}" width="14" height="14" rx="4" fill="${task.done ? accent : idleBoxBg}" stroke="${accent}" stroke-opacity="${task.done ? 1 : 0.85}" stroke-width="1.4"/>`,
      )
      if (task.done) {
        out.push(
          `<path d="M${cbox.x + 3.2} ${cy} L${cbox.x + 6} ${cbox.y + 9.8} L${cbox.x + 10.8} ${cbox.y + 4.4}" fill="none" stroke="${hasSurfaceFill ? fill : contrastText(color)}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
        )
      }
      const dueText = task.due ? shortDue(task.due) : ''
      const assigneeText = task.assignee ? `@${task.assignee}` : ''
      let chipsLeft = box.x + box.w - box.padX
      if (dueText) {
        chipsLeft -= textWidth(dueText, 10)
        out.push(`<text x="${chipsLeft}" y="${cy + 3.4}" ${textAttrs(10, false, false, muted)}>${esc(dueText)}</text>`)
        chipsLeft -= 7
      }
      if (assigneeText) {
        chipsLeft -= textWidth(assigneeText, 10)
        const assigneeColor = hasSurfaceFill ? accent : hexToRgba(color, palette.dark ? 0.95 : 0.9)
        out.push(`<text x="${chipsLeft}" y="${cy + 3.4}" ${textAttrs(10, false, false, assigneeColor)}>${esc(assigneeText)}</text>`)
        chipsLeft -= 7
      }
      const barX = cbox.x + 21
      const progress = typeof task.progress === 'number' ? task.progress : task.done ? 100 : 0
      if (progress > 0) {
        const pctText = `${progress}%`
        const pctW = textWidth(pctText, 10)
        const pctX = chipsLeft - pctW
        const barRoom = pctX - 5 - barX
        if (barRoom >= 20) {
          const barW = Math.min(64, barRoom)
          out.push(`<rect x="${barX}" y="${cy - 3}" width="${barW}" height="6" rx="3" fill="${trackColor}"/>`)
          out.push(
            `<rect x="${barX}" y="${cy - 3}" width="${Math.max(2, (barW * progress) / 100)}" height="6" rx="3" fill="${accent}"/>`,
          )
        }
        if (pctX > barX) {
          out.push(`<text x="${pctX}" y="${cy + 3.4}" ${textAttrs(10, true, false, accent)}>${esc(pctText)}</text>`)
        }
      }
    }

    // 节点图片
    const imgRect = imageBoxRect(box)
    if (imgRect && box.topic.image?.src) {
      const clipId = `img-clip-${box.topic.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
      out.push(
        `<defs><clipPath id="${clipId}"><rect x="${imgRect.x}" y="${imgRect.y}" width="${imgRect.w}" height="${imgRect.h}" rx="6"/></clipPath></defs>`,
      )
      out.push(
        `<image href="${esc(box.topic.image.src)}" x="${imgRect.x}" y="${imgRect.y}" width="${imgRect.w}" height="${imgRect.h}" preserveAspectRatio="xMidYMid meet" clip-path="url(#${clipId})"/>`,
      )
    }
  }

  out.push('</g>')
  out.push('</svg>')
  return out.join('\n')
}

function rectEdgePoint(box: NodeBox, toward: { x: number; y: number }): { x: number; y: number } {
  const cx = box.x + box.w / 2
  const cy = box.y + box.h / 2
  const dx = toward.x - cx
  const dy = toward.y - cy
  if (dx === 0 && dy === 0) return { x: cx, y: cy }
  const tx = dx !== 0 ? box.w / 2 / Math.abs(dx) : Infinity
  const ty = dy !== 0 ? box.h / 2 / Math.abs(dy) : Infinity
  const t = Math.min(tx, ty)
  return { x: cx + dx * t, y: cy + dy * t }
}
