import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import type { DropPosition, Topic } from '../types'
import { useStore } from '../store'
import { getActiveSheet, findTopic, isDescendant } from '../lib/tree'
import { THEMES } from '../lib/themes'
import { computeLayout, type NodeBox } from '../lib/layout'
import { drawScene, renderToPngDataUrl, togglePosition, TOGGLE_RADIUS } from '../lib/render'
import Icon from './Icons'

interface Transform {
  x: number
  y: number
  k: number
}

type DragState =
  | { kind: 'pan'; startX: number; startY: number; origX: number; origY: number; moved: boolean }
  | { kind: 'node'; id: string; startX: number; startY: number; moved: boolean }
  | null

export default function MindMap() {
  const doc = useStore((s) => s.doc)
  const selectedId = useStore((s) => s.selectedId)
  const theme = useStore((s) => s.theme)
  const viewNonce = useStore((s) => s.viewNonce)
  const focusNonce = useStore((s) => s.focusNonce)
  const editRequest = useStore((s) => s.editRequest)
  const selectTopic = useStore((s) => s.selectTopic)
  const toggleCollapse = useStore((s) => s.toggleCollapse)
  const moveTopicTo = useStore((s) => s.moveTopicTo)
  const exportPng = useStore((s) => s.exportPng)
  const renameTopic = useStore((s) => s.renameTopic)

  const sheet = getActiveSheet(doc)
  const palette = THEMES[theme]
  const layout = useMemo(() => computeLayout(sheet.root, sheet.structure), [sheet.root, sheet.structure])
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

  const [dragId, setDragId] = useState<string | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [dropPos, setDropPos] = useState<DropPosition>('child')
  const dropRef = useRef<{ id: string; pos: DropPosition } | null>(null)
  const [panning, setPanning] = useState(false)
  const dragRef = useRef<DragState>(null)
  const lastFitNonce = useRef<number | null>(null)
  const prevSelRef = useRef<{ nonce: number; id: string | null }>({ nonce: -1, id: null })
  const prevLayoutRef = useRef(layout)
  const lastFocusNonce = useRef(focusNonce)
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const editingRef = useRef<{ id: string; text: string } | null>(null)
  editingRef.current = editing
  const lastEditReqRef = useRef<number | null>(null)

  // 画布内搜索（Ctrl+F）
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const findInputRef = useRef<HTMLInputElement>(null)

  const matches = useMemo<Topic[]>(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const out: Topic[] = []
    const walk = (t: Topic) => {
      if ((t.title || '').toLowerCase().includes(q) || (t.note || '').toLowerCase().includes(q)) out.push(t)
      t.children.forEach(walk)
    }
    walk(sheet.root)
    return out
  }, [sheet.root, query])
  const matchIds = useMemo(() => new Set(matches.map((t) => t.id)), [matches])

  const fit = useCallback(() => {
    const rect = wrapRef.current?.getBoundingClientRect()
    const lay = layoutRef.current
    if (!rect || rect.width === 0 || rect.height === 0) return
    const pad = 64
    const k = Math.max(0.2, Math.min(1.05, Math.min((rect.width - pad) / lay.width, (rect.height - pad) / lay.height)))
    setTransform({
      x: (rect.width - lay.width * k) / 2,
      y: Math.max(24, (rect.height - lay.height * k) / 2),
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

  // 滚轮 / 触控板：双指滑动平移（支持左右与上下），Ctrl+滚轮或触控板捏合缩放
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const t = transformRef.current
      if (e.ctrlKey || e.metaKey) {
        const rect = canvas.getBoundingClientRect()
        const mx = e.clientX - rect.left
        const my = e.clientY - rect.top
        // 鼠标 Ctrl+滚轮单格增量较大；触控板捏合的 deltaY 很小，需要更高的灵敏度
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
  }, [])

  // 绘制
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

    // 点阵网格
    const { x, y, k } = transform
    let gap = 26 * k
    while (gap < 14) gap *= 2
    const offX = ((x % gap) + gap) % gap
    const offY = ((y % gap) + gap) % gap
    ctx.fillStyle = palette.grid
    for (let gx = offX; gx < size.w; gx += gap) {
      for (let gy = offY; gy < size.h; gy += gap) {
        ctx.beginPath()
        ctx.arc(gx, gy, 1, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    ctx.save()
    ctx.translate(x, y)
    ctx.scale(k, k)
    drawScene(ctx, layout, palette, { selectedId, dragId, dropTargetId, dropPos, matchIds })
    ctx.restore()
  }, [layout, transform, selectedId, dragId, dropTargetId, dropPos, palette, size, matchIds])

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
      } else if (e.key === 'Escape' && findOpen) {
        setFindOpen(false)
        setQuery('')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [findOpen])

  // 查询变化时自动定位到第一个命中项
  useEffect(() => {
    if (!findOpen) return
    if (matches.length === 0) {
      setActiveIdx(0)
      return
    }
    setActiveIdx(0)
    useStore.getState().revealTopic(matches[0].id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, findOpen])

  const goToMatch = (idx: number) => {
    if (matches.length === 0) return
    const i = ((idx % matches.length) + matches.length) % matches.length
    setActiveIdx(i)
    useStore.getState().revealTopic(matches[i].id)
  }

  const hitTest = (clientX: number, clientY: number): { box: NodeBox | null; toggle: NodeBox | null } => {
    const canvas = canvasRef.current
    if (!canvas) return { box: null, toggle: null }
    const rect = canvas.getBoundingClientRect()
    const t = transformRef.current
    const wx = (clientX - rect.left - t.x) / t.k
    const wy = (clientY - rect.top - t.y) / t.k
    const boxes = layoutRef.current.boxes
    const mode = layoutRef.current.mode
    // 折叠按钮优先
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i]
      if (!b.hasChildren) continue
      const p = togglePosition(b, mode)
      if (Math.hypot(wx - p.x, wy - p.y) <= TOGGLE_RADIUS + 3 / t.k) return { box: b, toggle: b }
    }
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i]
      if (wx >= b.x && wx <= b.x + b.w && wy >= b.y && wy <= b.y + b.h) return { box: b, toggle: null }
    }
    return { box: null, toggle: null }
  }

  const onMouseDown = (e: ReactMouseEvent) => {
    if (e.button !== 0) return
    const hit = hitTest(e.clientX, e.clientY)
    if (hit.toggle) {
      toggleCollapse(hit.toggle.topic.id)
      return
    }
    if (hit.box) {
      selectTopic(hit.box.topic.id)
      dragRef.current = { kind: 'node', id: hit.box.topic.id, startX: e.clientX, startY: e.clientY, moved: false }
      return
    }
    const t = transformRef.current
    dragRef.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, origX: t.x, origY: t.y, moved: false }
  }

  // 根据指针在目标节点内的相对位置判断落点：边缘=之前/之后（同级排序），中间=作为子节点
  const dropPositionAt = (clientX: number, clientY: number, box: NodeBox): DropPosition => {
    const root = sheetRef.current.root
    if (box.topic.id === root.id) return 'child'
    const canvas = canvasRef.current
    if (!canvas) return 'child'
    const rect = canvas.getBoundingClientRect()
    const t = transformRef.current
    const wx = (clientX - rect.left - t.x) / t.k
    const wy = (clientY - rect.top - t.y) / t.k
    if (layoutRef.current.mode === 'org') {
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

  const onMouseMove = (e: ReactMouseEvent) => {
    const d = dragRef.current
    if (!d) return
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
    // 拖拽节点
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 6) return
    d.moved = true
    setDragId(d.id)
    const hit = hitTest(e.clientX, e.clientY)
    if (hit.box && hit.box.topic.id !== d.id) {
      const root = sheetRef.current.root
      const dragged = findTopic(root, d.id)
      if (dragged && !isDescendant(dragged, hit.box.topic.id)) {
        const pos = dropPositionAt(e.clientX, e.clientY, hit.box)
        dropRef.current = { id: hit.box.topic.id, pos }
        setDropTargetId(hit.box.topic.id)
        setDropPos(pos)
        return
      }
    }
    dropRef.current = null
    setDropTargetId(null)
    setDropPos('child')
  }

  const finishDrag = (e: ReactMouseEvent | null) => {
    const d = dragRef.current
    dragRef.current = null
    if (!d) return
    if (d.kind === 'pan') {
      setPanning(false)
      return
    }
    const drop = dropRef.current
    dropRef.current = null
    setDragId(null)
    setDropTargetId(null)
    setDropPos('child')
    if (d.moved && e && drop) {
      const hit = hitTest(e.clientX, e.clientY)
      if (hit.box && hit.box.topic.id === drop.id) moveTopicTo(d.id, drop.id, drop.pos)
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

  const onDoubleClick = (e: ReactMouseEvent) => {
    const hit = hitTest(e.clientX, e.clientY)
    if (hit.box) beginInlineEdit(hit.box.topic)
  }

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
    const dataUrl = renderToPngDataUrl(layout, palette)
    exportPng(dataUrl)
  }

  const editingBox = editing ? layout.boxes.find((b) => b.topic.id === editing.id) : undefined

  return (
    <div className="map-canvas-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className={`${panning ? 'dragging' : ''}${dragId ? ' node-dragging' : ''}`}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={(e) => finishDrag(e)}
        onMouseLeave={() => finishDrag(null)}
        onDoubleClick={onDoubleClick}
      />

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

      {findOpen && (
        <div className="find-bar" role="search">
          <Icon name="search" size={14} />
          <input
            ref={findInputRef}
            type="text"
            value={query}
            placeholder="查找节点…"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                goToMatch(e.shiftKey ? activeIdx - 1 : activeIdx + 1)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setFindOpen(false)
                setQuery('')
              }
            }}
          />
          <span className="find-count">
            {query.trim() ? (matches.length ? `${activeIdx + 1}/${matches.length}` : '无匹配') : ''}
          </span>
          <button className="find-nav" onClick={() => goToMatch(activeIdx - 1)} disabled={matches.length === 0} title="上一个（Shift+Enter）">
            <Icon name="chevronUp" size={13} />
          </button>
          <button className="find-nav" onClick={() => goToMatch(activeIdx + 1)} disabled={matches.length === 0} title="下一个（Enter）">
            <Icon name="chevronDown" size={13} />
          </button>
          <button
            className="find-nav"
            onClick={() => {
              setFindOpen(false)
              setQuery('')
            }}
            title="关闭搜索（Esc）"
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      <div className="canvas-controls">
        <button className="ctl" onClick={() => zoomBy(1 / 1.2)} title="缩小">
          <Icon name="zoomOut" />
        </button>
        <button className="ctl zoom-text" onClick={fit} title="适应画布">
          {Math.round(transform.k * 100)}%
        </button>
        <button className="ctl" onClick={() => zoomBy(1.2)} title="放大">
          <Icon name="zoomIn" />
        </button>
        <span className="ctl-divider" />
        <button className="ctl" onClick={fit} title="适应画布">
          <Icon name="fit" />
        </button>
        <button className="ctl" onClick={handleExportPng} title="导出 PNG 图片">
          <Icon name="image" />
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
          title="搜索节点（Ctrl+F）"
        >
          <Icon name="search" />
        </button>
      </div>

      {dragId && (
        <div className="drag-tip">
          {dropTargetId
            ? dropPos === 'child'
              ? '松开：移动为该节点的子节点'
              : dropPos === 'before'
                ? '松开：移动到该节点之前'
                : '松开：移动到该节点之后'
            : '拖到目标节点上调整层级/顺序（上/下边缘排序，中间成为子节点）'}
        </div>
      )}
      <div className="map-hint">双指滑动平移 · Ctrl+滚轮/捏合缩放 · 双击节点编辑 · Ctrl+C/V 复制粘贴节点 · Ctrl+F 搜索 · 拖拽节点调整层级与顺序</div>
    </div>
  )
}
