import type { LayoutMode, Sheet, Topic } from '../types'
import { resolveFontStack } from './fonts'
import { computeImageBoxSize } from './images'

export interface LayoutOptions {
  hGap: number
  vGap: number
  maxWidth: number
  /** 画布默认字体 id（节点未单独设置字体时使用） */
  fontFamily?: string
  /** 拖动宽度手柄时的临时覆盖（不入文档，避免每帧深拷贝） */
  widthOverride?: Record<string, number>
  /** 拖动节点时的临时自由位移（不入文档，节点及其下级子树一起预览移动，支持多选） */
  dragMove?: { ids: string[]; dx: number; dy: number }
}

export const DEFAULT_LAYOUT: LayoutOptions = { hGap: 54, vGap: 14, maxWidth: 360 }

export interface NodeBox {
  topic: Topic
  depth: number
  branchIndex: number
  /** 相对父节点的方向：-1 向左，1 向右/向下，0 根节点 */
  dir: -1 | 0 | 1
  parentId: string | null
  x: number
  y: number
  w: number
  h: number
  lines: string[]
  fontSize: number
  /** 实际使用的字体栈（节点覆盖优先，否则画布默认） */
  fontFamily: string
  bold: boolean
  italic: boolean
  padX: number
  padY: number
  lineHeight: number
  hasChildren: boolean
  hiddenCount: number
  /** 节点图标（emoji），为空表示无图标 */
  icon?: string
  /** 图标占用宽度（含与文字的间距） */
  iconWidth: number
  /** 支路配色（继承自支路根节点，缺省走主题色板） */
  branchColor?: string
  /** 渲染用的标签文字（已按宽度截断，最多 3 个） */
  labels: string[]
  /** 标签行高度（无标签为 0） */
  labelHeight: number
  labelFontSize: number
  /** 任务行高度（非任务节点为 0） */
  taskRowHeight: number
  /** 图片区域高度（无图片为 0） */
  imageHeight: number
  /** 图片实际展示宽度（按比例适配后，无图片为 0） */
  imageWidth: number
}

export interface GraphLayout {
  boxes: NodeBox[]
  edges: { from: NodeBox; to: NodeBox }[]
  width: number
  height: number
  /** 内容边界左上角（拖动节点可产生负坐标） */
  minX: number
  minY: number
  mode: LayoutMode
}

let measureCtx: CanvasRenderingContext2D | null = null
function getCtx(): CanvasRenderingContext2D {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!
  return measureCtx
}

export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  for (const para of text.split(/\r?\n/)) {
    if (para === '') {
      lines.push('')
      continue
    }
    let line = ''
    for (const ch of para) {
      const test = line + ch
      if (ctx.measureText(test).width > maxWidth && line !== '') {
        lines.push(line)
        line = ch
      } else {
        line = test
      }
    }
    if (line !== '') lines.push(line)
  }
  return lines.length ? lines : ['']
}

// 文本测量缓存：编辑单个节点时其余节点无需重新换行/测量，大图编辑明显更快
interface MeasureEntry {
  lines: string[]
  maxW: number
}
const measureCache = new Map<string, MeasureEntry>()
const MAX_MEASURE_CACHE = 6000

function measureWrapped(ctx: CanvasRenderingContext2D, font: string, text: string, limit: number): MeasureEntry {
  const key = `${font}\u0001${limit}\u0001${text}`
  const hit = measureCache.get(key)
  if (hit) return hit
  ctx.font = font
  const lines = wrapText(ctx, text, limit)
  let maxW = 0
  for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l).width)
  const entry = { lines, maxW }
  if (measureCache.size >= MAX_MEASURE_CACHE) {
    // 简单淘汰最早的一批，避免内存持续增长
    let drop = Math.floor(MAX_MEASURE_CACHE / 4)
    for (const k of measureCache.keys()) {
      measureCache.delete(k)
      if (--drop <= 0) break
    }
  }
  measureCache.set(key, entry)
  return entry
}

const labelTextCache = new Map<string, { text: string; w: number }>()

function measureLabel(ctx: CanvasRenderingContext2D, font: string, raw: string, maxW: number): { text: string; w: number } {
  const key = `${font}\u0001${maxW}\u0001${raw}`
  const hit = labelTextCache.get(key)
  if (hit) return hit
  ctx.font = font
  let text = raw
  if (ctx.measureText(text).width > maxW) {
    while (text.length > 1 && ctx.measureText(text + '…').width > maxW) text = text.slice(0, -1)
    text += '…'
  }
  const res = { text, w: Math.ceil(ctx.measureText(text).width) }
  if (labelTextCache.size > 3000) labelTextCache.clear()
  labelTextCache.set(key, res)
  return res
}

function countDescendants(topic: Topic): number {
  return topic.children.reduce((acc, c) => acc + 1 + countDescendants(c), 0)
}

interface Meta {
  topic: Topic
  depth: number
  branchIndex: number
  dir: -1 | 0 | 1
  parentId: string | null
  lines: string[]
  w: number
  h: number
  fontSize: number
  fontFamily: string
  bold: boolean
  italic: boolean
  padX: number
  padY: number
  lineHeight: number
  hasChildren: boolean
  hiddenCount: number
  icon?: string
  iconWidth: number
  branchColor?: string
  labels: string[]
  labelHeight: number
  labelFontSize: number
  taskRowHeight: number
  imageHeight: number
  imageWidth: number
  children: Meta[]
  x: number
  y: number
  span: number
}

export function computeLayout(rootTopic: Topic, mode: LayoutMode, partial: Partial<LayoutOptions> = {}): GraphLayout {
  const opts: LayoutOptions = { ...DEFAULT_LAYOUT, ...partial }
  const ctx = getCtx()
  const verticalMode = mode === 'org'
  // 组织结构图中折叠按钮画在父节点底部（半径 7.5、圆心下移 13），
  // 子节点必须留出足够垂直间距，避免按钮压住子节点文字或边框
  const verticalGap = verticalMode ? Math.max(opts.vGap, 26) : opts.vGap

  const measure = (
    topic: Topic,
    depth: number,
    branchIndex: number,
    dir: -1 | 0 | 1,
    parentId: string | null,
    inheritedColor?: string,
  ): Meta => {
    const fontSize = topic.style?.fontSize ?? (depth === 0 ? 16 : depth === 1 ? 14 : 13)
    const fontFamily = resolveFontStack(topic.style?.fontFamily ?? opts.fontFamily)
    const bold = topic.style?.bold ?? depth <= 1
    const italic = !!topic.style?.italic
    const font = `${italic ? 'italic ' : ''}${bold ? '600 ' : ''}${fontSize}px ${fontFamily}`
    const padX = depth === 0 ? 18 : 12
    const padY = depth === 0 ? 10 : 7
    const lineHeight = Math.floor(fontSize * 1.5)
    const icon = topic.icon?.trim() || undefined
    let iconWidth = 0
    if (icon) {
      // 按实际 emoji 字体测量图标宽度，避免多字符或宽图标盖住标题文字
      ctx.font = `${fontSize + 1}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif`
      iconWidth = Math.ceil(ctx.measureText(icon).width) + 6
    }
    // 备注/链接徽标固定画在节点右上角，标题需要预留出徽标占用的右侧空间，避免文字被徽标盖住
    const badgeCount = (topic.href ? 1 : 0) + (topic.note ? 1 : 0)
    const badgeOuter = badgeCount ? 16 * badgeCount + 2 : 0
    const badgeReserve = badgeCount ? Math.max(0, badgeOuter + 3 - padX) : 0
    // 手动宽度：拖动节点右侧手柄后固定换行宽度（拖动中走 widthOverride 预览）
    const overrideW = opts.widthOverride?.[topic.id]
    const manualW =
      typeof overrideW === 'number' && Number.isFinite(overrideW) && overrideW > 0
        ? Math.round(overrideW)
        : typeof topic.width === 'number' && Number.isFinite(topic.width) && topic.width > 0
          ? Math.round(topic.width)
          : 0
    const limit = manualW
      ? Math.max(20, manualW - iconWidth - padX * 2 - badgeReserve)
      : Math.max(60, (depth === 0 ? opts.maxWidth + 30 : opts.maxWidth) - iconWidth - badgeReserve)
    const measured = measureWrapped(ctx, font, topic.title || ' ', limit)
    const lines = measured.lines
    let w =
      manualW ||
      Math.max(depth === 0 ? 78 : 44, Math.ceil(measured.maxW) + iconWidth + padX * 2 + badgeReserve)

    const branchColor = depth === 0 ? undefined : depth === 1 ? topic.style?.branchColor : inheritedColor

    // 标签行：最多显示 3 个标签，超出用 +N 表示
    const rawLabels = (topic.labels || []).map((s) => s.trim()).filter(Boolean)
    let labels: string[] = []
    let labelHeight = 0
    const labelFontSize = 10
    if (rawLabels.length > 0) {
      const labelFont = `500 ${labelFontSize}px ${fontFamily}`
      const shown = rawLabels.slice(0, 3)
      if (rawLabels.length > 3) shown.push(`+${rawLabels.length - 3}`)
      labels = shown.map((l) => measureLabel(ctx, labelFont, l, 72).text)
      ctx.font = labelFont
      const chipW = (l: string) => Math.ceil(ctx.measureText(l).width) + 10
      const total = labels.reduce((a, l) => a + chipW(l), 0) + (labels.length - 1) * 4
      w = Math.max(w, Math.min(opts.maxWidth + 60, total + padX * 2))
      labelHeight = 16
    }

    // 任务行：勾选框 + 进度条 + 负责人 / 截止日期
    const taskRowH = topic.task ? 18 : 0
    if (taskRowH && !manualW) w = Math.max(w, 204)

    // 图片区域：节点内按比例展示缩略图（支持随手动宽度等比缩放）
    let imageH = 0
    let imageW = 0
    if (topic.image?.src) {
      const manualContentW = manualW ? Math.max(48, manualW - padX * 2) : undefined
      const sz = computeImageBoxSize(topic.image, manualContentW)
      imageW = sz.width
      imageH = sz.height + 6
      if (!manualW) w = Math.max(w, sz.width + padX * 2)
    }

    const h = lines.length * lineHeight + padY * 2 + labelHeight + taskRowH + imageH

    const visible = topic.collapsed && topic.children.length > 0 ? [] : topic.children
    const kids: Meta[] = []
    const half = Math.ceil(visible.length / 2)
    visible.forEach((child, i) => {
      let childDir: -1 | 0 | 1
      if (mode === 'mindmap') {
        // 根节点左右分叉；根节点以下的分支必须继承所在侧的方向，否则左侧子树会反向重叠
        childDir = depth === 0 ? (i < half ? 1 : -1) : dir
      } else if (mode === 'logical-left') childDir = -1
      else if (mode === 'org') childDir = 0
      else if (mode === 'fishbone') {
        // 鱼骨图的一级分支沿主轴上下交替，子树继承所在侧
        childDir = depth === 0 ? (i % 2 === 0 ? -1 : 1) : dir
      } else if (mode === 'timeline') {
        // 时间轴：一级分支为里程碑，子树向下排列
        childDir = depth === 0 ? 1 : 0
      } else childDir = 1
      kids.push(measure(child, depth + 1, depth === 0 ? i : branchIndex, childDir, topic.id, branchColor))
    })
    return {
      topic,
      depth,
      branchIndex,
      dir,
      parentId,
      lines,
      w,
      h,
      fontSize,
      fontFamily,
      bold,
      italic,
      padX,
      padY,
      lineHeight,
      hasChildren: topic.children.length > 0,
      hiddenCount: topic.collapsed ? countDescendants(topic) : 0,
      icon,
      iconWidth,
      branchColor,
      labels,
      labelHeight,
      labelFontSize,
      taskRowHeight: taskRowH,
      imageHeight: imageH,
      imageWidth: imageW,
      children: kids,
      x: 0,
      y: 0,
      span: 0,
    }
  }

  const computeSpan = (m: Meta): number => {
    if (verticalMode) {
      if (m.children.length === 0) return (m.span = m.w)
      const total = m.children.reduce((a, c) => a + computeSpan(c), 0) + opts.hGap * (m.children.length - 1)
      return (m.span = Math.max(m.w, total))
    }
    if (m.children.length === 0) return (m.span = m.h)
    const total = m.children.reduce((a, c) => a + computeSpan(c), 0) + opts.vGap * (m.children.length - 1)
    return (m.span = Math.max(m.h, total))
  }

  /** 水平方向布局：逻辑图 / 思维导图（递归，dir 决定向左右延伸） */
  const placeHorizontal = (m: Meta, xLeft: number, top: number) => {
    m.x = xLeft
    m.y = top + (m.span - m.h) / 2
    if (m.children.length === 0) return
    const total =
      m.children.reduce((a, c) => a + c.span, 0) + opts.vGap * Math.max(0, m.children.length - 1)
    let cy = top + (m.span - total) / 2
    for (const child of m.children) {
      const cx = child.dir < 0 ? m.x - opts.hGap - child.w : m.x + m.w + opts.hGap
      placeHorizontal(child, cx, cy)
      cy += child.span + opts.vGap
    }
  }

  /** 纵向布局：组织结构图（自上而下） */
  const placeVertical = (m: Meta, left: number, top: number) => {
    m.x = left + (m.span - m.w) / 2
    m.y = top
    if (m.children.length === 0) return
    const total =
      m.children.reduce((a, c) => a + c.span, 0) + opts.hGap * Math.max(0, m.children.length - 1)
    let cx = left + (m.span - total) / 2
    for (const child of m.children) {
      placeVertical(child, cx, m.y + m.h + verticalGap)
      cx += child.span + opts.hGap
    }
  }

  const rootMeta = measure(rootTopic, 0, -1, 0, null)

  const stackHeight = (m: Meta): number =>
    m.h +
    (m.children.length
      ? 18 + m.children.reduce((sum, c, i) => sum + stackHeight(c) + (i ? 18 : 0), 0)
      : 0)
  const subtreeWidth = (m: Meta): number => Math.max(m.w, ...m.children.map(subtreeWidth))

  /** 时间轴：一级分支作为里程碑横向排列，后续子节点在里程碑下方纵向展开 */
  const layoutTimeline = (root: Meta) => {
    const milestones = root.children
    const rowGap = 36
    if (milestones.length === 0) {
      root.x = 0
      root.y = 0
      return
    }
    const milestoneH = Math.max(...milestones.map((m) => m.h))
    const axisY = milestoneH / 2
    root.x = 0
    root.y = axisY - root.h / 2
    let cx = root.w + 46
    for (const m of milestones) {
      const colW = Math.max(m.w, ...m.children.map(subtreeWidth))
      const centerX = cx + colW / 2
      m.x = centerX - m.w / 2
      m.y = axisY - m.h / 2
      const placeStack = (node: Meta, top: number): number => {
        node.x = centerX - node.w / 2
        node.y = top
        let bottom = node.y + node.h
        let cur = bottom + 18
        for (const c of node.children) cur = placeStack(c, cur) + 18
        return cur - 18
      }
      let cy = milestoneH + 30
      for (const c of m.children) cy = placeStack(c, cy) + 18
      cx += colW + rowGap
    }
  }

  /** 鱼骨图：根节点在右侧作为鱼头，一级分支沿水平主轴上下交替，子节点向远离主轴方向展开 */
  const layoutFishbone = (root: Meta) => {
    const cats = root.children
    if (cats.length === 0) {
      root.x = 0
      root.y = 0
      return
    }
    const colGap = 32
    const boneLen = 46
    const colWidths = cats.map((m) => subtreeWidth(m))
    let topExtent = 0
    let bottomExtent = 0
    cats.forEach((m, i) => {
      const ext = stackHeight(m)
      if (i % 2 === 0) topExtent = Math.max(topExtent, ext)
      else bottomExtent = Math.max(bottomExtent, ext)
    })
    const spineY = boneLen + topExtent
    let cx = 0
    cats.forEach((m, i) => {
      const colW = colWidths[i]
      const centerX = cx + colW / 2
      if (i % 2 === 0) {
        // 主轴上方：子节点继续向上展开
        m.x = centerX - m.w / 2
        m.y = spineY - boneLen - m.h
        const placeUp = (node: Meta, bottom: number): number => {
          node.x = centerX - node.w / 2
          node.y = bottom - node.h
          let top = node.y
          let cur = top - 16
          for (const c of node.children) {
            top = placeUp(c, cur)
            cur = top - 16
          }
          return top
        }
        let curBottom = m.y - 16
        for (const c of m.children) curBottom = placeUp(c, curBottom) - 16
      } else {
        m.x = centerX - m.w / 2
        m.y = spineY + boneLen
        const placeDown = (node: Meta, top: number): number => {
          node.x = centerX - node.w / 2
          node.y = top
          let bottom = node.y + node.h
          let cur = bottom + 16
          for (const c of node.children) {
            bottom = placeDown(c, cur)
            cur = bottom + 16
          }
          return bottom
        }
        let curTop = m.y + m.h + 16
        for (const c of m.children) curTop = placeDown(c, curTop) + 16
      }
      cx += colW + colGap
    })
    root.x = cx + 40
    root.y = spineY - root.h / 2
  }

  if (mode === 'timeline') {
    layoutTimeline(rootMeta)
  } else if (mode === 'fishbone') {
    layoutFishbone(rootMeta)
  } else if (verticalMode) {
    computeSpan(rootMeta)
    placeVertical(rootMeta, 0, 0)
  } else if (mode === 'mindmap') {
    // 根节点垂直居中，左右两侧分支分别排版
    const right = rootMeta.children.filter((c) => c.dir > 0)
    const left = rootMeta.children.filter((c) => c.dir < 0)
    const totalOf = (list: Meta[]) =>
      list.reduce((a, c) => a + computeSpan(c), 0) + opts.vGap * Math.max(0, list.length - 1)
    const rightTotal = totalOf(right)
    const leftTotal = totalOf(left)
    const contentH = Math.max(rootMeta.h, rightTotal, leftTotal)

    rootMeta.x = 0
    rootMeta.y = (contentH - rootMeta.h) / 2
    rootMeta.span = contentH

    let cy = (contentH - rightTotal) / 2
    for (const child of right) {
      placeHorizontal(child, rootMeta.w + opts.hGap, cy)
      cy += child.span + opts.vGap
    }
    cy = (contentH - leftTotal) / 2
    for (const child of left) {
      placeHorizontal(child, -opts.hGap - child.w, cy)
      cy += child.span + opts.vGap
    }
  } else {
    computeSpan(rootMeta)
    placeHorizontal(rootMeta, 0, 0)
  }

  // 归一化坐标到 (0,0)
  const metas: Meta[] = []
  const collectMetas = (m: Meta, parentId: string | null) => {
    metas.push(m)
    m.parentId = parentId
    for (const c of m.children) collectMetas(c, m.topic.id)
  }
  collectMetas(rootMeta, null)
  let minX = Infinity
  let minY = Infinity
  for (const m of metas) {
    minX = Math.min(minX, m.x)
    minY = Math.min(minY, m.y)
  }

  const boxByMeta = new Map<Meta, NodeBox>()
  const boxes: NodeBox[] = []
  for (const m of metas) {
    const box: NodeBox = {
      topic: m.topic,
      depth: m.depth,
      branchIndex: m.branchIndex,
      dir: m.dir,
      parentId: m.parentId,
      x: m.x - minX,
      y: m.y - minY,
      w: m.w,
      h: m.h,
      lines: m.lines,
      fontSize: m.fontSize,
      fontFamily: m.fontFamily,
      bold: m.bold,
      italic: m.italic,
      padX: m.padX,
      padY: m.padY,
      lineHeight: m.lineHeight,
      hasChildren: m.hasChildren,
      hiddenCount: m.hiddenCount,
      icon: m.icon,
      iconWidth: m.iconWidth,
      branchColor: m.branchColor,
      labels: m.labels,
      labelHeight: m.labelHeight,
      labelFontSize: m.labelFontSize,
      taskRowHeight: m.taskRowHeight,
      imageHeight: m.imageHeight,
      imageWidth: m.imageWidth,
    }
    boxByMeta.set(m, box)
    boxes.push(box)
  }

  // 手动拖动偏移按父子链累计：拖动节点时它的下级子树一起跟随；
  // 允许坐标为负，这样节点可以拖到画板任意位置而不被拉回原点
  const offsetById = new Map<string, { x: number; y: number }>()
  const dragIdSet = opts.dragMove ? new Set(opts.dragMove.ids) : null
  for (const box of boxes) {
    const parentOffset = box.parentId ? offsetById.get(box.parentId) : undefined
    const drag = opts.dragMove && dragIdSet?.has(box.topic.id) ? opts.dragMove : null
    const totalX = (parentOffset?.x || 0) + (box.topic.offsetX || 0) + (drag?.dx || 0)
    const totalY = (parentOffset?.y || 0) + (box.topic.offsetY || 0) + (drag?.dy || 0)
    offsetById.set(box.topic.id, { x: totalX, y: totalY })
    if (totalX || totalY) {
      box.x += totalX
      box.y += totalY
    }
  }

  const edges: { from: NodeBox; to: NodeBox }[] = []
  for (const m of metas) {
    const from = boxByMeta.get(m)!
    for (const c of m.children) {
      edges.push({ from, to: boxByMeta.get(c)! })
    }
  }

  let boundsMinX = Infinity
  let boundsMinY = Infinity
  let boundsMaxX = -Infinity
  let boundsMaxY = -Infinity
  for (const b of boxes) {
    boundsMinX = Math.min(boundsMinX, b.x)
    boundsMinY = Math.min(boundsMinY, b.y)
    boundsMaxX = Math.max(boundsMaxX, b.x + b.w)
    boundsMaxY = Math.max(boundsMaxY, b.y + b.h)
  }
  if (!Number.isFinite(boundsMinX)) {
    boundsMinX = 0
    boundsMinY = 0
    boundsMaxX = 0
    boundsMaxY = 0
  }
  return {
    boxes,
    edges,
    width: Math.max(0, boundsMaxX - boundsMinX),
    height: Math.max(0, boundsMaxY - boundsMinY),
    minX: boundsMinX,
    minY: boundsMinY,
    mode,
  }
}

/**
 * 计算整张画布的布局：主中心主题树 + 额外的中心主题（floatingCenter）。
 * 额外中心主题作为主根节点的特殊子节点存储，便于查找/编辑/撤销等复用现有逻辑；
 * 布局时被拆出来按独立中心主题渲染，offsetX/offsetY 表示其根节点左上角的世界坐标。
 */
export function computeSheetLayout(sheet: Sheet, partial: Partial<LayoutOptions> = {}): GraphLayout {
  const opts: LayoutOptions = { ...DEFAULT_LAYOUT, fontFamily: sheet.fontFamily, ...partial }
  const floating = sheet.root.children.filter((t) => t.floatingCenter)
  if (floating.length === 0) return computeLayout(sheet.root, sheet.structure, opts)

  const mainRoot: Topic = {
    ...sheet.root,
    children: sheet.root.children.filter((t) => !t.floatingCenter),
  }
  const base = computeLayout(mainRoot, sheet.structure, opts)
  const boxes: NodeBox[] = [...base.boxes]
  const edges: { from: NodeBox; to: NodeBox }[] = [...base.edges]
  let fallbackX = base.minX + base.width + 90
  let fallbackY = base.minY
  const dragMove = partial.dragMove

  for (const f of floating) {
    const clean: Topic = { ...f, offsetX: undefined, offsetY: undefined }
    const draggingSelf = !!dragMove && dragMove.ids.includes(f.id)
    const subOpts: LayoutOptions = {
      ...opts,
      dragMove: dragMove
        ? { ...dragMove, ids: dragMove.ids.filter((id) => id !== f.id) }
        : undefined,
    }
    const sub = computeLayout(clean, sheet.structure, subOpts)
    if (sub.boxes.length === 0) continue
    const rootBox = sub.boxes.find((b) => b.topic.id === f.id) || sub.boxes[0]
    const hasAnchor = typeof f.offsetX === 'number' || typeof f.offsetY === 'number'
    const anchorX = (hasAnchor ? f.offsetX || 0 : fallbackX) + (draggingSelf ? dragMove!.dx : 0)
    const anchorY = (hasAnchor ? f.offsetY || 0 : fallbackY) + (draggingSelf ? dragMove!.dy : 0)
    const sx = anchorX - rootBox.x
    const sy = anchorY - rootBox.y
    const map = new Map<NodeBox, NodeBox>()
    for (const b of sub.boxes) {
      const nb: NodeBox = { ...b, x: b.x + sx, y: b.y + sy }
      map.set(b, nb)
      boxes.push(nb)
    }
    for (const e of sub.edges) {
      const from = map.get(e.from)
      const to = map.get(e.to)
      if (from && to) edges.push({ from, to })
    }
    fallbackX = Math.max(fallbackX, ...sub.boxes.map((b) => b.x + sx + b.w)) + 70
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const b of boxes) {
    minX = Math.min(minX, b.x)
    minY = Math.min(minY, b.y)
    maxX = Math.max(maxX, b.x + b.w)
    maxY = Math.max(maxY, b.y + b.h)
  }
  if (!Number.isFinite(minX)) {
    minX = 0
    minY = 0
    maxX = 0
    maxY = 0
  }
  return {
    boxes,
    edges,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
    minX,
    minY,
    mode: sheet.structure,
  }
}
