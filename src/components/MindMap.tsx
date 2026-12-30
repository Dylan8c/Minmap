import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import type { DropPosition, Topic } from '../types'
import { useStore } from '../store'
import { groupRootIds, getActiveSheet, findTopic, isDescendant } from '../lib/tree'
import { THEMES } from '../lib/themes'
import { shortcutLabel } from '../lib/platform'
import { computeSheetLayout, type NodeBox } from '../lib/layout'
import {
  drawScene,
  hexToRgba,
  contrastText,
  renderToPngDataUrl,
  togglePosition,
  TOGGLE_RADIUS,
  LINK_BADGE_RADIUS,
  linkBadgeCenter,
  noteBadgeCenter,
  relationshipGeometry,
  relationshipSamples,
  taskCheckboxRect,
  taskProgressTextRect,
  resizeHandleRect,
  subtreeBounds,
  imageBoxRect,
} from '../lib/render'
import { exportDoc, type ExportKind } from '../lib/exporters'
import { renderNoteHtml } from '../lib/richtext'
import { useT } from '../lib/i18n'
import { onImageLoaded } from '../lib/images'
import Icon from './Icons'
import OutlinePanel from './OutlinePanel'

interface Transform {
  x: number
  y: number
  k: number
}

const MINIMAP_W = 220
const MINIMAP_H = 150

type DragState =
  | { kind: 'pan'; startX: number; startY: number; origX: number; origY: number; moved: boolean }
  | {
      kind: 'node'
      id: string
      /** 本次一起拖动的节点（多选时为最上层选中节点，不含根节点） */
      ids: string[]
      /** 被拖节点及其所有后代 id（对齐吸附时排除） */
      excludeIds: Set<string>
      /** 主拖拽节点按下时的布局框（对齐参考线用） */
      primaryBox: { x: number; y: number; w: number; h: number }
      /** 按下时点击的节点原本已在多选区中（未移动时收拢为该节点） */
      keepSelection: boolean
      /** 本次拖动是否启用对齐/网格吸附（按住 Alt 临时关闭） */
      snapEnabled: boolean
      gridSnap: boolean
      startX: number
      startY: number
      /** 按下时指针的世界坐标（用于计算自由拖动位移） */
      startWX: number
      startWY: number
      /** 本次拖动的世界坐标位移 */
      dx: number
      dy: number
      moved: boolean
      lastX: number
      lastY: number
    }
  | { kind: 'marquee'; startX: number; startY: number; startWX: number; startWY: number; moved: boolean }
  | { kind: 'resize'; id: string; startX: number; startW: number; moved: boolean; lastW: number }
  | null

interface ContextMenuState {
  x: number
  y: number
  topicId: string | null
  /** 右键位置对应的世界坐标（用于在画布该处新建中心主题） */
  wx: number
  wy: number
}

// 点阵网格缓存：按间距与颜色复用离屏 tile，避免每帧绘制上千个圆点
const gridTiles = new Map<string, HTMLCanvasElement>()
function getGridTile(gap: number, color: string): HTMLCanvasElement {
  const key = `${gap}|${color}`
  let tile = gridTiles.get(key)
  if (!tile) {
    tile = document.createElement('canvas')
    tile.width = gap
    tile.height = gap
    const tctx = tile.getContext('2d')!
    tctx.fillStyle = color
    tctx.beginPath()
    tctx.arc(gap / 2, gap / 2, 1.1, 0, Math.PI * 2)
    tctx.fill()
    if (gridTiles.size > 24) gridTiles.clear()
    gridTiles.set(key, tile)
  }
  return tile
}

function collectMatches(root: Topic, raw: string): Topic[] {
  const q = raw.trim().toLowerCase()
  if (!q) return []
  const out: Topic[] = []
  const walk = (t: Topic) => {
    if (
      (t.title || '').toLowerCase().includes(q) ||
      (t.note || '').toLowerCase().includes(q) ||
      (t.href || '').toLowerCase().includes(q) ||
      (t.labels || []).some((l) => l.toLowerCase().includes(q))
    ) {
      out.push(t)
    }
    t.children.forEach(walk)
  }
  walk(root)
  return out
}

export default function MindMap() {
  const t = useT()
  const lang = useStore((s) => s.lang)
  const doc = useStore((s) => s.doc)
  const selectedId = useStore((s) => s.selectedId)
  const selectedIds = useStore((s) => s.selectedIds)
  const theme = useStore((s) => s.theme)
  const viewNonce = useStore((s) => s.viewNonce)
  const focusNonce = useStore((s) => s.focusNonce)
  const editRequest = useStore((s) => s.editRequest)
  const wheelZoom = useStore((s) => s.wheelZoom)
  const selectTopic = useStore((s) => s.selectTopic)
  const setTopicWidth = useStore((s) => s.setTopicWidth)
  const moveTopicsOffset = useStore((s) => s.moveTopicsOffset)
  const resetAllOffsets = useStore((s) => s.resetAllOffsets)
  const toggleCollapse = useStore((s) => s.toggleCollapse)
  const moveTopicTo = useStore((s) => s.moveTopicTo)
  const exportPng = useStore((s) => s.exportPng)
  const renameTopic = useStore((s) => s.renameTopic)
  const setWheelZoom = useStore((s) => s.setWheelZoom)
  const focusMode = useStore((s) => s.focusMode)
  const toggleFocusMode = useStore((s) => s.toggleFocusMode)

  const sheet = getActiveSheet(doc)
  const palette = THEMES[theme]
  /** 拖动宽度手柄时的临时宽度（仅影响布局预览，松手才写入文档） */
  const [liveResize, setLiveResize] = useState<{ id: string; w: number } | null>(null)
  /** 拖动节点自由摆放时的临时位移（仅预览，松手才写入节点偏移） */
  const [freeDrag, setFreeDrag] = useState<{ ids: string[]; dx: number; dy: number } | null>(null)
  /** 拖动对齐参考线 */
  const [snapGuides, setSnapGuides] = useState<{ x?: number; y?: number } | null>(null)
  /** 框选矩形（画布内屏幕坐标） */
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [minimapOpen, setMinimapOpen] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  // 节点图片异步加载完成后触发重绘与自适应布局
  const [imgNonce, setImgNonce] = useState(0)
  // 双击或右键查看大图弹层
  const [imagePreview, setImagePreview] = useState<{ topicId: string; title: string; src: string } | null>(null)
  const layout = useMemo(
    () =>
      computeSheetLayout(sheet, {
        fontFamily: sheet.fontFamily,
        ...(liveResize ? { widthOverride: { [liveResize.id]: liveResize.w } } : {}),
        ...(freeDrag ? { dragMove: freeDrag } : {}),
      }),
    [sheet, sheet.root, sheet.structure, sheet.fontFamily, liveResize, freeDrag, imgNonce],
  )
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  const sheetRef = useRef(sheet)
  sheetRef.current = sheet

  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [transform, setTransform] = useState<Transform>({ x: 0, y: 0, k: 1 })
  const transformRef = useRef(transform)
  transformRef.current = transform

  // 供冒烟测试读取当前布局与视图变换，用于验证节点拖动与子树跟随
  useEffect(() => {
    ;(window as unknown as { __xmindLayout?: { layout: typeof layout; transform: Transform } }).__xmindLayout = {
      layout,
      transform: transformRef.current,
    }
  }, [layout, transform])

  const [dragId, setDragId] = useState<string | null>(null)
  /** 鼠标悬停在宽度手柄上的节点：仅此时在右边缘显示细线 */
  const [resizeHintId, setResizeHintId] = useState<string | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [dropPos, setDropPos] = useState<DropPosition>('child')
  const dropRef = useRef<{ id: string; pos: DropPosition } | null>(null)
  const [panning, setPanning] = useState(false)
  const dragRef = useRef<DragState>(null)
  const autoPanRaf = useRef<number | null>(null)
  const lastFitNonce = useRef<number | null>(null)
  const prevSelRef = useRef<{ nonce: number; id: string | null }>({ nonce: -1, id: null })
  const prevLayoutRef = useRef(layout)
  const lastFocusNonce = useRef(focusNonce)
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const editingRef = useRef<{ id: string; text: string } | null>(null)
  editingRef.current = editing
  const lastEditReqRef = useRef<number | null>(null)

  // 画布内搜索（Ctrl+F）与替换：输入只改草稿，点击「搜索」或 Enter 后才真正定位
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [replaceWith, setReplaceWith] = useState('')
  const findInputRef = useRef<HTMLInputElement>(null)
  const replaceInputRef = useRef<HTMLInputElement>(null)

  // 右键菜单 / 关系线创建与标签编辑
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null)
  const ctxMenuRef = useRef<HTMLDivElement>(null)
  const [relationFrom, setRelationFrom] = useState<string | null>(null)
  const [relEdit, setRelEdit] = useState<{ id: string; text: string; sx: number; sy: number } | null>(null)
  const relEditRef = useRef(relEdit)
  relEditRef.current = relEdit
  // 概要 / 外框标题编辑
  const [labelEdit, setLabelEdit] = useState<{
    kind: 'summary' | 'boundary'
    id: string
    text: string
    sx: number
    sy: number
  } | null>(null)
  const labelEditRef = useRef(labelEdit)
  labelEditRef.current = labelEdit
  // 画布上双击任务进度百分比直接修改数值
  const [progressEdit, setProgressEdit] = useState<{ id: string; text: string; sx: number; sy: number } | null>(null)
  const progressEditRef = useRef(progressEdit)
  progressEditRef.current = progressEdit
  // 悬停备注徽标时的备注预览
  const [noteHover, setNoteHover] = useState<{ x: number; y: number; title: string; note: string } | null>(null)
  // 导出菜单
  const [exportOpen, setExportOpen] = useState(false)
  const exportRef = useRef<HTMLDivElement>(null)

  useEffect(() => onImageLoaded(() => setImgNonce((n) => n + 1)), [])

  const matches = useMemo<Topic[]>(() => collectMatches(sheet.root, searchTerm), [sheet.root, searchTerm])
  const matchIds = useMemo(() => new Set(matches.map((t) => t.id)), [matches])

  useEffect(() => {
    if (activeIdx >= matches.length) setActiveIdx(matches.length ? 0 : 0)
  }, [matches.length, activeIdx])

  const fit = useCallback(() => {
    const rect = wrapRef.current?.getBoundingClientRect()
    const lay = layoutRef.current
    if (!rect || rect.width === 0 || rect.height === 0) return
    const pad = 64
    const k = Math.max(0.2, Math.min(1.05, Math.min((rect.width - pad) / lay.width, (rect.height - pad) / lay.height)))
    setTransform({
      x: (rect.width - lay.width * k) / 2 - lay.minX * k,
      y: Math.max(24, (rect.height - lay.height * k) / 2) - lay.minY * k,
      k,
    })
  }, [])

  // 容器尺寸
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => {
      const r = el.getBoundingClientRect()
      setSize({ w: Math.floor(r.width), h: Math.floor(r.height) })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 视图重置（新建/打开/切画布/切结构）
  useEffect(() => {
    if (size.w === 0 || size.h === 0) return
    if (lastFitNonce.current !== viewNonce) {
      lastFitNonce.current = viewNonce
      // 等布局以最新尺寸计算后再适应
      requestAnimationFrame(() => fit())
    }
  }, [viewNonce, size.w, size.h, fit])

  // 选中节点不在可视区时自动居中
  useEffect(() => {
    const prev = prevSelRef.current
    prevSelRef.current = { nonce: viewNonce, id: selectedId }
    if (prev.nonce !== viewNonce) return
    if (!selectedId || prev.id === selectedId || size.w === 0) return
    const box = layoutRef.current.boxes.find((b) => b.topic.id === selectedId)
    if (!box) return
    const t = transformRef.current
    const sx = box.x * t.k + t.x
    const sy = box.y * t.k + t.y
    const sw = box.w * t.k
    const sh = box.h * t.k
    const margin = 28
    if (sx >= margin && sy >= margin && sx + sw <= size.w - margin && sy + sh <= size.h - margin) return
    setTransform({
      k: t.k,
      x: size.w / 2 - (box.x + box.w / 2) * t.k,
      y: size.h / 2 - (box.y + box.h / 2) * t.k,
    })
  }, [selectedId, viewNonce, size.w, size.h])

  // 折叠/展开后锚定节点：保持被操作节点在屏幕上的位置不变；若原位置不可见则居中到该节点
  useEffect(() => {
    const prev = prevLayoutRef.current
    prevLayoutRef.current = layout
    if (lastFocusNonce.current === focusNonce) return
    lastFocusNonce.current = focusNonce
    if (!selectedId || size.w === 0 || size.h === 0) return
    const oldBox = prev.boxes.find((b) => b.topic.id === selectedId)
    const newBox = layout.boxes.find((b) => b.topic.id === selectedId)
    if (!oldBox || !newBox) return
    const t = transformRef.current
    const oldCx = (oldBox.x + oldBox.w / 2) * t.k + t.x
    const oldCy = (oldBox.y + oldBox.h / 2) * t.k + t.y
    const margin = 40
    const visible = oldCx >= margin && oldCx <= size.w - margin && oldCy >= margin && oldCy <= size.h - margin
    if (visible) {
      setTransform({
        k: t.k,
        x: oldCx - (newBox.x + newBox.w / 2) * t.k,
        y: oldCy - (newBox.y + newBox.h / 2) * t.k,
      })
    } else {
      setTransform({
        k: t.k,
        x: size.w / 2 - (newBox.x + newBox.w / 2) * t.k,
        y: size.h / 2 - (newBox.y + newBox.h / 2) * t.k,
      })
    }
  }, [layout, focusNonce, selectedId, size.w, size.h])

  // 滚轮 / 触控板：默认双指滑动平移，Ctrl+滚轮或捏合缩放；可切换为滚轮直接缩放
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      relEditRef.current = null
      setRelEdit(null)
      const t = transformRef.current
      if (e.ctrlKey || e.metaKey || wheelZoom) {
        const rect = canvas.getBoundingClientRect()
        const mx = e.clientX - rect.left
        const my = e.clientY - rect.top
        // 鼠标滚轮单格增量较大；触控板捏合的 deltaY 很小，需要更高的灵敏度
        const speed = Math.abs(e.deltaY) >= 50 ? 0.0015 : 0.01
        const factor = Math.exp(-e.deltaY * speed)
        const k = Math.max(0.15, Math.min(4, t.k * factor))
        setTransform({
          k,
          x: mx - ((mx - t.x) * k) / t.k,
          y: my - ((my - t.y) * k) / t.k,
        })
        return
      }
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1
      setTransform({ ...t, x: t.x - e.deltaX * unit, y: t.y - e.deltaY * unit })
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [wheelZoom])

  // 绘制（只绘制视口内节点、缓存网格 tile）
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || size.w === 0 || size.h === 0) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.floor(size.w * dpr)
    canvas.height = Math.floor(size.h * dpr)
    canvas.style.width = `${size.w}px`
    canvas.style.height = `${size.h}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    // 背景
    ctx.fillStyle = palette.canvasBg
    ctx.fillRect(0, 0, size.w, size.h)

    const { x, y, k } = transform
    // 点阵网格（pattern 缓存）
    let gap = Math.round(26 * k)
    while (gap < 14) gap *= 2
    const tile = getGridTile(gap, palette.grid)
    const pattern = ctx.createPattern(tile, 'repeat')
    if (pattern) {
      const offX = ((x % gap) + gap) % gap
      const offY = ((y % gap) + gap) % gap
      ctx.save()
      ctx.translate(offX, offY)
      ctx.fillStyle = pattern
      ctx.fillRect(-offX, -offY, size.w, size.h)
      ctx.restore()
    }

    ctx.save()
    ctx.translate(x, y)
    ctx.scale(k, k)
    const viewport = { x: -x / k, y: -y / k, w: size.w / k, h: size.h / k }
    drawScene(ctx, layout, palette, {
      selectedId,
      selectedIds,
      dragId,
      dropTargetId,
      dropPos,
      matchIds,
      viewport,
      sheet,
      resizeHintId,
      guides: snapGuides,
    })
    ctx.restore()
  }, [layout, transform, selectedId, selectedIds, dragId, dropTargetId, dropPos, palette, size, matchIds, sheet, imgNonce, resizeHintId, snapGuides, lang])

  // 缩略图：绘制整张导图缩略与当前视口框
  const miniRef = useRef<HTMLCanvasElement>(null)
  const miniGeometry = () => {
    const w = MINIMAP_W
    const h = MINIMAP_H
    const pad = 10
    const scale = Math.min(
      (w - pad * 2) / Math.max(1, layout.width),
      (h - pad * 2) / Math.max(1, layout.height),
    )
    const offX = (w - layout.width * scale) / 2 - layout.minX * scale
    const offY = (h - layout.height * scale) / 2 - layout.minY * scale
    return { w, h, scale, offX, offY }
  }

  useEffect(() => {
    if (!minimapOpen) return
    const canvas = miniRef.current
    if (!canvas) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.floor(MINIMAP_W * dpr)
    canvas.height = Math.floor(MINIMAP_H * dpr)
    canvas.style.width = `${MINIMAP_W}px`
    canvas.style.height = `${MINIMAP_H}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const { w, h, scale, offX, offY } = miniGeometry()
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = palette.canvasBg
    ctx.fillRect(0, 0, w, h)

    const colorOf = (b: NodeBox) =>
      b.depth === 0
        ? palette.rootFill
        : b.branchColor || palette.branchColors[Math.max(0, b.branchIndex) % palette.branchColors.length]

    // 连线
    ctx.lineWidth = 1
    for (const e of layout.edges) {
      const from = e.from
      const to = e.to
      const x1 = offX + (from.x + from.w) * scale
      const y1 = offY + (from.y + from.h / 2) * scale
      const x2 = offX + to.x * scale
      const y2 = offY + (to.y + to.h / 2) * scale
      ctx.strokeStyle = hexToRgba(colorOf(to), 0.45)
      ctx.beginPath()
      ctx.moveTo(x1, y1)
      ctx.lineTo(x2, y2)
      ctx.stroke()
    }

    // 节点（圆角矩形 + 能放下时绘制标题，缩略图更接近真实导图）
    for (const b of layout.boxes) {
      const color = colorOf(b)
      const x = offX + b.x * scale
      const y = offY + b.y * scale
      const bw = Math.max(2, b.w * scale)
      const bh = Math.max(1.8, b.h * scale)
      const radius = Math.min(3, bh / 2)
      ctx.beginPath()
      ctx.roundRect(x, y, bw, bh, radius)
      ctx.fillStyle = color
      ctx.fill()
      if (b.depth === 0 || bw >= 16) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)'
        ctx.lineWidth = 0.6
        ctx.stroke()
      }
      if (bw >= 20 && bh >= 7.5) {
        const label = (b.topic.title || '').trim() || t('未命名', 'Untitled')
        const fontSize = Math.max(6, Math.min(9, bh * 0.6))
        ctx.font = `600 ${fontSize}px "Segoe UI", "Microsoft YaHei", sans-serif`
        ctx.fillStyle = contrastText(color, '#1f2937', '#ffffff')
        ctx.textBaseline = 'middle'
        ctx.save()
        ctx.beginPath()
        ctx.rect(x + 1, y, Math.max(1, bw - 2), bh)
        ctx.clip()
        let text = label
        const maxWidth = bw - 4
        if (ctx.measureText(text).width > maxWidth) {
          while (text.length > 1 && ctx.measureText(text + '…').width > maxWidth) text = text.slice(0, -1)
          text += '…'
        }
        ctx.fillText(text, x + 2, y + bh / 2 + 0.3)
        ctx.restore()
      }
    }

    // 当前视口框
    if (size.w > 0 && size.h > 0) {
      const t = transform
      const vx = -t.x / t.k
      const vy = -t.y / t.k
      const vw = size.w / t.k
      const vh = size.h / t.k
      const rx = offX + vx * scale
      const ry = offY + vy * scale
      const rw = vw * scale
      const rh = vh * scale
      ctx.fillStyle = hexToRgba(palette.selection, 0.08)
      ctx.strokeStyle = palette.selection
      ctx.lineWidth = 1.4
      ctx.beginPath()
      ctx.roundRect(rx, ry, Math.max(2, rw), Math.max(2, rh), 2)
      ctx.fill()
      ctx.stroke()
    }
  }, [layout, transform, size, palette, minimapOpen, lang])

  const centerMinimap = (e: ReactMouseEvent) => {
    const canvas = miniRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const mx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * MINIMAP_W
    const my = ((e.clientY - rect.top) / Math.max(1, rect.height)) * MINIMAP_H
    const { scale, offX, offY } = miniGeometry()
    const wx = (mx - offX) / Math.max(0.0001, scale)
    const wy = (my - offY) / Math.max(0.0001, scale)
    setTransform((t) => ({ ...t, x: size.w / 2 - wx * t.k, y: size.h / 2 - wy * t.k }))
  }

  const closeFind = useCallback(() => {
    setFindOpen(false)
    setQuery('')
    setSearchTerm('')
    setActiveIdx(0)
    setReplaceOpen(false)
    setReplaceWith('')
  }, [])

  // Ctrl+F 打开搜索，Esc 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setFindOpen(true)
        requestAnimationFrame(() => {
          findInputRef.current?.focus()
          findInputRef.current?.select()
        })
      } else if (e.key === 'Escape') {
        if (imagePreview) {
          setImagePreview(null)
          return
        }
        if (findOpen) closeFind()
        if (relationFrom) setRelationFrom(null)
        if (ctxMenu) setCtxMenu(null)
        if (focusMode) toggleFocusMode(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [imagePreview, findOpen, relationFrom, ctxMenu, closeFind, focusMode, toggleFocusMode])

  // 图片编辑窗打开时，节点图片被粘贴/拖入/撤销等替换或移除后同步更新
  useEffect(() => {
    if (!imagePreview) return
    const topic = findTopic(getActiveSheet(doc).root, imagePreview.topicId)
    if (!topic?.image?.src) {
      setImagePreview(null)
      return
    }
    if (topic.image.src !== imagePreview.src || topic.title !== imagePreview.title) {
      setImagePreview({ topicId: topic.id, title: topic.title, src: topic.image.src })
    }
  }, [doc, imagePreview])

  // 右键菜单点击外部 / Escape 关闭
  useEffect(() => {
    if (!ctxMenu) return
    const onDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && ctxMenuRef.current.contains(e.target as Node)) return
      setCtxMenu(null)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [ctxMenu])

  // 导出菜单点击外部关闭
  useEffect(() => {
    if (!exportOpen) return
    const onDown = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) setExportOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [exportOpen])

  // 卸载时清理自动平移动画
  useEffect(() => {
    return () => {
      if (autoPanRaf.current) cancelAnimationFrame(autoPanRaf.current)
    }
  }, [])

  const goToMatch = (idx: number) => {
    if (matches.length === 0) return
    const i = ((idx % matches.length) + matches.length) % matches.length
    setActiveIdx(i)
    useStore.getState().revealTopic(matches[i].id)
  }

  // 显式搜索：首次点击按当前输入查找并定位第一个命中项；已搜索过同一关键词则跳到下一个
  const runSearch = () => {
    const q = query.trim()
    if (!q) {
      setSearchTerm('')
      setActiveIdx(0)
      return
    }
    if (searchTerm === q) {
      if (matches.length > 0) goToMatch(activeIdx + 1)
      return
    }
    const found = collectMatches(sheet.root, q)
    setSearchTerm(q)
    setActiveIdx(0)
    if (found.length > 0) useStore.getState().revealTopic(found[0].id)
  }

  const hitTest = (
    clientX: number,
    clientY: number,
    ignoreId?: string,
  ): { box: NodeBox | null; toggle: NodeBox | null; link: boolean; note: boolean; task: boolean; image: boolean; resize: NodeBox | null } => {
    const canvas = canvasRef.current
    if (!canvas) return { box: null, toggle: null, link: false, note: false, task: false, image: false, resize: null }
    const rect = canvas.getBoundingClientRect()
    const t = transformRef.current
    const wx = (clientX - rect.left - t.x) / t.k
    const wy = (clientY - rect.top - t.y) / t.k
    const boxes = layoutRef.current.boxes
    const mode = layoutRef.current.mode
    // 折叠按钮优先
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i]
      if (ignoreId && b.topic.id === ignoreId) continue
      if (!b.hasChildren) continue
      const p = togglePosition(b, mode)
      if (Math.hypot(wx - p.x, wy - p.y) <= TOGGLE_RADIUS + 3 / t.k) {
        return { box: b, toggle: b, link: false, note: false, task: false, image: false, resize: null }
      }
    }
    // 选中节点的宽度手柄（拖动改变换行宽度）
    const selectedBox = boxes.find((b) => b.topic.id === selectedId)
    if (selectedBox) {
      const hr = resizeHandleRect(selectedBox)
      const pad = 3 / t.k
      if (wx >= hr.x - pad && wx <= hr.x + hr.w + pad && wy >= hr.y - pad && wy <= hr.y + hr.h + pad) {
        return { box: selectedBox, toggle: null, link: false, note: false, task: false, image: false, resize: selectedBox }
      }
    }
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i]
      if (ignoreId && b.topic.id === ignoreId) continue
      if (wx >= b.x && wx <= b.x + b.w && wy >= b.y && wy <= b.y + b.h) {
        let link = false
        let note = false
        let task = false
        let image = false
        if (b.topic.href) {
          const c = linkBadgeCenter(b)
          link = Math.hypot(wx - c.x, wy - c.y) <= LINK_BADGE_RADIUS + 2 / t.k
        }
        if (b.topic.note) {
          const c = noteBadgeCenter(b)
          note = Math.hypot(wx - c.x, wy - c.y) <= LINK_BADGE_RADIUS + 2 / t.k
        }
        const tr = taskCheckboxRect(b)
        if (tr) {
          const pad = 3 / t.k
          task = wx >= tr.x - pad && wx <= tr.x + tr.w + pad && wy >= tr.y - pad && wy <= tr.y + tr.h + pad
        }
        const ir = imageBoxRect(b)
        if (ir) {
          image = wx >= ir.x && wx <= ir.x + ir.w && wy >= ir.y && wy <= ir.y + ir.h
        }
        return { box: b, toggle: null, link, note, task, image, resize: null }
      }
    }
    return { box: null, toggle: null, link: false, note: false, task: false, image: false, resize: null }
  }

  // 命中关系线（返回关系 id 及屏幕坐标）
  const hitRelationship = (clientX: number, clientY: number): { id: string; text: string; sx: number; sy: number } | null => {
    const rels = sheetRef.current.relationships
    if (!rels?.length) return null
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const t = transformRef.current
    const wx = (clientX - rect.left - t.x) / t.k
    const wy = (clientY - rect.top - t.y) / t.k
    const byId = new Map<string, NodeBox>()
    for (const b of layoutRef.current.boxes) byId.set(b.topic.id, b)
    for (const rel of rels) {
      const from = byId.get(rel.from)
      const to = byId.get(rel.to)
      if (!from || !to) continue
      const g = relationshipGeometry(from, to)
      const pts = relationshipSamples(g)
      for (const p of pts) {
        if (Math.hypot(wx - p.x, wy - p.y) * t.k <= 9) {
          return { id: rel.id, text: rel.label || '', sx: g.mid.x * t.k + t.x, sy: g.mid.y * t.k + t.y }
        }
      }
    }
    return null
  }

  // 命中概要标签：双击标签直接编辑概要文字
  const hitSummaryLabel = (
    clientX: number,
    clientY: number,
  ): { id: string; topicId: string; lx: number; ly: number } | null => {
    const cur = sheetRef.current
    if (!cur.summaries?.length) return null
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const tr = transformRef.current
    const wx = (clientX - rect.left - tr.x) / tr.k
    const wy = (clientY - rect.top - tr.y) / tr.k
    const layout = layoutRef.current
    const byId = new Map<string, NodeBox>()
    for (const b of layout.boxes) byId.set(b.topic.id, b)
    for (const s of cur.summaries) {
      const roots = groupRootIds(s)
      const box = roots.map((id) => byId.get(id)).find(Boolean)
      if (!box) continue
      const r = subtreeBounds(roots, layout) || { x: box.x, y: box.y, w: box.w, h: box.h }
      const title = s.title || t('概要', 'Summary')
      const w = Math.max(46, title.length * 11 + 14)
      let lx: number
      let ly: number
      if (layout.mode !== 'org') {
        const leftSide = layout.mode === 'logical-left' || box.dir < 0
        const bx = leftSide ? r.x - 18 : r.x + r.w + 18
        lx = leftSide ? bx - 46 : bx + 46
        ly = r.y + r.h / 2
      } else {
        lx = r.x + r.w / 2
        ly = r.y + r.h + 40
      }
      if (Math.abs(wx - lx) <= w / 2 + 8 && Math.abs(wy - ly) <= 18) {
        return { id: s.id, topicId: s.topicId, lx, ly }
      }
    }
    return null
  }

  // 拖动时查找指针附近可落点的节点：命中区域比点击略宽松，避免离节点边缘差一点就变成自由摆放
  const findDropTarget = (
    clientX: number,
    clientY: number,
    d: Extract<DragState, { kind: 'node' }>,
  ): { id: string; pos: DropPosition } | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const t = transformRef.current
    const wx = (clientX - rect.left - t.x) / t.k
    const wy = (clientY - rect.top - t.y) / t.k
    const margin = 10 / t.k
    let best: { box: NodeBox; dist: number } | null = null
    for (const b of layoutRef.current.boxes) {
      if (d.excludeIds.has(b.topic.id)) continue
      const dx = wx < b.x ? b.x - wx : wx > b.x + b.w ? wx - (b.x + b.w) : 0
      const dy = wy < b.y ? b.y - wy : wy > b.y + b.h ? wy - (b.y + b.h) : 0
      if (dx > margin || dy > margin) continue
      const dist = Math.hypot(dx, dy)
      if (
        !best ||
        dist < best.dist - 0.01 ||
        (Math.abs(dist - best.dist) <= 0.01 && b.w * b.h < best.box.w * best.box.h)
      ) {
        best = { box: b, dist }
      }
    }
    if (!best) return null
    return { id: best.box.topic.id, pos: dropPositionAt(clientX, clientY, best.box) }
  }

  const updateDropTarget = (clientX: number, clientY: number, d: Extract<DragState, { kind: 'node' }>) => {
    const next = findDropTarget(clientX, clientY, d)
    if (next) {
      const cur = dropRef.current
      if (cur?.id !== next.id || cur?.pos !== next.pos) {
        dropRef.current = next
        setDropTargetId(next.id)
        setDropPos(next.pos)
      }
      return
    }
    if (dropRef.current) {
      dropRef.current = null
      setDropTargetId(null)
      setDropPos('child')
    }
  }

  const stopAutoPan = () => {
    if (autoPanRaf.current) {
      cancelAnimationFrame(autoPanRaf.current)
      autoPanRaf.current = null
    }
  }

  /** 根据指针世界坐标计算节点自由拖动位移、对齐吸附并更新布局预览 */
  const updateNodeDragPreview = (d: Extract<DragState, { kind: 'node' }>) => {
    if (!d.ids.length) return
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const t = transformRef.current
    const curWX = (d.lastX - rect.left - t.x) / t.k
    const curWY = (d.lastY - rect.top - t.y) / t.k
    let dx = curWX - d.startWX
    let dy = curWY - d.startWY
    let guideX: number | undefined
    let guideY: number | undefined
    if (d.snapEnabled) {
      const threshold = 6 / t.k
      const pb = d.primaryBox
      const bx = pb.x + dx
      const by = pb.y + dy
      const draggedX = [bx, bx + pb.w / 2, bx + pb.w]
      const draggedY = [by, by + pb.h / 2, by + pb.h]
      let bestX: { diff: number; guide: number } | null = null
      let bestY: { diff: number; guide: number } | null = null
      for (const b of layoutRef.current.boxes) {
        if (d.excludeIds.has(b.topic.id)) continue
        const otherX = [b.x, b.x + b.w / 2, b.x + b.w]
        const otherY = [b.y, b.y + b.h / 2, b.y + b.h]
        for (const a of draggedX) {
          for (const o of otherX) {
            const diff = o - a
            if (Math.abs(diff) <= threshold && (!bestX || Math.abs(diff) < Math.abs(bestX.diff))) {
              bestX = { diff, guide: o }
            }
          }
        }
        for (const a of draggedY) {
          for (const o of otherY) {
            const diff = o - a
            if (Math.abs(diff) <= threshold && (!bestY || Math.abs(diff) < Math.abs(bestY.diff))) {
              bestY = { diff, guide: o }
            }
          }
        }
      }
      if (bestX) {
        dx += bestX.diff
        guideX = bestX.guide
      } else if (d.gridSnap) {
        // 网格吸附：节点左上角对齐到 26px 点阵网格
        dx += Math.round(bx / 26) * 26 - bx
      }
      if (bestY) {
        dy += bestY.diff
        guideY = bestY.guide
      } else if (d.gridSnap) {
        dy += Math.round(by / 26) * 26 - by
      }
    }
    d.dx = dx
    d.dy = dy
    setFreeDrag({ ids: d.ids, dx, dy })
    setSnapGuides(guideX !== undefined || guideY !== undefined ? { x: guideX, y: guideY } : null)
  }

  const ensureAutoPan = () => {
    if (autoPanRaf.current) return
    const step = () => {
      const d = dragRef.current
      if (!d || d.kind !== 'node' || !d.moved) {
        autoPanRaf.current = null
        return
      }
      const rect = wrapRef.current?.getBoundingClientRect()
      if (!rect) {
        autoPanRaf.current = null
        return
      }
      const EDGE = 46
      const px = d.lastX - rect.left
      const py = d.lastY - rect.top
      let vx = 0
      let vy = 0
      if (px < EDGE) vx = -(1 - px / EDGE) * 14
      else if (px > rect.width - EDGE) vx = (1 - (rect.width - px) / EDGE) * 14
      if (py < EDGE) vy = -(1 - py / EDGE) * 14
      else if (py > rect.height - EDGE) vy = (1 - (rect.height - py) / EDGE) * 14
      if (vx || vy) {
        const t = { ...transformRef.current, x: transformRef.current.x + vx, y: transformRef.current.y + vy }
        transformRef.current = t
        setTransform(t)
        updateNodeDragPreview(d)
        if (!d.keepSelection && d.ids.length === 1 && d.ids[0] === d.id) updateDropTarget(d.lastX, d.lastY, d)
        else {
          dropRef.current = null
          setDropTargetId(null)
          setDropPos('child')
        }
      }
      autoPanRaf.current = requestAnimationFrame(step)
    }
    autoPanRaf.current = requestAnimationFrame(step)
  }

  const onMouseDown = (e: ReactMouseEvent) => {
    if (e.button !== 0) return
    relEditRef.current = null
    setRelEdit(null)
    const hit = hitTest(e.clientX, e.clientY)
    // 关系线模式：点击目标节点即创建关系线
    if (relationFrom) {
      if (hit.box && hit.box.topic.id !== relationFrom) {
        const from = relationFrom
        const to = hit.box.topic.id
        const id = useStore.getState().addRelationship(from, to)
        setRelationFrom(null)
        if (id) {
          const fromBox = layoutRef.current.boxes.find((b) => b.topic.id === from)
          const toBox = layoutRef.current.boxes.find((b) => b.topic.id === to)
          if (fromBox && toBox) {
            const g = relationshipGeometry(fromBox, toBox)
            const t = transformRef.current
            setRelEdit({ id, text: '', sx: g.mid.x * t.k + t.x, sy: g.mid.y * t.k + t.y })
            requestAnimationFrame(() => {
              const el = document.querySelector<HTMLInputElement>('.rel-label-input')
              el?.focus()
            })
          }
        }
      } else {
        setRelationFrom(null)
      }
      return
    }
    if (hit.toggle) {
      toggleCollapse(hit.toggle.topic.id)
      return
    }
    if (hit.resize) {
      const canvas = canvasRef.current
      if (canvas) canvas.style.cursor = 'ew-resize'
      dragRef.current = { kind: 'resize', id: hit.resize.topic.id, startX: e.clientX, startW: hit.resize.w, moved: false, lastW: hit.resize.w }
      return
    }
    if (hit.box && hit.note) {
      // 点击备注徽标：直接打开节点属性面板
      useStore.getState().requestMetaEdit(hit.box.topic.id)
      return
    }
    if (hit.box && hit.task) {
      // 点击任务勾选框：切换完成状态
      const cur = hit.box.topic.task
      useStore.getState().setTopicTask(hit.box.topic.id, cur?.done ? { done: false } : { done: true })
      selectTopic(hit.box.topic.id)
      return
    }
    if (hit.box) {
      // Ctrl/Cmd + 点击：切换该节点是否加入多选，不触发拖拽或清空已有选区
      if (e.ctrlKey || e.metaKey) {
        useStore.getState().toggleTopicSelection(hit.box.topic.id)
        return
      }
      const rootTopic = sheetRef.current.root
      const multiHit = selectedIds.length > 1 && selectedIds.includes(hit.box.topic.id)
      if (!multiHit) selectTopic(hit.box.topic.id)
      const baseIds = multiHit ? selectedIds : [hit.box.topic.id]
      const selTopics = baseIds
        .map((id) => findTopic(rootTopic, id))
        .filter((t): t is Topic => !!t)
      const topTopics = selTopics.filter(
        (t) => t.id !== rootTopic.id && !selTopics.some((o) => o !== t && isDescendant(o, t.id)),
      )
      const excludeIds = new Set<string>()
      const collect = (t: Topic) => {
        excludeIds.add(t.id)
        t.children.forEach(collect)
      }
      topTopics.forEach(collect)
      const canvas = canvasRef.current
      const rect = canvas?.getBoundingClientRect()
      const t = transformRef.current
      const startWX = rect ? (e.clientX - rect.left - t.x) / t.k : 0
      const startWY = rect ? (e.clientY - rect.top - t.y) / t.k : 0
      dragRef.current = {
        kind: 'node',
        id: hit.box.topic.id,
        ids: topTopics.map((t) => t.id),
        excludeIds,
        primaryBox: { x: hit.box.x, y: hit.box.y, w: hit.box.w, h: hit.box.h },
        keepSelection: multiHit,
        snapEnabled: true,
        gridSnap: true,
        startX: e.clientX,
        startY: e.clientY,
        startWX,
        startWY,
        dx: 0,
        dy: 0,
        moved: false,
        lastX: e.clientX,
        lastY: e.clientY,
      }
      return
    }
    const t = transformRef.current
    if (e.shiftKey) {
      const canvas = canvasRef.current
      const rect = canvas?.getBoundingClientRect()
      const startWX = rect ? (e.clientX - rect.left - t.x) / t.k : 0
      const startWY = rect ? (e.clientY - rect.top - t.y) / t.k : 0
      dragRef.current = { kind: 'marquee', startX: e.clientX, startY: e.clientY, startWX, startWY, moved: false }
      return
    }
    dragRef.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, origX: t.x, origY: t.y, moved: false }
  }

  // 根据指针在目标节点内的相对位置判断落点：边缘=之前/之后（同级排序），中间=作为子节点
  const dropPositionAt = (clientX: number, clientY: number, box: NodeBox): DropPosition => {
    if (box.depth === 0) return 'child'
    const canvas = canvasRef.current
    if (!canvas) return 'child'
    const rect = canvas.getBoundingClientRect()
    const t = transformRef.current
    const wx = (clientX - rect.left - t.x) / t.k
    const wy = (clientY - rect.top - t.y) / t.k
    if (layoutRef.current.mode === 'org' || (layoutRef.current.mode === 'timeline' && box.depth === 1)) {
      const rx = (wx - box.x) / Math.max(1, box.w)
      if (rx < 0.3) return 'before'
      if (rx > 0.7) return 'after'
      return 'child'
    }
    const ry = (wy - box.y) / Math.max(1, box.h)
    if (ry < 0.3) return 'before'
    if (ry > 0.7) return 'after'
    return 'child'
  }

  const updateNoteHover = (e: ReactMouseEvent) => {
    const rect = wrapRef.current?.getBoundingClientRect()
    if (!rect) return
    const hit = hitTest(e.clientX, e.clientY)
    if (hit.box && hit.note && hit.box.topic.note) {
      const x = Math.max(8, Math.min(e.clientX - rect.left + 14, rect.width - 288))
      const y = Math.max(8, Math.min(e.clientY - rect.top + 14, rect.height - 140))
      setNoteHover({ x, y, title: hit.box.topic.title, note: hit.box.topic.note })
    } else if (noteHover) {
      setNoteHover(null)
    }
  }

  const onMouseMove = (e: ReactMouseEvent) => {
    const d = dragRef.current
    if (!d) {
      updateNoteHover(e)
      const canvas = canvasRef.current
      if (canvas) {
        const h = hitTest(e.clientX, e.clientY)
        canvas.style.cursor = h.resize ? 'ew-resize' : h.image ? 'zoom-in' : ''
        const nextHint = h.resize ? h.resize.topic.id : null
        if (nextHint !== resizeHintId) setResizeHintId(nextHint)
      }
      return
    }
    if (noteHover) setNoteHover(null)
    if (d.kind === 'resize') {
      const t = transformRef.current
      const nextW = Math.max(60, Math.min(900, d.startW + (e.clientX - d.startX) / t.k))
      if (!d.moved && Math.abs(nextW - d.startW) < 2) return
      d.moved = true
      d.lastW = nextW
      setLiveResize({ id: d.id, w: nextW })
      return
    }
    if (d.kind === 'pan') {
      const dx = e.clientX - d.startX
      const dy = e.clientY - d.startY
      if (!d.moved && Math.hypot(dx, dy) < 4) return
      if (!d.moved) {
        d.moved = true
        setPanning(true)
      }
      setTransform((t) => ({ ...t, x: d.origX + dx, y: d.origY + dy }))
      return
    }
    if (d.kind === 'marquee') {
      if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return
      d.moved = true
      const rect = canvasRef.current?.getBoundingClientRect()
      if (!rect) return
      const x1 = Math.min(d.startX, e.clientX) - rect.left
      const y1 = Math.min(d.startY, e.clientY) - rect.top
      setMarquee({ x: x1, y: y1, w: Math.abs(e.clientX - d.startX), h: Math.abs(e.clientY - d.startY) })
      return
    }
    // 拖拽节点：节点及下级子树跟随鼠标实时移动；按住 Alt 临时关闭吸附
    d.lastX = e.clientX
    d.lastY = e.clientY
    d.snapEnabled = !e.altKey
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 6) return
    d.moved = true
    setDragId(d.id)
    updateNodeDragPreview(d)
    if (!d.keepSelection && d.ids.length === 1 && d.ids[0] === d.id) updateDropTarget(e.clientX, e.clientY, d)
    else {
      dropRef.current = null
      setDropTargetId(null)
      setDropPos('child')
    }
    ensureAutoPan()
  }

  const finishDrag = (e: ReactMouseEvent | null) => {
    stopAutoPan()
    const d = dragRef.current
    dragRef.current = null
    setFreeDrag(null)
    setSnapGuides(null)
    if (!d) return
    if (d.kind === 'pan') {
      setPanning(false)
      return
    }
    if (d.kind === 'marquee') {
      setMarquee(null)
      if (!e || !d.moved) return
      const rect = canvasRef.current?.getBoundingClientRect()
      if (!rect) return
      const t = transformRef.current
      const endWX = (e.clientX - rect.left - t.x) / t.k
      const endWY = (e.clientY - rect.top - t.y) / t.k
      const x1 = Math.min(d.startWX, endWX)
      const x2 = Math.max(d.startWX, endWX)
      const y1 = Math.min(d.startWY, endWY)
      const y2 = Math.max(d.startWY, endWY)
      const ids = layoutRef.current.boxes
        .filter((b) => b.x < x2 && b.x + b.w > x1 && b.y < y2 && b.y + b.h > y1)
        .map((b) => b.topic.id)
      if (ids.length) useStore.getState().selectTopics(ids)
      return
    }
    if (d.kind === 'resize') {
      const canvas = canvasRef.current
      if (canvas) canvas.style.cursor = ''
      setLiveResize(null)
      if (d.moved) setTopicWidth(d.id, d.lastW)
      return
    }
    const drop = dropRef.current
    dropRef.current = null
    setDragId(null)
    setDropTargetId(null)
    setDropPos('child')
    if (!d.moved) {
      if (d.keepSelection) selectTopic(d.id)
      return
    }
    if (!e) return
    if (d.ids.length === 1 && !d.keepSelection && d.ids[0] === d.id) {
      // 优先使用拖动过程中已确认的落点；若没有则按松开位置重新宽松判定
      const target = drop || findDropTarget(e.clientX, e.clientY, d)
      if (target) {
        moveTopicTo(d.id, target.id, target.pos)
        return
      }
    }
    // 没有落在其他节点上：自由摆放到画板当前位置（下级通过布局累计偏移一起跟随）
    if (d.ids.length && (Math.abs(d.dx) >= 0.5 || Math.abs(d.dy) >= 0.5)) {
      moveTopicsOffset(d.ids, d.dx, d.dy)
    }
  }

  const beginInlineEdit = (topic: Topic) => {
    const next = { id: topic.id, text: topic.title }
    editingRef.current = next
    setEditing(next)
    selectTopic(topic.id)
  }

  // 工具栏「编辑」/ F2 触发的内联编辑
  useEffect(() => {
    if (!editRequest) return
    if (lastEditReqRef.current === editRequest.nonce) return
    lastEditReqRef.current = editRequest.nonce
    const t = findTopic(sheetRef.current.root, editRequest.id)
    if (t) beginInlineEdit(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editRequest])

  // 文档切换或节点被删除时退出编辑
  useEffect(() => {
    if (editing && !findTopic(sheet.root, editing.id)) {
      editingRef.current = null
      setEditing(null)
    }
  }, [sheet.root, editing])

  const finishEdit = (save: boolean) => {
    const ed = editingRef.current
    if (!ed) return
    editingRef.current = null
    setEditing(null)
    if (!save) return
    const text = ed.text.trim()
    if (!text) return
    const t = findTopic(sheetRef.current.root, ed.id)
    if (t && t.title !== text) renameTopic(ed.id, text)
  }

  const beginProgressEdit = (box: NodeBox) => {
    const r = taskProgressTextRect(box)
    const task = box.topic.task
    if (!r || !task) return
    const t = transformRef.current
    const cur = typeof task.progress === 'number' ? task.progress : task.done ? 100 : 0
    setProgressEdit({
      id: box.topic.id,
      text: String(cur),
      sx: (r.x + r.w / 2) * t.k + t.x,
      sy: (r.y + r.h / 2) * t.k + t.y,
    })
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLInputElement>('.progress-input')
      el?.focus()
      el?.select()
    })
  }

  const commitProgressEdit = () => {
    const cur = progressEditRef.current
    if (!cur) return
    progressEditRef.current = null
    setProgressEdit(null)
    const raw = cur.text.trim().replace(/%$/, '')
    if (!raw) return
    const n = Number(raw)
    if (!Number.isFinite(n)) return
    const v = Math.max(0, Math.min(100, Math.round(n)))
    const topic = findTopic(sheetRef.current.root, cur.id)
    if (!topic?.task) return
    const prev = typeof topic.task.progress === 'number' ? topic.task.progress : topic.task.done ? 100 : 0
    if (prev !== v) useStore.getState().setTopicTask(cur.id, { progress: v })
  }

  const onDoubleClick = (e: ReactMouseEvent) => {
    const hit = hitTest(e.clientX, e.clientY)
    if (hit.resize) {
      // 双击手柄：恢复按内容自动的宽度
      setLiveResize(null)
      setTopicWidth(hit.resize.topic.id, null)
      return
    }
    // 双击概要标签：直接编辑概要文字
    const sum = hitSummaryLabel(e.clientX, e.clientY)
    if (sum) {
      openLabelEdit('summary', sum.topicId, { x: sum.lx, y: sum.ly })
      return
    }
    if (hit.box) {
      // 双击任务进度百分比：直接输入 0~100 的数值
      if (hit.box.topic.task) {
        const pr = taskProgressTextRect(hit.box)
        const canvas = canvasRef.current
        if (pr && canvas) {
          const rect = canvas.getBoundingClientRect()
          const t = transformRef.current
          const wx = (e.clientX - rect.left - t.x) / t.k
          const wy = (e.clientY - rect.top - t.y) / t.k
          if (wx >= pr.x - 3 && wx <= pr.x + pr.w + 3 && wy >= pr.y - 3 && wy <= pr.y + pr.h + 3) {
            beginProgressEdit(hit.box)
            return
          }
        }
      }
      if (hit.link && hit.box.topic.href) {
        void window.api.openUrl(hit.box.topic.href)
        return
      }
      if (hit.note && hit.box.topic.note) {
        useStore.getState().requestMetaEdit(hit.box.topic.id)
        return
      }
      if (hit.image && hit.box.topic.image?.src) {
        setImagePreview({
          topicId: hit.box.topic.id,
          title: hit.box.topic.title,
          src: hit.box.topic.image.src,
        })
        return
      }
      beginInlineEdit(hit.box.topic)
      return
    }
    const rel = hitRelationship(e.clientX, e.clientY)
    if (rel) {
      setRelEdit(rel)
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLInputElement>('.rel-label-input')
        el?.focus()
        el?.select()
      })
      return
    }
    // 双击空白处：在中心主题下新建子节点并进入编辑
    const id = useStore.getState().addChild(sheetRef.current.root.id, t('新主题', 'New Topic'))
    if (id) {
      useStore.getState().requestEdit(id)
    }
  }

  const onContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault()
    const rect = wrapRef.current?.getBoundingClientRect()
    if (!rect) return
    const hit = hitTest(e.clientX, e.clientY)
    if (hit.box) {
      const st = useStore.getState()
      const inMulti = (st.selectedIds?.length || 0) > 1 && st.selectedIds.includes(hit.box.topic.id)
      // 右键多选中的某个节点时保留多选，便于批量删除/复制
      if (!inMulti) selectTopic(hit.box.topic.id)
    }
    const canvasRect = canvasRef.current?.getBoundingClientRect()
    const t = transformRef.current
    setCtxMenu({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      topicId: hit.box ? hit.box.topic.id : null,
      wx: canvasRect ? (e.clientX - canvasRect.left - t.x) / t.k : 0,
      wy: canvasRect ? (e.clientY - canvasRect.top - t.y) / t.k : 0,
    })
  }

  // 菜单弹出后按实际尺寸回收到可视区域内，避免靠右下角的节点菜单被裁掉
  useLayoutEffect(() => {
    const el = ctxMenuRef.current
    const wrap = wrapRef.current
    if (!ctxMenu || !el || !wrap) return
    const wr = wrap.getBoundingClientRect()
    const mr = el.getBoundingClientRect()
    const margin = 8
    let x = ctxMenu.x
    let y = ctxMenu.y
    const overRight = mr.right - (wr.right - margin)
    const overBottom = mr.bottom - (wr.bottom - margin)
    const overLeft = wr.left + margin - mr.left
    const overTop = wr.top + margin - mr.top
    if (overRight > 0) x = Math.max(margin, x - overRight)
    if (overLeft > 0) x = Math.min(x + overLeft, Math.max(margin, wr.width - mr.width - margin))
    if (overBottom > 0) y = Math.max(margin, y - overBottom)
    if (overTop > 0) y = Math.min(y + overTop, Math.max(margin, wr.height - mr.height - margin))
    if (Math.abs(x - ctxMenu.x) > 0.5 || Math.abs(y - ctxMenu.y) > 0.5) setCtxMenu({ ...ctxMenu, x, y })
  }, [ctxMenu])

  const zoomBy = (factor: number) => {
    const t = transformRef.current
    const k = Math.max(0.15, Math.min(4, t.k * factor))
    setTransform({
      k,
      x: size.w / 2 - ((size.w / 2 - t.x) * k) / t.k,
      y: size.h / 2 - ((size.h / 2 - t.y) * k) / t.k,
    })
  }

  const handleExportPng = () => {
    const dataUrl = renderToPngDataUrl(layout, palette, sheet)
    exportPng(dataUrl)
  }

  const runExport = async (kind: ExportKind) => {
    setExportOpen(false)
    const state = useStore.getState()
    const res = await exportDoc(kind, state.doc, palette, state.fileLabel)
    if (!res.ok && !res.canceled) window.alert(res.error || t('导出失败', 'Export failed'))
  }

  const doReplaceCurrent = () => {
    const q = searchTerm.trim()
    if (!q) return
    const target = matches[activeIdx]?.id || matches[0]?.id
    if (!target) return
    useStore.getState().replaceText(q, replaceWith, target)
  }

  const doReplaceAll = () => {
    const q = searchTerm.trim()
    if (!q) return
    useStore.getState().replaceText(q, replaceWith, null)
  }

  const commitRelEdit = () => {
    const cur = relEditRef.current
    if (!cur) return
    relEditRef.current = null
    setRelEdit(null)
    useStore.getState().updateRelationship(cur.id, cur.text)
  }

  /** 打开概要 / 外框标题编辑框（可指定锚点，默认定位在节点上方） */
  const openLabelEdit = (kind: 'summary' | 'boundary', topicId: string, anchor?: { x: number; y: number }) => {
    const curSheet = sheetRef.current
    let item =
      kind === 'summary'
        ? curSheet.summaries?.find((s) => groupRootIds(s).includes(topicId))
        : curSheet.boundaries?.find((b) => groupRootIds(b).includes(topicId))
    if (!item) {
      // 刚添加的概要 / 外框可能还没随渲染同步到 sheetRef，回退到最新 store 状态
      const latest = getActiveSheet(useStore.getState().doc)
      item =
        kind === 'summary'
          ? latest.summaries?.find((s) => groupRootIds(s).includes(topicId))
          : latest.boundaries?.find((b) => groupRootIds(b).includes(topicId))
    }
    if (!item) return
    const box = layoutRef.current.boxes.find((b) => b.topic.id === topicId)
    const t = transformRef.current
    const ax = anchor?.x ?? (box ? box.x + box.w / 2 : 0)
    const ay = anchor?.y ?? (box ? box.y - 32 : 0)
    const sx = box || anchor ? ax * t.k + t.x - 70 : 48
    const sy = box || anchor ? ay * t.k + t.y : 48
    setLabelEdit({ kind, id: item.id, text: item.title || '', sx: Math.max(8, sx), sy: Math.max(8, sy) })
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.rel-label-input')?.focus())
  }

  const commitLabelEdit = () => {
    const cur = labelEditRef.current
    if (!cur) return
    labelEditRef.current = null
    setLabelEdit(null)
    if (cur.kind === 'summary') useStore.getState().setSummaryTitle(cur.id, cur.text)
    else useStore.getState().setBoundaryTitle(cur.id, cur.text)
  }

  const editingBox = editing ? layout.boxes.find((b) => b.topic.id === editing.id) : undefined
  const ctxTopic = ctxMenu?.topicId ? findTopic(sheet.root, ctxMenu.topicId) : null
  const isRootTopic = !!ctxTopic && ctxTopic.id === sheet.root.id
  const hasBoundary = !!ctxTopic && !!sheet.boundaries?.some((b) => groupRootIds(b).includes(ctxTopic.id))
  /** 多选时右键任一选中节点，外框 / 概要用全部选中节点；否则仅当前节点 */
  const groupTargets = ctxTopic
    ? selectedIds.length > 1 && selectedIds.includes(ctxTopic.id)
      ? [ctxTopic.id, ...selectedIds.filter((id) => id !== ctxTopic.id)]
      : [ctxTopic.id]
    : []
  const hasSummary = !!ctxTopic && !!sheet.summaries?.some((s) => groupRootIds(s).includes(ctxTopic.id))
  const hasOffset = !!ctxTopic && ((ctxTopic.offsetX || 0) !== 0 || (ctxTopic.offsetY || 0) !== 0)

  const closeMenu = () => setCtxMenu(null)
  const menuNewChild = (id: string) => {
    closeMenu()
    const newId = useStore.getState().addChild(id, t('新主题', 'New Topic'))
    if (newId) useStore.getState().requestEdit(newId)
  }
  const menuNewSibling = (id: string) => {
    closeMenu()
    const newId = useStore.getState().addSibling(id, t('新主题', 'New Topic'))
    if (newId) useStore.getState().requestEdit(newId)
  }
  const menuNewCenter = () => {
    const cm = ctxMenu
    closeMenu()
    // 点击处大致作为新中心主题的中心，扣掉中心主题默认尺寸的一半
    const x = cm ? cm.wx - 50 : layoutRef.current.minX + layoutRef.current.width + 60
    const y = cm ? cm.wy - 20 : layoutRef.current.minY
    const newId = useStore.getState().addCenterTopic(x, y, t('中心主题', 'Central Topic'))
    if (newId) useStore.getState().requestEdit(newId)
  }
  const menuDelete = (id: string) => {
    closeMenu()
    const st = useStore.getState()
    const curSheet = getActiveSheet(st.doc)
    if (id === curSheet.root.id) return
    const topic = findTopic(curSheet.root, id)
    if (!topic) return
    const multi = (st.selectedIds?.length || 0) > 1 && st.selectedIds!.includes(id)
    const ids = (multi ? st.selectedIds! : [id]).filter((x) => x !== curSheet.root.id)
    if (!ids.length) return
    const targetSet = new Set(ids)
    let topCount = 0
    let total = 0
    const walk = (node: Topic) => {
      for (const c of node.children) {
        if (targetSet.has(c.id)) {
          topCount++
          const collect = (x: Topic) => {
            total++
            x.children.forEach(collect)
          }
          collect(c)
        } else walk(c)
      }
    }
    walk(curSheet.root)
    const children = total - topCount
    if (children > 0) {
      const msg =
        topCount > 1
          ? t(
              `删除选中的 ${topCount} 个节点及其 ${children} 个子节点？可通过撤销恢复。`,
              `Delete ${topCount} selected topics and their ${children} subtopics? You can undo this.`,
            )
          : t(
              `删除「${topic.title}」及其 ${children} 个子节点？可通过撤销恢复。`,
              `Delete "${topic.title}" and its ${children} subtopics? You can undo this.`,
            )
      if (!window.confirm(msg)) return
    }
    st.deleteTopics(ids)
  }

  return (
    <div className="map-canvas-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className={`${panning ? 'dragging' : ''}${dragId ? ' node-dragging' : ''}${relationFrom ? ' linking' : ''}`}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={(e) => finishDrag(e)}
        onMouseLeave={() => {
          finishDrag(null)
          setNoteHover(null)
        }}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
      />

      {marquee && (
        <div
          className="marquee-box"
          style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
        />
      )}

      {minimapOpen && (
        <canvas
          ref={miniRef}
          className="minimap"
          width={MINIMAP_W}
          height={MINIMAP_H}
          onMouseDown={(e) => {
            e.stopPropagation()
            centerMinimap(e)
          }}
          onMouseMove={(e) => {
            if (e.buttons === 1) centerMinimap(e)
          }}
          title={t('缩略图：点击或拖动快速定位画布', 'Minimap: click or drag to navigate the canvas')}
        />
      )}

      {outlineOpen && <OutlinePanel onClose={() => setOutlineOpen(false)} />}

      {editing && editingBox && (
        <textarea
          className="inline-editor"
          autoFocus
          spellCheck={false}
          value={editing.text}
          style={{
            left: editingBox.x * transform.k + transform.x,
            top: editingBox.y * transform.k + transform.y,
            width: Math.max(110, editingBox.w * transform.k),
            height: Math.max(editingBox.h * transform.k, editingBox.fontSize * transform.k * 1.6 + 12),
            fontSize: Math.max(11, editingBox.fontSize * transform.k),
            fontWeight: editingBox.bold ? 600 : 400,
            fontStyle: editingBox.italic ? 'italic' : 'normal',
            color: palette.nodeText,
            background: palette.nodeBg,
            borderColor: palette.selection,
            lineHeight: `${Math.round(editingBox.lineHeight * transform.k)}px`,
            paddingTop: Math.max(3, editingBox.padY * transform.k),
            paddingBottom: Math.max(3, editingBox.padY * transform.k),
            paddingLeft: Math.max(6, editingBox.padX * transform.k),
            paddingRight: Math.max(6, editingBox.padX * transform.k),
          }}
          onFocus={(e) => {
            const el = e.currentTarget
            el.select()
            el.style.height = 'auto'
            el.style.height = `${Math.min(Math.max(el.scrollHeight, editingBox.h * transform.k), size.h * 0.6)}px`
          }}
          onChange={(e) => {
            const next = { id: editing.id, text: e.target.value }
            editingRef.current = next
            setEditing(next)
            const el = e.currentTarget
            el.style.height = 'auto'
            el.style.height = `${Math.min(Math.max(el.scrollHeight, editingBox.h * transform.k), size.h * 0.6)}px`
          }}
          onBlur={() => finishEdit(true)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              finishEdit(true)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              finishEdit(false)
            }
          }}
        />
      )}

      {relEdit && (
        <input
          className="rel-label-input"
          style={{ left: relEdit.sx, top: relEdit.sy }}
          value={relEdit.text}
          placeholder={t('关系说明（回车确认）', 'Relationship label (Enter to confirm)')}
          spellCheck={false}
          onChange={(e) => setRelEdit({ ...relEdit, text: e.target.value })}
          onBlur={commitRelEdit}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') {
              e.preventDefault()
              commitRelEdit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              relEditRef.current = null
              setRelEdit(null)
            }
          }}
        />
      )}

      {labelEdit && (
        <input
          className="rel-label-input"
          style={{ left: labelEdit.sx, top: labelEdit.sy }}
          value={labelEdit.text}
          placeholder={
            labelEdit.kind === 'summary'
              ? t('概要文字（回车确认，留空恢复默认）', 'Summary text (Enter to confirm, leave empty for default)')
              : t('外框标题（回车确认，留空不显示）', 'Boundary title (Enter to confirm, leave empty to hide)')
          }
          spellCheck={false}
          onChange={(e) => setLabelEdit({ ...labelEdit, text: e.target.value })}
          onBlur={commitLabelEdit}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') {
              e.preventDefault()
              commitLabelEdit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              labelEditRef.current = null
              setLabelEdit(null)
            }
          }}
        />
      )}

      {progressEdit && (
        <input
          className="rel-label-input progress-input"
          style={{ left: progressEdit.sx, top: progressEdit.sy, width: 62 }}
          value={progressEdit.text}
          inputMode="numeric"
          placeholder="0-100"
          spellCheck={false}
          onChange={(e) => setProgressEdit({ ...progressEdit, text: e.target.value.replace(/[^\d]/g, '').slice(0, 3) })}
          onBlur={commitProgressEdit}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') {
              e.preventDefault()
              commitProgressEdit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              progressEditRef.current = null
              setProgressEdit(null)
            }
          }}
        />
      )}

      {relationFrom && (
        <div className="link-mode-tip">
          {t('点击目标节点创建关系线 · 点击空白或按 Esc 取消', 'Click a target topic to create the relationship · Click blank area or press Esc to cancel')}
        </div>
      )}

      {noteHover && (
        <div className="note-tooltip" style={{ left: noteHover.x, top: noteHover.y }}>
          <div className="note-tooltip-title">{noteHover.title || t('未命名主题', 'Untitled topic')}</div>
          <div
            className="note-tooltip-body note-preview"
            dangerouslySetInnerHTML={{ __html: renderNoteHtml(noteHover.note) }}
          />
          <div className="note-tooltip-hint">{t('点击 ≡ 徽标即可编辑备注', 'Click the ≡ badge to edit the note')}</div>
        </div>
      )}

      {findOpen && (
        <div className="find-bar" role="search">
          <div className="find-row">
            <Icon name="search" size={14} />
            <input
              ref={findInputRef}
              type="text"
              value={query}
              placeholder={t(
                '查找节点（标题 / 备注 / 标签 / 链接）…',
                'Find topics (title / note / label / link)…',
              )}
              spellCheck={false}
              onChange={(e) => {
                // 输入阶段只更新草稿，不触发定位/展开；清空已提交的搜索结果
                setQuery(e.target.value)
                setSearchTerm('')
                setActiveIdx(0)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (searchTerm && searchTerm === query.trim()) {
                    goToMatch(e.shiftKey ? activeIdx - 1 : activeIdx + 1)
                  } else {
                    runSearch()
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  closeFind()
                }
              }}
            />
            <button
              className="replace-btn find-search-btn"
              onClick={runSearch}
              disabled={!query.trim()}
              title={t('搜索（Enter）', 'Search (Enter)')}
            >
              {t('搜索', 'Search')}
            </button>
            <span className="find-count">
              {searchTerm
                ? matches.length
                  ? `${Math.min(activeIdx, matches.length - 1) + 1}/${matches.length}`
                  : t('无匹配', 'No matches')
                : ''}
            </span>
            <button
              className="find-nav"
              onClick={() => goToMatch(activeIdx - 1)}
              disabled={matches.length === 0}
              title={t('上一个（Shift+Enter）', 'Previous (Shift+Enter)')}
            >
              <Icon name="chevronUp" size={13} />
            </button>
            <button
              className="find-nav"
              onClick={() => goToMatch(activeIdx + 1)}
              disabled={matches.length === 0}
              title={t('下一个（Enter）', 'Next (Enter)')}
            >
              <Icon name="chevronDown" size={13} />
            </button>
            <button
              className={`find-nav${replaceOpen ? ' on' : ''}`}
              onClick={() => {
                setReplaceOpen((v) => !v)
                if (!replaceOpen) {
                  requestAnimationFrame(() => replaceInputRef.current?.focus())
                }
              }}
              title={t('查找与替换', 'Find and replace')}
            >
              {t('替换', 'Replace')}
            </button>
            <button className="find-nav" onClick={closeFind} title={t('关闭搜索（Esc）', 'Close search (Esc)')}>
              <Icon name="close" size={13} />
            </button>
          </div>
          {replaceOpen && (
            <div className="find-row replace-row">
              <input
                ref={replaceInputRef}
                type="text"
                value={replaceWith}
                placeholder={t('替换为…', 'Replace with…')}
                spellCheck={false}
                onChange={(e) => setReplaceWith(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    doReplaceCurrent()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    setReplaceOpen(false)
                  }
                }}
              />
              <button
                className="replace-btn"
                onClick={doReplaceCurrent}
                disabled={matches.length === 0}
                title={t('替换当前命中项', 'Replace current match')}
              >
                {t('替换', 'Replace')}
              </button>
              <button
                className="replace-btn"
                onClick={doReplaceAll}
                disabled={matches.length === 0}
                title={t('替换全部命中项', 'Replace all matches')}
              >
                {t('全部替换', 'Replace all')}
              </button>
            </div>
          )}
        </div>
      )}

      {ctxMenu && (
        <div
          className="context-menu"
          ref={ctxMenuRef}
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {ctxTopic ? (
            <>
              <div className="ctx-title" title={ctxTopic.title}>
                {ctxTopic.title || t('未命名主题', 'Untitled topic')}
              </div>
              <button className="ctx-item" onClick={() => menuNewChild(ctxTopic.id)}>
                <span>{t('添加子节点', 'Add child topic')}</span>
                <kbd>Tab</kbd>
              </button>
              <button className="ctx-item" disabled={isRootTopic} onClick={() => menuNewSibling(ctxTopic.id)}>
                <span>{t('添加同级节点', 'Add sibling topic')}</span>
                <kbd>Enter</kbd>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  closeMenu()
                  useStore.getState().requestEdit(ctxTopic.id)
                }}
              >
                <span>{t('编辑节点', 'Edit topic')}</span>
                <kbd>F2</kbd>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  closeMenu()
                  useStore.getState().requestMetaEdit(ctxTopic.id)
                }}
              >
                <span>{t('备注 / 链接 / 标签…', 'Note / Link / Labels…')}</span>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  const image = ctxTopic.image
                  closeMenu()
                  if (image) {
                    setImagePreview({ topicId: ctxTopic.id, title: ctxTopic.title, src: image.src })
                  } else {
                    void useStore.getState().insertImageFromDialog(ctxTopic.id)
                  }
                }}
              >
                <span>{ctxTopic.image ? t('图片编辑', 'Image editor') : t('插入图片…', 'Insert image…')}</span>
              </button>
              {ctxTopic.href && (
                <button
                  className="ctx-item"
                  onClick={() => {
                    closeMenu()
                    void window.api.openUrl(ctxTopic.href!)
                  }}
                >
                  <span>{t('打开链接', 'Open link')}</span>
                </button>
              )}
              <div className="ctx-sep" />
              <button
                className="ctx-item"
                onClick={() => {
                  closeMenu()
                  useStore.getState().copySelected()
                }}
              >
                <span>{t('复制', 'Copy')}</span>
                <kbd>{shortcutLabel('Ctrl+C')}</kbd>
              </button>
              <button
                className="ctx-item"
                disabled={isRootTopic}
                onClick={() => {
                  closeMenu()
                  useStore.getState().cutSelected()
                }}
              >
                <span>{t('剪切', 'Cut')}</span>
                <kbd>{shortcutLabel('Ctrl+X')}</kbd>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  closeMenu()
                  void useStore.getState().pasteClipboard()
                }}
              >
                <span>{t('粘贴为子节点', 'Paste as child topic')}</span>
                <kbd>{shortcutLabel('Ctrl+V')}</kbd>
              </button>
              <button className="ctx-item danger" disabled={isRootTopic} onClick={() => menuDelete(ctxTopic.id)}>
                <span>{t('删除', 'Delete')}</span>
                <kbd>Delete</kbd>
              </button>
              <div className="ctx-sep" />
              <button
                className="ctx-item"
                disabled={ctxTopic.children.length === 0}
                onClick={() => {
                  closeMenu()
                  useStore.getState().toggleCollapse(ctxTopic.id)
                }}
              >
                <span>{ctxTopic.collapsed ? t('展开子节点', 'Expand subtopics') : t('折叠子节点', 'Collapse subtopics')}</span>
              </button>
              <div className="ctx-levels">
                <span>{t('展开到', 'Expand to')}</span>
                {[1, 2, 3, 4, 5, 6].map((lv) => (
                  <button
                    key={lv}
                    disabled={ctxTopic.children.length === 0}
                    onClick={() => {
                      closeMenu()
                      useStore.getState().expandToLevel(ctxTopic.id, lv)
                    }}
                    title={t(`展开到 ${lv} 级`, `Expand to level ${lv}`)}
                  >
                    {lv}
                  </button>
                ))}
              </div>
              <div className="ctx-sep" />
              <button
                className="ctx-item"
                disabled={isRootTopic}
                onClick={() => {
                  closeMenu()
                  setRelationFrom(ctxTopic.id)
                }}
              >
                <span>{t('添加关系线（指向目标节点）', 'Add relationship (then pick target)')}</span>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  closeMenu()
                  if (hasBoundary) useStore.getState().removeBoundaryByTopic(ctxTopic.id)
                  else useStore.getState().addBoundary(groupTargets)
                }}
              >
                <span>
                  {hasBoundary
                    ? t('移除外框', 'Remove boundary')
                    : groupTargets.length > 1
                      ? t(
                          `添加外框（分组 ${groupTargets.length} 个节点）`,
                          `Add boundary (group ${groupTargets.length} topics)`,
                        )
                      : t('添加外框（分组）', 'Add boundary (group)')}
                </span>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  closeMenu()
                  if (hasSummary) useStore.getState().removeSummaryByTopic(ctxTopic.id)
                  else {
                    useStore.getState().addSummary(groupTargets, '')
                    // 添加后直接进入文字编辑，不用再右键一次
                    setTimeout(() => openLabelEdit('summary', ctxTopic.id), 0)
                  }
                }}
              >
                <span>
                  {hasSummary
                    ? t('移除概要', 'Remove summary')
                    : groupTargets.length > 1
                      ? t(`添加概要（${groupTargets.length} 个节点）`, `Add summary (${groupTargets.length} topics)`)
                      : t('添加概要', 'Add summary')}
                </span>
              </button>
              {hasSummary && (
                <button
                  className="ctx-item"
                  onClick={() => {
                    closeMenu()
                    openLabelEdit('summary', ctxTopic.id)
                  }}
                >
                  <span>{t('编辑概要文字…', 'Edit summary text…')}</span>
                </button>
              )}
              {hasBoundary && (
                <button
                  className="ctx-item"
                  onClick={() => {
                    closeMenu()
                    openLabelEdit('boundary', ctxTopic.id)
                  }}
                >
                  <span>{t('编辑外框标题…', 'Edit boundary title…')}</span>
                </button>
              )}
              {hasOffset && (
                <button
                  className="ctx-item"
                  onClick={() => {
                    closeMenu()
                    useStore.getState().resetTopicOffset(ctxTopic.id)
                  }}
                >
                  <span>{t('重置节点位置', 'Reset topic position')}</span>
                </button>
              )}
            </>
          ) : (
            <>
              <button className="ctx-item" onClick={menuNewCenter}>
                <span>{t('新建中心主题', 'New central topic')}</span>
              </button>
              <button className="ctx-item" onClick={() => menuNewChild(sheet.root.id)}>
                <span>{t('在中心主题下新建节点', 'New topic under central topic')}</span>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  closeMenu()
                  void useStore.getState().pasteClipboard()
                }}
              >
                <span>{t('粘贴', 'Paste')}</span>
                <kbd>{shortcutLabel('Ctrl+V')}</kbd>
              </button>
              <div className="ctx-sep" />
              <button
                className="ctx-item"
                onClick={() => {
                  closeMenu()
                  useStore.getState().expandAll()
                }}
              >
                <span>{t('全部展开', 'Expand all')}</span>
                <kbd>{shortcutLabel('Ctrl+Shift+E')}</kbd>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  closeMenu()
                  useStore.getState().collapseAll()
                }}
              >
                <span>{t('全部折叠', 'Collapse all')}</span>
                <kbd>{shortcutLabel('Ctrl+Shift+C')}</kbd>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  closeMenu()
                  fit()
                }}
              >
                <span>{t('适应画布', 'Fit to canvas')}</span>
              </button>
            </>
          )}
        </div>
      )}

      <div className="canvas-bottom-right">
        <div className="canvas-controls">
          <button className="ctl" onClick={() => zoomBy(1 / 1.2)} title={t('缩小', 'Zoom out')}>
          <Icon name="zoomOut" />
        </button>
        <button className="ctl zoom-text" onClick={fit} title={t('适应画布', 'Fit to canvas')}>
          {Math.round(transform.k * 100)}%
        </button>
        <button className="ctl" onClick={() => zoomBy(1.2)} title={t('放大', 'Zoom in')}>
          <Icon name="zoomIn" />
        </button>
        <span className="ctl-divider" />
        <button className="ctl" onClick={fit} title={t('适应画布', 'Fit to canvas')}>
          <Icon name="fit" />
        </button>
        <div className="export-wrap" ref={exportRef}>
          <button
            className={`ctl${exportOpen ? ' on' : ''}`}
            onClick={() => setExportOpen((v) => !v)}
            title={t('导出为 PNG / SVG / PDF / Markdown / OPML', 'Export as PNG / SVG / PDF / Markdown / OPML')}
          >
            <Icon name="image" />
          </button>
          {exportOpen && (
            <div className="export-menu">
              <button onClick={() => { setExportOpen(false); handleExportPng() }}>{t('PNG 图片', 'PNG image')}</button>
              <button onClick={() => void runExport('svg')}>{t('SVG 矢量图', 'SVG vector')}</button>
              <button onClick={() => void runExport('pdf')}>{t('PDF 文档', 'PDF document')}</button>
              <div className="export-sep" />
              <button onClick={() => void runExport('md')}>{t('Markdown 大纲', 'Markdown outline')}</button>
              <button onClick={() => void runExport('opml')}>{t('OPML 大纲', 'OPML outline')}</button>
            </div>
          )}
        </div>
        <span className="ctl-divider" />
        <button
          className={`ctl ctl-text${wheelZoom ? ' on' : ''}`}
          onClick={() => setWheelZoom(!wheelZoom)}
          title={t('切换滚轮行为：平移 / 缩放', 'Toggle wheel behavior: pan / zoom')}
        >
          {wheelZoom ? t('滚轮缩放', 'Wheel zoom') : t('滚轮平移', 'Wheel pan')}
        </button>
        <span className="ctl-divider" />
        <button
          className="ctl ctl-text"
          onClick={() => resetAllOffsets()}
          title={t('恢复自动布局（清除所有手动拖动位置）', 'Restore auto layout (clear all manual drag positions)')}
        >
          {t('自动布局', 'Auto layout')}
        </button>
        <button
          className={`ctl ctl-text${minimapOpen ? ' on' : ''}`}
          onClick={() => setMinimapOpen((v) => !v)}
          title={t('显示/隐藏缩略图', 'Show/hide minimap')}
        >
          {t('缩略图', 'Minimap')}
        </button>
        <button
          className={`ctl ctl-text${outlineOpen ? ' on' : ''}`}
          onClick={() => setOutlineOpen((v) => !v)}
          title={t('大纲 / 任务视图', 'Outline / task view')}
        >
          {t('大纲', 'Outline')}
        </button>
        <button
          className={`ctl ctl-text${focusMode ? ' on' : ''}`}
          onClick={() => toggleFocusMode()}
          title={t('专注模式：隐藏界面元素，Esc 退出', 'Focus mode: hide UI elements, press Esc to exit')}
        >
          {t('专注', 'Focus')}
        </button>
        <span className="ctl-divider" />
        <button
          className="ctl"
          onClick={() => {
            setFindOpen(true)
            requestAnimationFrame(() => {
              findInputRef.current?.focus()
              findInputRef.current?.select()
            })
          }}
          title={t(`查找与替换（${shortcutLabel('Ctrl+F')}）`, `Find and replace (${shortcutLabel('Ctrl+F')})`)}
        >
          <Icon name="search" />
          </button>
        </div>

        <div className="map-hint">
          {t(
            `右键节点更多操作 · 悬停/点击 ≡ 查看备注 · 双击空白新建 · 拖动节点自由摆放 · Shift+拖动空白框选 · ${shortcutLabel('Ctrl+F')} 查找替换`,
            `Right-click topics for more actions · Hover/click ≡ to view notes · Double-click blank area to create · Drag topics to place freely · Shift+drag blank area to box-select · ${shortcutLabel('Ctrl+F')} find & replace`,
          )}
        </div>
      </div>

      {imagePreview && (
        <div
          className="image-lightbox-mask"
          role="dialog"
          aria-modal="true"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setImagePreview(null)
          }}
        >
          <div className="image-lightbox" onMouseDown={(e) => e.stopPropagation()}>
            <div className="image-lightbox-head">
              <span className="image-lightbox-title" title={imagePreview.title}>
                {imagePreview.title || t('节点图片', 'Topic image')}
              </span>
              <div className="image-lightbox-actions">
                <div className="image-lightbox-sizes">
                  {[
                    { label: t('小', 'S'), w: 120 },
                    { label: t('中', 'M'), w: 200 },
                    { label: t('大', 'L'), w: 300 },
                  ].map((preset) => {
                    const curImage = findTopic(sheet.root, imagePreview.topicId)?.image
                    return (
                      <button
                        key={preset.w}
                        type="button"
                        className={`meta-size-chip${Math.abs((curImage?.width || 0) - preset.w) <= 15 ? ' on' : ''}`}
                        onClick={() => {
                          const image = findTopic(getActiveSheet(useStore.getState().doc).root, imagePreview.topicId)?.image
                          if (!image?.src) return
                          const curW = image.width || 180
                          const curH = image.height || 120
                          const ratio = curW > 0 && curH > 0 ? curW / curH : 1.5
                          let width = Math.max(80, Math.min(360, preset.w))
                          let height = width / ratio
                          // 高度超限时按原始比例回算宽度，避免竖图被压成宽扁形
                          if (height > 320) {
                            height = 320
                            width = Math.max(48, height * ratio)
                          }
                          if (height < 48) {
                            height = 48
                            width = Math.max(48, height * ratio)
                          }
                          useStore.getState().setTopicImage(imagePreview.topicId, {
                            ...image,
                            width: Math.round(width),
                            height: Math.round(height),
                          })
                        }}
                      >
                        {preset.label}
                      </button>
                    )
                  })}
                </div>
                <button
                  className="link-btn"
                  onClick={async () => {
                    const ok = await useStore.getState().insertImageFromDialog(imagePreview.topicId)
                    if (ok) {
                      const updated = findTopic(getActiveSheet(useStore.getState().doc).root, imagePreview.topicId)
                      if (updated?.image?.src) {
                        setImagePreview({ topicId: updated.id, title: updated.title, src: updated.image.src })
                      }
                    }
                  }}
                >
                  {t('更换图片', 'Replace')}
                </button>
                <button
                  className="link-btn"
                  onClick={async () => {
                    const m = /^data:image\/([a-z0-9+.-]+);base64,(.+)$/i.exec(imagePreview.src)
                    if (!m) return
                    const rawExt = m[1].toLowerCase()
                    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt.replace(/[^a-z0-9]/g, '') || 'png'
                    const safeName = (imagePreview.title || 'image').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'image'
                    const res = await window.api.exportFile({
                      base64: m[2],
                      name: safeName,
                      ext,
                      filterLabel: t('图片文件', 'Image file'),
                    })
                    if (!res.ok && !res.canceled) window.alert(res.error || t('保存图片失败', 'Failed to save image'))
                  }}
                >
                  {t('另存为', 'Save as')}
                </button>
                <button
                  className="link-btn danger"
                  onClick={() => {
                    useStore.getState().setTopicImage(imagePreview.topicId, null)
                    setImagePreview(null)
                  }}
                >
                  {t('移除', 'Remove')}
                </button>
                <button className="meta-close" onClick={() => setImagePreview(null)} title={t('关闭（Esc）', 'Close (Esc)')}>
                  <Icon name="close" size={13} />
                </button>
              </div>
            </div>
            <div className="image-lightbox-body">
              <img src={imagePreview.src} alt={imagePreview.title || t('节点图片', 'Topic image')} />
            </div>
          </div>
        </div>
      )}

      {dragId && (
        <div className="drag-tip">
          {dropTargetId
            ? dropPos === 'child'
              ? t('松开：移动为该节点的子节点', 'Release: move as child of this topic')
              : dropPos === 'before'
                ? t('松开：移动到该节点之前', 'Release: move before this topic')
                : t('松开：移动到该节点之后', 'Release: move after this topic')
            : t(
                '拖到空白处自由摆放（下级跟随）· 拖到节点上调整层级/顺序',
                'Drop on blank area to place freely (subtopics follow) · Drop on a topic to change hierarchy/order',
              )}
        </div>
      )}
    </div>
  )
}
