import type { GraphLayout, NodeBox } from './layout'
import type { DropPosition, LayoutMode, ThemePalette } from '../types'

export interface DrawOptions {
  selectedId: string | null
  dragId?: string | null
  dropTargetId?: string | null
  dropPos?: DropPosition
  /** 搜索命中的节点 id 集合，用于高亮描边 */
  matchIds?: Set<string>
  /** 导出时不画交互态 */
  exportMode?: boolean
}

export const TOGGLE_RADIUS = 7.5

export function branchColor(palette: ThemePalette, box: NodeBox): string {
  if (box.depth === 0) return palette.rootFill
  const idx = Math.max(0, box.branchIndex)
  return palette.branchColors[idx % palette.branchColors.length]
}

function parseHex(color: string): [number, number, number] | null {
  let c = color.trim()
  if (!c.startsWith('#')) return null
  c = c.slice(1)
  if (c.length === 3) c = c.split('').map((x) => x + x).join('')
  if (c.length !== 6) return null
  const n = parseInt(c, 16)
  if (Number.isNaN(n)) return null
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function hexToRgba(color: string, alpha: number): string {
  const rgb = parseHex(color)
  if (!rgb) return color
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`
}

export function contrastText(fill: string, dark = '#1f2937', light = '#ffffff'): string {
  const rgb = parseHex(fill)
  if (!rgb) return light
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255
  return lum > 0.62 ? dark : light
}

export function togglePosition(box: NodeBox, mode: LayoutMode): { x: number; y: number } {
  if (mode === 'org') return { x: box.x + box.w / 2, y: box.y + box.h + 13 }
  if (mode === 'logical-left') return { x: box.x - 13, y: box.y + box.h / 2 }
  if (mode === 'logical-right') return { x: box.x + box.w + 13, y: box.y + box.h / 2 }
  if (box.depth === 0) return { x: box.x + box.w / 2, y: box.y + box.h + 13 }
  return box.dir < 0
    ? { x: box.x - 13, y: box.y + box.h / 2 }
    : { x: box.x + box.w + 13, y: box.y + box.h / 2 }
}

export function boxFill(box: NodeBox, palette: ThemePalette): string {
  if (box.topic.style?.fill) return box.topic.style.fill
  if (box.depth === 0) return palette.rootFill
  if (box.depth === 1) return branchColor(palette, box)
  return palette.nodeBg
}

export function boxTextColor(box: NodeBox, palette: ThemePalette): string {
  if (box.topic.style?.color) return box.topic.style.color
  if (box.depth === 0) return palette.rootText
  if (box.depth === 1) return contrastText(boxFill(box, palette))
  if (box.topic.style?.fill) return contrastText(box.topic.style.fill)
  return palette.nodeText
}

export function boxFont(box: NodeBox): string {
  return `${box.italic ? 'italic ' : ''}${box.bold ? '600 ' : ''}${box.fontSize}px "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif`
}

/** 在已设置好坐标变换的 ctx 上绘制整张脑图（边、节点、折叠按钮、选中/拖拽态） */
export function drawScene(ctx: CanvasRenderingContext2D, layout: GraphLayout, palette: ThemePalette, opts: DrawOptions) {
  const { selectedId, dragId = null, dropTargetId = null, dropPos = 'child', matchIds, exportMode = false } = opts

  // 1. 连线
  for (const e of layout.edges) {
    const color = branchColor(palette, e.to)
    ctx.strokeStyle = hexToRgba(color, palette.dark ? 0.75 : 0.68)
    ctx.lineWidth = e.from.depth === 0 ? 2 : 1.6
    ctx.beginPath()
    if (layout.mode === 'org') {
      const x1 = e.from.x + e.from.w / 2
      const y1 = e.from.y + e.from.h
      const x2 = e.to.x + e.to.w / 2
      const y2 = e.to.y
      const midY = y1 + (y2 - y1) / 2
      ctx.moveTo(x1, y1)
      ctx.lineTo(x1, midY)
      ctx.lineTo(x2, midY)
      ctx.lineTo(x2, y2)
    } else {
      const left = e.to.dir < 0
      const x1 = left ? e.from.x : e.from.x + e.from.w
      const y1 = e.from.y + e.from.h / 2
      const x2 = left ? e.to.x + e.to.w : e.to.x
      const y2 = e.to.y + e.to.h / 2
      const mx = (x1 + x2) / 2
      ctx.moveTo(x1, y1)
      ctx.bezierCurveTo(mx, y1, mx, y2, x2, y2)
    }
    ctx.stroke()
  }

  // 2. 节点
  for (const box of layout.boxes) {
    const fill = boxFill(box, palette)
    const textColor = boxTextColor(box, palette)
    const radius = box.depth === 0 ? 12 : 9
    const isDragging = !exportMode && dragId === box.topic.id
    const isDropTarget = !exportMode && dropTargetId === box.topic.id

    ctx.save()
    if (isDragging) ctx.globalAlpha = 0.4

    // 填充 + 阴影
    ctx.save()
    ctx.shadowColor = palette.shadow
    ctx.shadowBlur = box.depth === 0 ? 16 : 9
    ctx.shadowOffsetY = box.depth === 0 ? 4 : 2
    ctx.beginPath()
    ctx.roundRect(box.x, box.y, box.w, box.h, radius)
    ctx.fillStyle = fill
    ctx.fill()
    ctx.restore()

    // 边框
    if (box.depth >= 2) {
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.w, box.h, radius)
      ctx.strokeStyle = box.topic.style?.fill ? hexToRgba(branchColor(palette, box), 0.5) : hexToRgba(branchColor(palette, box), 0.8)
      ctx.lineWidth = 1.4
      ctx.stroke()
    }

    // 选中态
    if (!exportMode && selectedId === box.topic.id) {
      ctx.beginPath()
      ctx.roundRect(box.x - 2, box.y - 2, box.w + 4, box.h + 4, radius + 2)
      ctx.strokeStyle = palette.selection
      ctx.lineWidth = 2.4
      ctx.stroke()
    }

    // 搜索命中高亮
    if (!exportMode && matchIds?.has(box.topic.id)) {
      ctx.beginPath()
      ctx.roundRect(box.x - 4, box.y - 4, box.w + 8, box.h + 8, radius + 4)
      ctx.strokeStyle = '#f59e0b'
      ctx.lineWidth = 2.6
      ctx.stroke()
    }

    // 拖拽放置目标高亮（作为子节点时框选节点）
    if (isDropTarget && dropPos === 'child') {
      ctx.beginPath()
      ctx.roundRect(box.x - 3, box.y - 3, box.w + 6, box.h + 6, radius + 3)
      ctx.strokeStyle = palette.selection
      ctx.lineWidth = 3
      ctx.setLineDash([])
      ctx.stroke()
    }

    // 图标
    if (box.icon) {
      ctx.font = `${box.fontSize + 1}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif`
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'left'
      ctx.fillText(box.icon, box.x + box.padX, box.y + box.padY + box.lineHeight * 0.5)
    }

    // 文本
    ctx.fillStyle = textColor
    ctx.font = boxFont(box)
    ctx.textBaseline = 'middle'
    const textX = box.x + box.padX + box.iconWidth
    for (let i = 0; i < box.lines.length; i++) {
      const ty = box.y + box.padY + box.lineHeight * (i + 0.5)
      ctx.fillText(box.lines[i], textX, ty)
    }
    ctx.restore()

    // 折叠/展开按钮
    if (!exportMode && box.hasChildren) {
      const p = togglePosition(box, layout.mode)
      const color = branchColor(palette, box)
      ctx.beginPath()
      ctx.arc(p.x, p.y, TOGGLE_RADIUS, 0, Math.PI * 2)
      ctx.fillStyle = palette.toggleBg
      ctx.fill()
      ctx.strokeStyle = color
      ctx.lineWidth = 1.5
      ctx.stroke()
      ctx.strokeStyle = palette.toggleText
      ctx.lineWidth = 1.8
      ctx.beginPath()
      ctx.moveTo(p.x - 3.5, p.y)
      ctx.lineTo(p.x + 3.5, p.y)
      if (box.topic.collapsed) {
        ctx.moveTo(p.x, p.y - 3.5)
        ctx.lineTo(p.x, p.y + 3.5)
      }
      ctx.stroke()
      if (box.topic.collapsed && box.hiddenCount > 0) {
        ctx.fillStyle = hexToRgba(color, 0.95)
        ctx.font = '600 11px "Segoe UI", "Microsoft YaHei", sans-serif'
        ctx.textBaseline = 'middle'
        const side = layout.mode === 'org' || (layout.mode === 'mindmap' && box.depth === 0) ? 1 : box.dir < 0 ? -1 : 1
        const tx = layout.mode === 'org' || (layout.mode === 'mindmap' && box.depth === 0) ? p.x + 12 : side > 0 ? p.x + 12 : p.x - 12
        if (layout.mode === 'org' || (layout.mode === 'mindmap' && box.depth === 0)) {
          ctx.fillText(String(box.hiddenCount), p.x + 12, p.y + 14)
        } else if (side > 0) {
          ctx.fillText(String(box.hiddenCount), tx, p.y + 1)
        } else {
          ctx.textAlign = 'right'
          ctx.fillText(String(box.hiddenCount), tx, p.y + 1)
          ctx.textAlign = 'left'
        }
      }
    }
  }

  // 3. 拖拽排序指示线（之前 / 之后插入）
  if (!exportMode && dropTargetId && dropPos !== 'child') {
    const box = layout.boxes.find((b) => b.topic.id === dropTargetId)
    if (box) {
      ctx.save()
      ctx.strokeStyle = palette.selection
      ctx.lineWidth = 3
      ctx.lineCap = 'round'
      ctx.beginPath()
      if (layout.mode === 'org') {
        const lx = dropPos === 'before' ? box.x - 7 : box.x + box.w + 7
        ctx.moveTo(lx, box.y)
        ctx.lineTo(lx, box.y + box.h)
      } else {
        const ly = dropPos === 'before' ? box.y - 7 : box.y + box.h + 7
        ctx.moveTo(box.x, ly)
        ctx.lineTo(box.x + box.w, ly)
      }
      ctx.stroke()
      ctx.restore()
    }
  }
}

/** 将脑图渲染为 PNG DataURL（2 倍清晰度，带内边距与背景） */
export function renderToPngDataUrl(layout: GraphLayout, palette: ThemePalette, padding = 48): string {
  const scale = 2
  const w = Math.ceil(layout.width + padding * 2)
  const h = Math.ceil(layout.height + padding * 2)
  const canvas = document.createElement('canvas')
  canvas.width = w * scale
  canvas.height = h * scale
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  ctx.fillStyle = palette.canvasBg
  ctx.fillRect(0, 0, w, h)
  ctx.translate(padding, padding)
  drawScene(ctx, layout, palette, { selectedId: null, exportMode: true })
  return canvas.toDataURL('image/png')
}
