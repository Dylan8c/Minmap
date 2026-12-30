import type { GraphLayout, NodeBox } from './layout'
import type { DropPosition, EdgeStyle, LayoutMode, NodeShape, Relationship, Sheet, ThemePalette, Topic } from '../types'
import { getImage } from './images'
import { groupRootIds } from './tree'
import { t } from './lang'

export interface Viewport {
  x: number
  y: number
  w: number
  h: number
}

export interface DrawOptions {
  selectedId: string | null
  /** 多选时被选中的所有节点 id（包含 selectedId）；未提供时按单选处理 */
  selectedIds?: string[]
  dragId?: string | null
  dropTargetId?: string | null
  dropPos?: DropPosition
  /** 搜索命中的节点 id 集合，用于高亮描边 */
  matchIds?: Set<string>
  /** 导出时不画交互态 */
  exportMode?: boolean
  /** 可视区域（世界坐标），用于只绘制视口内的节点/连线 */
  viewport?: Viewport
  /** 当前画布（用于绘制连线样式、关系线、外框、概要） */
  sheet?: Sheet
  /** 鼠标悬停在宽度手柄上的节点 id（仅此时显示细线提示） */
  resizeHintId?: string | null
  /** 拖动对齐参考线（世界坐标） */
  guides?: { x?: number; y?: number } | null
}

export const TOGGLE_RADIUS = 7.5
export const LINK_BADGE_RADIUS = 10

/** 节点内图片展示区域矩形（世界坐标），供画布绘制、点击命中测试与 SVG 导出共用 */
export function imageBoxRect(box: NodeBox): { x: number; y: number; w: number; h: number } | null {
  if (box.imageHeight <= 0 || !box.topic.image?.src) return null
  const top = box.y + box.padY + box.lines.length * box.lineHeight + box.labelHeight + box.taskRowHeight + 6
  const availW = Math.max(1, box.w - box.padX * 2)
  const availH = Math.max(1, box.imageHeight - 6)
  const w = Math.max(1, Math.min(availW, box.imageWidth > 0 ? box.imageWidth : availW))
  const h = Math.max(1, Math.min(availH, box.imageHeight - 6))
  return { x: box.x + box.padX + (availW - w) / 2, y: top, w, h }
}

export function branchColor(palette: ThemePalette, box: NodeBox): string {
  if (box.depth === 0) return palette.rootFill
  if (box.branchColor) return box.branchColor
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
  if (mode === 'timeline') {
    if (box.depth === 0) return { x: box.x + box.w + 13, y: box.y + box.h / 2 }
    return { x: box.x + box.w / 2, y: box.y + box.h + 13 }
  }
  if (mode === 'fishbone') {
    if (box.depth === 0) return { x: box.x + box.w + 13, y: box.y + box.h / 2 }
    return box.dir < 0
      ? { x: box.x + box.w / 2, y: box.y - 13 }
      : { x: box.x + box.w / 2, y: box.y + box.h + 13 }
  }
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
  // 下划线形状不填充底色，文字使用画布上的常规文字色
  if (box.topic.style?.shape === 'underline') return palette.nodeText
  if (box.depth === 0) return palette.rootText
  if (box.depth === 1) return contrastText(boxFill(box, palette))
  if (box.topic.style?.fill) return contrastText(box.topic.style.fill)
  return palette.nodeText
}

export function boxFont(box: NodeBox): string {
  return `${box.italic ? 'italic ' : ''}${box.bold ? '600 ' : ''}${box.fontSize}px ${box.fontFamily}`
}

function boxShape(box: NodeBox): NodeShape {
  const s = box.topic.style?.shape
  return s === 'rect' || s === 'pill' || s === 'underline' || s === 'rounded' ? s : 'rounded'
}

function shapeRadius(box: NodeBox, shape: NodeShape): number {
  if (shape === 'rect') return 0
  if (shape === 'pill') return Math.min(box.h / 2, 22)
  if (shape === 'underline') return 6
  return box.depth === 0 ? 12 : 9
}

/** 超链接徽标圆心（世界坐标） */
export function linkBadgeCenter(box: NodeBox): { x: number; y: number } {
  return { x: box.x + box.w - 11, y: box.y + 11 }
}

/** 备注徽标圆心（世界坐标；有链接时排在链接左侧） */
export function noteBadgeCenter(box: NodeBox): { x: number; y: number } {
  return { x: box.x + box.w - (box.topic.href ? 27 : 11), y: box.y + 11 }
}

/** 节点宽度拖动手柄的命中区域（世界坐标） */
export function resizeHandleRect(box: NodeBox): { x: number; y: number; w: number; h: number } {
  const h = Math.max(18, Math.min(30, box.h * 0.6))
  return { x: box.x + box.w - 7, y: box.y + (box.h - h) / 2, w: 13, h }
}

/** 任务行内复选框的矩形区域（世界坐标），非任务节点返回 null */
export function taskCheckboxRect(box: NodeBox): { x: number; y: number; w: number; h: number } | null {
  if (!box.taskRowHeight) return null
  const top = box.y + box.padY + box.lines.length * box.lineHeight + box.labelHeight
  const size = 14
  return { x: box.x + box.padX, y: top + (box.taskRowHeight - size) / 2, w: size, h: size }
}

let taskMeasureCtx: CanvasRenderingContext2D | null = null
function getTaskMeasureCtx(): CanvasRenderingContext2D | null {
  if (!taskMeasureCtx && typeof document !== 'undefined') {
    taskMeasureCtx = document.createElement('canvas').getContext('2d')
  }
  return taskMeasureCtx
}

/** 任务进度百分比文字的区域（世界坐标），仅当该数值实际绘制时返回 */
export function taskProgressTextRect(box: NodeBox): { x: number; y: number; w: number; h: number } | null {
  const task = box.topic.task
  const rect = taskCheckboxRect(box)
  if (!task || !rect) return null
  const progress = typeof task.progress === 'number' ? task.progress : task.done ? 100 : 0
  if (progress <= 0) return null
  const mctx = getTaskMeasureCtx()
  if (!mctx) return null
  const dueText = task.due ? shortDue(task.due) : ''
  const assigneeText = task.assignee ? `@${task.assignee}` : ''
  mctx.font = '500 10px "Segoe UI", "Microsoft YaHei", sans-serif'
  const dueW = dueText ? mctx.measureText(dueText).width : 0
  const assigneeW = assigneeText ? mctx.measureText(assigneeText).width : 0
  const chipGap = 7
  let chipsLeft = box.x + box.w - box.padX
  if (dueText) chipsLeft -= dueW + chipGap
  if (assigneeText) chipsLeft -= assigneeW + chipGap
  mctx.font = '600 10px "Segoe UI", "Microsoft YaHei", sans-serif'
  const pctW = mctx.measureText(`${progress}%`).width
  const pctX = chipsLeft - pctW
  const barX = rect.x + rect.w + 7
  if (pctX <= barX) return null
  const cy = rect.y + rect.h / 2
  return { x: pctX, y: cy - 9, w: pctW, h: 18 }
}

/** 截止日期只显示到日：2026-01-08 → 01-08 */
function shortDue(due: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due.trim())
  return m ? `${m[2]}-${m[3]}` : due.trim()
}

/** 绘制任务行：勾选框 + 进度条 + 负责人 / 截止日期 */
function drawTaskRow(ctx: CanvasRenderingContext2D, box: NodeBox, color: string, palette: ThemePalette) {
  const task = box.topic.task
  const rect = taskCheckboxRect(box)
  if (!task || !rect) return
  const done = !!task.done
  const cy = rect.y + rect.h / 2
  // 有填充底色的节点（根节点 / 一级支路 / 自定义填充）使用与标题一致的高对比前景色，
  // 避免进度条、百分比和复选框颜色与节点底色相同而看不清
  const fill = boxFill(box, palette)
  const hasSurfaceFill = box.topic.style?.shape !== 'underline' && (box.depth <= 1 || !!box.topic.style?.fill)
  const accent = hasSurfaceFill ? boxTextColor(box, palette) : color
  const trackColor = hasSurfaceFill
    ? hexToRgba(accent, 0.32)
    : hexToRgba(color, palette.dark ? 0.24 : 0.18)
  const idleBoxBg = hasSurfaceFill
    ? hexToRgba(accent, 0.24)
    : palette.dark
      ? 'rgba(255,255,255,0.06)'
      : 'rgba(255,255,255,0.9)'
  const muted = hasSurfaceFill ? hexToRgba(accent, 0.88) : palette.dark ? '#a8b3cf' : '#6b7488'
  ctx.save()
  // 勾选框
  ctx.beginPath()
  ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 4)
  ctx.fillStyle = done ? accent : idleBoxBg
  ctx.fill()
  ctx.strokeStyle = done ? accent : hasSurfaceFill ? hexToRgba(accent, 0.85) : hexToRgba(color, 0.75)
  ctx.lineWidth = 1.4
  ctx.stroke()
  if (done) {
    ctx.beginPath()
    ctx.moveTo(rect.x + 3.2, cy)
    ctx.lineTo(rect.x + 6, rect.y + 9.8)
    ctx.lineTo(rect.x + 10.8, rect.y + 4.4)
    ctx.strokeStyle = hasSurfaceFill ? fill : contrastText(color)
    ctx.lineWidth = 1.8
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke()
    ctx.lineCap = 'butt'
    ctx.lineJoin = 'miter'
  }

  // 任务行裁剪在节点范围内，避免任何情况下越界
  ctx.beginPath()
  ctx.rect(box.x + 1, box.y + 1, box.w - 2, box.h - 2)
  ctx.clip()
  ctx.font = '500 10px "Segoe UI", "Microsoft YaHei", sans-serif'
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'

  const dueText = task.due ? shortDue(task.due) : ''
  const assigneeText = task.assignee ? `@${task.assignee}` : ''
  const dueW = dueText ? ctx.measureText(dueText).width : 0
  const assigneeW = assigneeText ? ctx.measureText(assigneeText).width : 0
  const chipGap = 7

  // 右侧信息从右边界往左排，记录排完后的左边界
  let chipsLeft = box.x + box.w - box.padX
  if (dueText) {
    chipsLeft -= dueW
    ctx.fillStyle = muted
    ctx.fillText(dueText, chipsLeft, cy)
    chipsLeft -= chipGap
  }
  if (assigneeText) {
    chipsLeft -= assigneeW
    ctx.fillStyle = hasSurfaceFill ? accent : hexToRgba(color, palette.dark ? 0.95 : 0.9)
    ctx.fillText(assigneeText, chipsLeft, cy)
    chipsLeft -= chipGap
  }

  // 进度：百分比紧贴右侧信息左侧，进度条再占用剩余空间（放不下就不画，绝不重叠）
  // 已完成的任务也显示进度条：旧数据没有 progress 字段时按 100% 显示
  const progress = typeof task.progress === 'number' ? task.progress : done ? 100 : 0
  const barX = rect.x + rect.w + 7
  if (progress > 0) {
    ctx.font = '600 10px "Segoe UI", "Microsoft YaHei", sans-serif'
    const pctText = `${progress}%`
    const pctW = ctx.measureText(pctText).width
    const pctX = chipsLeft - pctW
    const barRoom = pctX - 5 - barX
    if (barRoom >= 20) {
      const barW = Math.min(64, barRoom)
      const barH = 6
      const barY = cy - barH / 2
      ctx.beginPath()
      ctx.roundRect(barX, barY, barW, barH, barH / 2)
      ctx.fillStyle = trackColor
      ctx.fill()
      ctx.beginPath()
      ctx.roundRect(barX, barY, Math.max(2, (barW * progress) / 100), barH, barH / 2)
      ctx.fillStyle = accent
      ctx.fill()
    }
    if (pctX > barX) {
      ctx.fillStyle = accent
      ctx.fillText(pctText, pctX, cy)
    }
  }
  ctx.restore()
}

function rectVisible(x: number, y: number, w: number, h: number, vp: Viewport | undefined, pad = 24): boolean {
  if (!vp) return true
  return x + w >= vp.x - pad && x <= vp.x + vp.w + pad && y + h >= vp.y - pad && y <= vp.y + vp.h + pad
}

function drawBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, glyph: string, color: string, textColor = '#ffffff') {
  ctx.beginPath()
  ctx.arc(cx, cy, 7, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
  ctx.fillStyle = textColor
  ctx.font = '700 10px "Segoe UI", "Microsoft YaHei", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(glyph, cx, cy + 0.5)
  ctx.textAlign = 'left'
}

interface Point {
  x: number
  y: number
}
export interface RelGeometry {
  p0: Point
  p1: Point
  p2: Point
  mid: Point
  angle: number
}

function rectEdgePoint(box: NodeBox, toward: Point): Point {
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

/** 计算两个节点之间关系线的二次贝塞尔几何，供绘制与命中检测共用 */
export function relationshipGeometry(from: NodeBox, to: NodeBox): RelGeometry {
  const c0 = { x: from.x + from.w / 2, y: from.y + from.h / 2 }
  const c2 = { x: to.x + to.w / 2, y: to.y + to.h / 2 }
  const dx = c2.x - c0.x
  const dy = c2.y - c0.y
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  const p0 = rectEdgePoint(from, c2)
  const p2 = rectEdgePoint(to, c0)
  const mx = (p0.x + p2.x) / 2
  const my = (p0.y + p2.y) / 2
  const bend = Math.min(64, Math.max(22, len * 0.16)) * (ux >= 0 ? 1 : -1)
  const p1 = { x: mx - uy * bend * 0.6, y: my + ux * bend * 0.6 }
  const mid = {
    x: 0.25 * p0.x + 0.5 * p1.x + 0.25 * p2.x,
    y: 0.25 * p0.y + 0.5 * p1.y + 0.25 * p2.y,
  }
  const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x)
  return { p0, p1, p2, mid, angle }
}

/** 采样关系线，用于双击命中检测 */
export function relationshipSamples(g: RelGeometry, steps = 24): Point[] {
  const pts: Point[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const mt = 1 - t
    pts.push({
      x: mt * mt * g.p0.x + 2 * mt * t * g.p1.x + t * t * g.p2.x,
      y: mt * mt * g.p0.y + 2 * mt * t * g.p1.y + t * t * g.p2.y,
    })
  }
  return pts
}

function drawLabelPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  color: string,
  palette: ThemePalette,
) {
  ctx.font = '600 11px "Segoe UI", "Microsoft YaHei", sans-serif'
  const tw = ctx.measureText(text).width
  const w = tw + 14
  const h = 20
  ctx.beginPath()
  ctx.roundRect(cx - w / 2, cy - h / 2, w, h, 10)
  ctx.fillStyle = palette.dark ? '#2a3040' : '#ffffff'
  ctx.fill()
  ctx.strokeStyle = hexToRgba(color, 0.55)
  ctx.lineWidth = 1.2
  ctx.stroke()
  ctx.fillStyle = color
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, cx, cy + 0.5)
  ctx.textAlign = 'left'
}

export interface EdgeGeometry {
  /** SVG 路径数据，画布与导出共用 */
  d: string
  /** true 表示填充渐细的树枝形，false 表示按 width 描边 */
  fill: boolean
  width: number
}

function fmt(n: number): string {
  return (Math.round(n * 100) / 100).toString()
}

/** 计算节点间连线的几何路径与粗细，所有结构统一走这里，保证画布与 SVG 导出一致 */
export function edgeGeometry(
  from: NodeBox,
  to: NodeBox,
  mode: LayoutMode,
  edgeStyle: EdgeStyle,
  baseWidth = 1.6,
): EdgeGeometry {
  const base = Math.max(0.5, baseWidth)
  if (mode === 'timeline') {
    const vertical = from.depth > 0
    const x1 = vertical ? from.x + from.w / 2 : from.x + from.w
    const y1 = vertical ? from.y + from.h : from.y + from.h / 2
    const x2 = vertical ? to.x + to.w / 2 : to.x
    const y2 = vertical ? to.y : to.y + to.h / 2
    let d: string
    if (edgeStyle === 'straight') {
      d = `M${fmt(x1)} ${fmt(y1)} L${fmt(x2)} ${fmt(y2)}`
    } else if (edgeStyle === 'elbow') {
      if (vertical) {
        const midY = y1 + (y2 - y1) / 2
        d = `M${fmt(x1)} ${fmt(y1)} L${fmt(x1)} ${fmt(midY)} L${fmt(x2)} ${fmt(midY)} L${fmt(x2)} ${fmt(y2)}`
      } else {
        const midX = (x1 + x2) / 2
        d = `M${fmt(x1)} ${fmt(y1)} L${fmt(midX)} ${fmt(y1)} L${fmt(midX)} ${fmt(y2)} L${fmt(x2)} ${fmt(y2)}`
      }
    } else if (vertical) {
      const cy = y1 + (y2 - y1) * 0.5
      d = `M${fmt(x1)} ${fmt(y1)} C${fmt(x1)} ${fmt(cy)} ${fmt(x2)} ${fmt(cy)} ${fmt(x2)} ${fmt(y2)}`
    } else {
      const mx = (x1 + x2) / 2
      d = `M${fmt(x1)} ${fmt(y1)} C${fmt(mx)} ${fmt(y1)} ${fmt(mx)} ${fmt(y2)} ${fmt(x2)} ${fmt(y2)}`
    }
    return { d, fill: false, width: from.depth === 0 ? base * 1.25 : base }
  }
  if (mode === 'fishbone') {
    if (from.depth === 0) {
      const sy = from.y + from.h / 2
      const anchorX = to.x + to.w / 2 + Math.min(34, to.w * 0.35)
      const above = to.y + to.h / 2 < sy
      const endX = to.x + to.w / 2
      const endY = above ? to.y + to.h : to.y
      const d = `M${fmt(from.x)} ${fmt(sy)} L${fmt(anchorX)} ${fmt(sy)} L${fmt(endX)} ${fmt(endY)}`
      return { d, fill: false, width: base * 1.25 }
    }
    const upward = to.y + to.h / 2 < from.y + from.h / 2
    const x1 = from.x + from.w / 2
    const y1 = upward ? from.y : from.y + from.h
    const x2 = to.x + to.w / 2
    const y2 = upward ? to.y + to.h : to.y
    let d: string
    if (edgeStyle === 'straight') {
      d = `M${fmt(x1)} ${fmt(y1)} L${fmt(x2)} ${fmt(y2)}`
    } else if (edgeStyle === 'elbow') {
      const midY = y1 + (y2 - y1) / 2
      d = `M${fmt(x1)} ${fmt(y1)} L${fmt(x1)} ${fmt(midY)} L${fmt(x2)} ${fmt(midY)} L${fmt(x2)} ${fmt(y2)}`
    } else {
      const cy = y1 + (y2 - y1) * 0.5
      d = `M${fmt(x1)} ${fmt(y1)} C${fmt(x1)} ${fmt(cy)} ${fmt(x2)} ${fmt(cy)} ${fmt(x2)} ${fmt(y2)}`
    }
    return { d, fill: false, width: base }
  }
  if (mode === 'org') {
    const x1 = from.x + from.w / 2
    const y1 = from.y + from.h
    const x2 = to.x + to.w / 2
    const y2 = to.y
    let d: string
    if (edgeStyle === 'straight') {
      d = `M${fmt(x1)} ${fmt(y1)} L${fmt(x2)} ${fmt(y2)}`
    } else if (edgeStyle === 'elbow') {
      const midY = y1 + (y2 - y1) / 2
      d = `M${fmt(x1)} ${fmt(y1)} L${fmt(x1)} ${fmt(midY)} L${fmt(x2)} ${fmt(midY)} L${fmt(x2)} ${fmt(y2)}`
    } else {
      const cy = y1 + (y2 - y1) * 0.5
      d = `M${fmt(x1)} ${fmt(y1)} C${fmt(x1)} ${fmt(cy)} ${fmt(x2)} ${fmt(cy)} ${fmt(x2)} ${fmt(y2)}`
    }
    return { d, fill: false, width: from.depth === 0 ? base * 1.25 : base }
  }
  const left = to.dir < 0
  const x1 = left ? from.x : from.x + from.w
  const y1 = from.y + from.h / 2
  const x2 = left ? to.x + to.w : to.x
  const y2 = to.y + to.h / 2
  if (mode === 'mindmap' && edgeStyle === 'curve') {
    // 思维导图：沿贝塞尔中心线生成从粗到细的树枝状带宽路径
    const mx = (x1 + x2) / 2
    const wStart = from.depth === 0 ? base * 2 : from.depth === 1 ? base * 1.35 : base * 0.95
    const wEnd = from.depth === 0 ? base * 0.85 : from.depth === 1 ? base * 0.6 : base * 0.45
    const steps = 20
    const leftPts: [number, number][] = []
    const rightPts: [number, number][] = []
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const mt = 1 - t
      const px = mt * mt * mt * x1 + 3 * mt * mt * t * mx + 3 * mt * t * t * mx + t * t * t * x2
      const py = mt * mt * mt * y1 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y2
      const dx = 3 * mt * mt * (mx - x1) + 3 * t * t * (x2 - mx)
      const dy = 6 * mt * t * (y2 - y1)
      const len = Math.hypot(dx, dy) || 1
      const nx = -dy / len
      const ny = dx / len
      const hw = (wStart + (wEnd - wStart) * t) / 2
      leftPts.push([px + nx * hw, py + ny * hw])
      rightPts.push([px - nx * hw, py - ny * hw])
    }
    const pts = [...leftPts, ...rightPts.reverse()]
    const d = `${pts.map((p, i) => `${i ? 'L' : 'M'}${fmt(p[0])} ${fmt(p[1])}`).join(' ')} Z`
    return { d, fill: true, width: base }
  }
  let d: string
  if (edgeStyle === 'straight') {
    d = `M${fmt(x1)} ${fmt(y1)} L${fmt(x2)} ${fmt(y2)}`
  } else if (edgeStyle === 'elbow') {
    const midX = (x1 + x2) / 2
    d = `M${fmt(x1)} ${fmt(y1)} L${fmt(midX)} ${fmt(y1)} L${fmt(midX)} ${fmt(y2)} L${fmt(x2)} ${fmt(y2)}`
  } else {
    const mx = (x1 + x2) / 2
    d = `M${fmt(x1)} ${fmt(y1)} C${fmt(mx)} ${fmt(y1)} ${fmt(mx)} ${fmt(y2)} ${fmt(x2)} ${fmt(y2)}`
  }
  const width = from.depth === 0 ? base * 1.25 : base
  return { d, fill: false, width }
}

function drawEdge(
  ctx: CanvasRenderingContext2D,
  from: NodeBox,
  to: NodeBox,
  mode: LayoutMode,
  edgeStyle: EdgeStyle,
  color: string,
  baseWidth: number,
) {
  const g = edgeGeometry(from, to, mode, edgeStyle, baseWidth)
  ctx.save()
  const path = new Path2D(g.d)
  if (g.fill) {
    ctx.fillStyle = hexToRgba(color, 0.78)
    ctx.fill(path)
  } else {
    ctx.strokeStyle = hexToRgba(color, 0.72)
    ctx.lineWidth = g.width
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke(path)
  }
  ctx.restore()
}

function drawBoundaries(ctx: CanvasRenderingContext2D, layout: GraphLayout, palette: ThemePalette, vp: Viewport | undefined, sheet?: Sheet) {
  if (!sheet?.boundaries?.length) return
  const byId = new Map<string, NodeBox>()
  const parentOf = new Map<string, string | null>()
  for (const b of layout.boxes) {
    byId.set(b.topic.id, b)
    parentOf.set(b.topic.id, b.parentId)
  }
  for (const boundary of sheet.boundaries) {
    const roots = groupRootIds(boundary)
    const rootSet = new Set(roots)
    const rootBox = roots.map((id) => byId.get(id)).find(Boolean)
    if (!rootBox) continue
    let minX = rootBox.x
    let minY = rootBox.y
    let maxX = rootBox.x + rootBox.w
    let maxY = rootBox.y + rootBox.h
    // 包含各根节点及其全部可见子孙节点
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
    if (!rectVisible(x, y, w, h, vp, 40)) continue
    const color = branchColor(palette, rootBox)
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, 14)
    ctx.fillStyle = hexToRgba(color, palette.dark ? 0.10 : 0.07)
    ctx.fill()
    ctx.setLineDash([6, 4])
    ctx.strokeStyle = hexToRgba(color, 0.6)
    ctx.lineWidth = 1.6
    ctx.stroke()
    ctx.setLineDash([])
    if (boundary.title) {
      ctx.font = '600 11px "Segoe UI", "Microsoft YaHei", sans-serif'
      const pillW = ctx.measureText(boundary.title).width + 14
      ctx.beginPath()
      ctx.roundRect(x + 10, y - 10, pillW, 20, 10)
      ctx.fillStyle = color
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.textBaseline = 'middle'
      ctx.fillText(boundary.title, x + 17, y + 0.5)
    }
    ctx.restore()
  }
}

/** 计算一个或多个节点及其全部可见子孙的联合包围盒（世界坐标），概要 / 外框共用 */
export function subtreeBounds(
  topicId: string | string[],
  layout: GraphLayout,
): { x: number; y: number; w: number; h: number } | null {
  const parentOf = new Map<string, string | null>()
  for (const b of layout.boxes) parentOf.set(b.topic.id, b.parentId)
  const roots = Array.isArray(topicId) ? new Set(topicId) : null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let found = false
  for (const b of layout.boxes) {
    let cur: string | null = b.topic.id
    let guard = 0
    while (cur && guard++ < 5000) {
      if (roots ? roots.has(cur) : cur === topicId) {
        found = true
        minX = Math.min(minX, b.x)
        minY = Math.min(minY, b.y)
        maxX = Math.max(maxX, b.x + b.w)
        maxY = Math.max(maxY, b.y + b.h)
        break
      }
      cur = parentOf.get(cur) || null
    }
  }
  return found ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : null
}

function drawSummaries(ctx: CanvasRenderingContext2D, layout: GraphLayout, palette: ThemePalette, vp: Viewport | undefined, sheet?: Sheet) {
  if (!sheet?.summaries?.length) return
  const byId = new Map<string, NodeBox>()
  for (const b of layout.boxes) byId.set(b.topic.id, b)
  for (const s of sheet.summaries) {
    const roots = groupRootIds(s)
    const box = roots.map((id) => byId.get(id)).find(Boolean)
    if (!box) continue
    // 概要范围：各根节点 + 全部可见子孙，与外框一致
    const r = subtreeBounds(roots, layout) || { x: box.x, y: box.y, w: box.w, h: box.h }
    const color = branchColor(palette, box)
    const title = s.title || t('概要', 'Summary')
    ctx.save()
    ctx.strokeStyle = hexToRgba(color, 0.85)
    ctx.fillStyle = hexToRgba(color, 0.85)
    ctx.lineWidth = 1.8
    ctx.beginPath()
    let labelX = 0
    let labelY = 0
    const horizontal = layout.mode !== 'org'
    if (horizontal) {
      const leftSide = layout.mode === 'logical-left' || box.dir < 0
      const bx = leftSide ? r.x - 18 : r.x + r.w + 18
      const tickX = leftSide ? bx - 8 : bx + 8
      const y1 = r.y
      const y2 = r.y + r.h
      const midY = (y1 + y2) / 2
      const outerX = leftSide ? r.x - 8 : r.x + r.w + 8
      ctx.moveTo(outerX, y1)
      ctx.lineTo(bx, y1)
      ctx.lineTo(bx, y2)
      ctx.lineTo(outerX, y2)
      ctx.moveTo(bx, midY)
      ctx.lineTo(tickX, midY)
      labelX = leftSide ? bx - 46 : bx + 46
      labelY = midY
      if (!rectVisible(r.x - 110, r.y - 20, r.w + 220, r.h + 40, vp, 20)) {
        ctx.restore()
        continue
      }
    } else {
      const by = r.y + r.h + 18
      const x1 = r.x
      const x2 = r.x + r.w
      const midX = (x1 + x2) / 2
      ctx.moveTo(x1, r.y + r.h + 8)
      ctx.lineTo(x1, by)
      ctx.lineTo(x2, by)
      ctx.lineTo(x2, r.y + r.h + 8)
      ctx.moveTo(midX, by)
      ctx.lineTo(midX, by + 8)
      labelX = midX
      labelY = by + 22
      if (!rectVisible(r.x - 20, r.y, r.w + 40, r.h + 80, vp, 20)) {
        ctx.restore()
        continue
      }
    }
    ctx.stroke()
    ctx.restore()
    drawLabelPill(ctx, title, labelX, labelY, color, palette)
  }
}

function drawRelationships(ctx: CanvasRenderingContext2D, layout: GraphLayout, palette: ThemePalette, vp: Viewport | undefined, sheet?: Sheet) {
  const rels: Relationship[] = sheet?.relationships || []
  if (!rels.length) return
  const byId = new Map<string, NodeBox>()
  for (const b of layout.boxes) byId.set(b.topic.id, b)
  for (const rel of rels) {
    const from = byId.get(rel.from)
    const to = byId.get(rel.to)
    if (!from || !to) continue
    const g = relationshipGeometry(from, to)
    if (
      !rectVisible(
        Math.min(from.x, to.x, g.mid.x) - 20,
        Math.min(from.y, to.y, g.mid.y) - 20,
        Math.abs(from.x - to.x) + from.w + to.w + 40,
        Math.abs(from.y - to.y) + from.h + to.h + 40,
        vp,
        20,
      )
    ) {
      continue
    }
    const color = palette.selection
    ctx.save()
    ctx.strokeStyle = color
    ctx.lineWidth = 1.8
    ctx.setLineDash([6, 4])
    ctx.beginPath()
    ctx.moveTo(g.p0.x, g.p0.y)
    ctx.quadraticCurveTo(g.p1.x, g.p1.y, g.p2.x, g.p2.y)
    ctx.stroke()
    ctx.setLineDash([])
    // 箭头
    const headLen = 9
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.moveTo(g.p2.x, g.p2.y)
    ctx.lineTo(g.p2.x - headLen * Math.cos(g.angle - 0.45), g.p2.y - headLen * Math.sin(g.angle - 0.45))
    ctx.lineTo(g.p2.x - headLen * Math.cos(g.angle + 0.45), g.p2.y - headLen * Math.sin(g.angle + 0.45))
    ctx.closePath()
    ctx.fill()
    ctx.restore()
    if (rel.label && rel.label.trim()) {
      drawLabelPill(ctx, rel.label.trim(), g.mid.x, g.mid.y - 12, color, palette)
    }
  }
}

/** 在已设置好坐标变换的 ctx 上绘制整张脑图（边、节点、折叠按钮、选中/拖拽态） */
export function drawScene(ctx: CanvasRenderingContext2D, layout: GraphLayout, palette: ThemePalette, opts: DrawOptions) {
  const {
    selectedId,
    selectedIds,
    dragId = null,
    dropTargetId = null,
    dropPos = 'child',
    matchIds,
    exportMode = false,
    viewport,
    sheet,
    resizeHintId,
  } = opts
  const edgeStyle: EdgeStyle = sheet?.edgeStyle || 'curve'
  const edgeWidth = sheet?.edgeWidth ?? 1.6
  const selectedSet =
    !exportMode && selectedIds && selectedIds.length > 0
      ? new Set(selectedIds)
      : !exportMode && selectedId
        ? new Set([selectedId])
        : null

  // 0. 外框（分组）在底层
  drawBoundaries(ctx, layout, palette, viewport, sheet)

  // 1. 连线（只绘制视口附近的）
  for (const e of layout.edges) {
    const minX = Math.min(e.from.x, e.to.x)
    const minY = Math.min(e.from.y, e.to.y)
    const maxX = Math.max(e.from.x + e.from.w, e.to.x + e.to.w)
    const maxY = Math.max(e.from.y + e.from.h, e.to.y + e.to.h)
    if (!rectVisible(minX, minY, maxX - minX, maxY - minY, viewport, 40)) continue
    drawEdge(ctx, e.from, e.to, layout.mode, edgeStyle, branchColor(palette, e.to), edgeWidth)
  }

  // 2. 概要括号
  drawSummaries(ctx, layout, palette, viewport, sheet)

  // 3. 关系线
  drawRelationships(ctx, layout, palette, viewport, sheet)

  // 4. 节点
  for (const box of layout.boxes) {
    if (!rectVisible(box.x, box.y, box.w, box.h, viewport, 36)) continue
    const fill = boxFill(box, palette)
    const textColor = boxTextColor(box, palette)
    const shape = boxShape(box)
    const radius = shapeRadius(box, shape)
    const isDragging = !exportMode && dragId === box.topic.id
    const isDropTarget = !exportMode && dropTargetId === box.topic.id
    const color = branchColor(palette, box)

    ctx.save()
    // 拖动自由摆放时节点跟随鼠标移动，保持较高不透明度便于观察落点
    if (isDragging) ctx.globalAlpha = 0.9

    if (shape !== 'underline') {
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
        ctx.strokeStyle = box.topic.style?.fill ? hexToRgba(color, 0.5) : hexToRgba(color, 0.8)
        ctx.lineWidth = 1.4
        ctx.stroke()
      }
    } else {
      // 下划线形状：只保留一条底部粗线
      ctx.beginPath()
      ctx.moveTo(box.x, box.y + box.h - 1.5)
      ctx.lineTo(box.x + box.w, box.y + box.h - 1.5)
      ctx.strokeStyle = color
      ctx.lineWidth = 2.6
      ctx.stroke()
    }

    // 选中态：支持多选，主选中节点描边稍粗以便区分
    if (selectedSet?.has(box.topic.id)) {
      const isPrimary = selectedId === box.topic.id
      ctx.beginPath()
      ctx.roundRect(box.x - 2, box.y - 2, box.w + 4, box.h + 4, radius + 2)
      ctx.strokeStyle = palette.selection
      ctx.globalAlpha = isPrimary ? 1 : 0.72
      ctx.lineWidth = isPrimary ? 2.4 : 2
      ctx.stroke()
      ctx.globalAlpha = 1
    }

    // 宽度手柄：仅在鼠标悬停到选中节点右边缘时出现，平时不干扰视觉
    if (!exportMode && resizeHintId && resizeHintId === box.topic.id) {
      const hh = Math.max(24, Math.min(46, box.h))
      ctx.beginPath()
      ctx.roundRect(box.x + box.w - 1, box.y + (box.h - hh) / 2, 2.5, hh, 1.25)
      ctx.fillStyle = hexToRgba(palette.selection, 0.85)
      ctx.fill()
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
    ctx.textAlign = 'left'
    const textX = box.x + box.padX + box.iconWidth
    const strike = !!box.topic.task?.done
    for (let i = 0; i < box.lines.length; i++) {
      const ty = box.y + box.padY + box.lineHeight * (i + 0.5)
      ctx.fillText(box.lines[i], textX, ty)
      // 已完成任务：标题加删除线
      if (strike && box.lines[i]) {
        const lw = ctx.measureText(box.lines[i]).width
        ctx.beginPath()
        ctx.moveTo(textX, ty + 0.5)
        ctx.lineTo(textX + lw, ty + 0.5)
        ctx.strokeStyle = hexToRgba(textColor, 0.55)
        ctx.lineWidth = 1
        ctx.stroke()
      }
    }

    // 标签行：有填充底色的节点使用高对比前景色，避免标签文字与节点底色相同
    if (box.labels.length > 0) {
      const rowTop = box.y + box.padY + box.lines.length * box.lineHeight + (box.labelHeight - 14) / 2
      const hasSurfaceFill =
        box.topic.style?.shape !== 'underline' && (box.depth <= 1 || !!box.topic.style?.fill)
      const labelTextColor = hasSurfaceFill
        ? boxTextColor(box, palette)
        : palette.dark
          ? '#e7ebf5'
          : color
      // 浅色文字配深色半透明底、深色文字配浅色半透明底，避免标签和节点底色混在一起
      const labelIsLight = contrastText(labelTextColor) === '#1f2937'
      const labelBg = hasSurfaceFill
        ? labelIsLight
          ? 'rgba(0,0,0,0.24)'
          : 'rgba(255,255,255,0.5)'
        : hexToRgba(color, palette.dark ? 0.24 : 0.12)
      let lx = box.x + box.padX
      ctx.font = `500 ${box.labelFontSize}px ${box.fontFamily}`
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'left'
      for (const label of box.labels) {
        const tw = ctx.measureText(label).width
        const cw = tw + 10
        ctx.beginPath()
        ctx.roundRect(lx, rowTop, cw, 14, 7)
        ctx.fillStyle = labelBg
        ctx.fill()
        ctx.fillStyle = labelTextColor
        ctx.fillText(label, lx + 5, rowTop + 7.5)
        lx += cw + 4
      }
    }

    // 任务行（勾选框 / 进度 / 负责人 / 截止日期）
    if (box.taskRowHeight > 0) drawTaskRow(ctx, box, color, palette)

    // 图片区域（底部缩略图，等比缩放并居中）
    const imgRect = imageBoxRect(box)
    if (imgRect && box.topic.image?.src) {
      const img = getImage(box.topic.image.src)
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(imgRect.x, imgRect.y, imgRect.w, imgRect.h, 6)
      ctx.clip()
      if (img) {
        const ratio = img.naturalWidth / img.naturalHeight || 1
        let dw = imgRect.w
        let dh = dw / ratio
        if (dh > imgRect.h) {
          dh = imgRect.h
          dw = dh * ratio
        }
        const dx = imgRect.x + (imgRect.w - dw) / 2
        const dy = imgRect.y + (imgRect.h - dh) / 2
        ctx.drawImage(img, dx, dy, dw, dh)
        ctx.strokeStyle = palette.dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.08)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.roundRect(dx + 0.5, dy + 0.5, Math.max(0, dw - 1), Math.max(0, dh - 1), 5)
        ctx.stroke()
      } else {
        ctx.fillStyle = palette.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)'
        ctx.fillRect(imgRect.x, imgRect.y, imgRect.w, imgRect.h)
        ctx.fillStyle = palette.dark ? '#93a0bb' : '#8a94a8'
        ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(t('图片加载中…', 'Loading image…'), imgRect.x + imgRect.w / 2, imgRect.y + imgRect.h / 2)
        ctx.textAlign = 'left'
      }
      ctx.restore()
    }

    // 备注 / 超链接徽标
    if (!exportMode) {
      if (box.topic.href) {
        const c = linkBadgeCenter(box)
        drawBadge(ctx, c.x, c.y, '↗', color)
      }
      if (box.topic.note) {
        const c = noteBadgeCenter(box)
        drawBadge(ctx, c.x, c.y, '≡', palette.dark ? '#93a0bb' : '#8a94a8')
      }
    }
    ctx.restore()

    // 折叠/展开按钮
    if (!exportMode && box.hasChildren) {
      const p = togglePosition(box, layout.mode)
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
        const rootSplit = layout.mode === 'mindmap' && box.depth === 0
        const toggleDown =
          layout.mode === 'org' ||
          (layout.mode === 'timeline' && box.depth > 0) ||
          (layout.mode === 'fishbone' && box.dir > 0)
        const toggleUp = layout.mode === 'fishbone' && box.dir < 0
        const side = toggleDown || rootSplit ? 1 : box.dir < 0 ? -1 : 1
        const tx = toggleDown || rootSplit ? p.x + 12 : side > 0 ? p.x + 12 : p.x - 12
        if (toggleDown || rootSplit) {
          ctx.fillText(String(box.hiddenCount), p.x + 12, p.y + 14)
        } else if (toggleUp) {
          ctx.fillText(String(box.hiddenCount), p.x + 12, p.y - 12)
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

  // 5. 拖拽排序指示线（之前 / 之后插入）
  if (!exportMode && dropTargetId && dropPos !== 'child') {
    const box = layout.boxes.find((b) => b.topic.id === dropTargetId)
    if (box) {
      ctx.save()
      ctx.strokeStyle = palette.selection
      ctx.lineWidth = 3
      ctx.lineCap = 'round'
      ctx.beginPath()
      if (layout.mode === 'org' || (layout.mode === 'timeline' && box.depth === 1)) {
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

  // 6. 自由拖动对齐参考线
  if (!exportMode && opts.guides) {
    const { x: gx, y: gy } = opts.guides
    const minX = layout.minX - 40
    const minY = layout.minY - 40
    const maxX = layout.minX + layout.width + 40
    const maxY = layout.minY + layout.height + 40
    ctx.save()
    ctx.strokeStyle = palette.selection
    ctx.globalAlpha = 0.75
    ctx.lineWidth = 1
    ctx.setLineDash([4, 4])
    if (typeof gx === 'number') {
      ctx.beginPath()
      ctx.moveTo(gx, minY)
      ctx.lineTo(gx, maxY)
      ctx.stroke()
    }
    if (typeof gy === 'number') {
      ctx.beginPath()
      ctx.moveTo(minX, gy)
      ctx.lineTo(maxX, gy)
      ctx.stroke()
    }
    ctx.restore()
  }
}

/** 将脑图渲染到离屏 canvas（导出 PNG / JPEG(用于 PDF) 共用） */
export function renderToCanvas(
  layout: GraphLayout,
  palette: ThemePalette,
  sheet?: Sheet,
  padding = 48,
  scale = 2,
): HTMLCanvasElement {
  const w = Math.ceil(layout.width + padding * 2)
  const h = Math.ceil(layout.height + padding * 2)
  const canvas = document.createElement('canvas')
  canvas.width = w * scale
  canvas.height = h * scale
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  ctx.fillStyle = palette.canvasBg
  ctx.fillRect(0, 0, w, h)
  ctx.translate(padding - layout.minX, padding - layout.minY)
  drawScene(ctx, layout, palette, { selectedId: null, exportMode: true, sheet })
  return canvas
}

/** 将脑图渲染为 PNG DataURL（2 倍清晰度，带内边距与背景） */
export function renderToPngDataUrl(layout: GraphLayout, palette: ThemePalette, sheet?: Sheet, padding = 48): string {
  return renderToCanvas(layout, palette, sheet, padding, 2).toDataURL('image/png')
}

/** 将脑图渲染为 JPEG DataURL（用于 PDF 内嵌，质量 0.92） */
export function renderToJpegDataUrl(layout: GraphLayout, palette: ThemePalette, sheet?: Sheet, padding = 48): string {
  return renderToCanvas(layout, palette, sheet, padding, 2).toDataURL('image/jpeg', 0.92)
}
