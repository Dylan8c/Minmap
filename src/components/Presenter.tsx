import { useEffect, useMemo, useRef, useState } from 'react'
import type { Topic } from '../types'
import { useStore } from '../store'
import { THEMES } from '../lib/themes'
import { findParent, findTopic, getActiveSheet } from '../lib/tree'
import { computeLayout } from '../lib/layout'
import { drawScene } from '../lib/render'
import Icon from './Icons'

/** 演示模式：全屏铺满，只渲染当前聚焦分支，可逐级展开 / 切换分支 */
export default function Presenter({ onExit }: { onExit: () => void }) {
  const doc = useStore((s) => s.doc)
  const theme = useStore((s) => s.theme)
  const palette = THEMES[theme]
  const sheet = getActiveSheet(doc)

  const [focusId, setFocusId] = useState(sheet.root.id)
  const [depth, setDepth] = useState(1)
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  // 聚焦节点被删除时回到中心主题
  useEffect(() => {
    if (!findTopic(sheet.root, focusId)) setFocusId(sheet.root.id)
  }, [sheet.root, focusId])

  const focusTopic = findTopic(sheet.root, focusId) || sheet.root

  const crumbs = useMemo(() => {
    const out: Topic[] = []
    const walk = (node: Topic, trail: Topic[]): boolean => {
      const next = [...trail, node]
      if (node.id === focusId) {
        out.push(...next)
        return true
      }
      return node.children.some((c) => walk(c, next))
    }
    walk(sheet.root, [])
    return out
  }, [doc, focusId, sheet.root])

  const layout = useMemo(() => {
    const clone: Topic = structuredClone(focusTopic)
    const apply = (t: Topic, level: number) => {
      if (level >= depth && t.children.length > 0) {
        t.collapsed = true
        return
      }
      delete t.collapsed
      t.children.forEach((c) => apply(c, level + 1))
    }
    apply(clone, 0)
    return computeLayout(clone, 'logical-right')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, focusId, depth])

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
    ctx.fillStyle = palette.canvasBg
    ctx.fillRect(0, 0, size.w, size.h)

    const pad = 88
    const k = Math.min(
      (size.w - pad * 2) / Math.max(1, layout.width),
      (size.h - pad * 2) / Math.max(1, layout.height),
      2.4,
    )
    ctx.translate((size.w - layout.width * k) / 2, (size.h - layout.height * k) / 2)
    ctx.scale(k, k)
    drawScene(ctx, layout, palette, { selectedId: null, exportMode: true, sheet })

    // 聚焦节点高亮
    const box = layout.boxes.find((b) => b.topic.id === focusId)
    if (box) {
      ctx.beginPath()
      ctx.roundRect(box.x - 7, box.y - 7, box.w + 14, box.h + 14, 15)
      ctx.strokeStyle = palette.selection
      ctx.lineWidth = 3 / k
      ctx.stroke()
    }
  }, [layout, size, palette, focusId, sheet])

  const moveSibling = (dir: 1 | -1) => {
    const parent = findParent(sheet.root, focusId)
    const siblings = parent ? parent.children : sheet.root.children
    if (!siblings.length) return
    const idx = siblings.findIndex((c) => c.id === focusId)
    const nextIdx = idx < 0 ? (dir > 0 ? 0 : siblings.length - 1) : (idx + dir + siblings.length) % siblings.length
    setFocusId(siblings[nextIdx].id)
    setDepth(1)
  }

  const drill = (into: boolean) => {
    if (into) {
      if (focusTopic.children.length) setFocusId(focusTopic.children[0].id)
    } else {
      const parent = findParent(sheet.root, focusTopic.id)
      if (parent) setFocusId(parent.id)
    }
    setDepth(1)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onExit()
        return
      }
      if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        setDepth((d) => Math.min(12, d + 1))
        return
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setDepth((d) => Math.max(0, d - 1))
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        drill(!e.shiftKey)
        return
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        moveSibling(1)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        moveSibling(-1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, depth, sheet.root])

  return (
    <div className="presenter" ref={wrapRef}>
      <canvas ref={canvasRef} className="presenter-canvas" />
      <div className="presenter-crumbs">
        {crumbs.map((c, i) => (
          <span key={c.id} className="presenter-crumb">
            {i > 0 && <span className="presenter-crumb-sep">/</span>}
            <button
              onClick={() => {
                setFocusId(c.id)
                setDepth(1)
              }}
              title="聚焦到该节点"
            >
              {c.title || '未命名'}
            </button>
          </span>
        ))}
      </div>
      <div className="presenter-bar">
        <button onClick={() => moveSibling(-1)} title="上一个分支（↑）">
          <Icon name="chevronUp" size={14} />
        </button>
        <button onClick={() => setDepth((d) => Math.max(0, d - 1))} title="收起一级（←）">
          <Icon name="chevronLeft" size={14} />
        </button>
        <button onClick={() => setDepth((d) => Math.min(12, d + 1))} title="展开下一级（→ / 空格）">
          <Icon name="chevronRight" size={14} />
        </button>
        <button onClick={() => moveSibling(1)} title="下一个分支（↓）">
          <Icon name="chevronDown" size={14} />
        </button>
        <span className="presenter-level">第 {Math.min(depth, 12)} 级</span>
        <button className="presenter-exit" onClick={onExit} title="退出演示（Esc）">
          退出演示
        </button>
      </div>
      <div className="presenter-hint">→ 展开一级 · ← 收起一级 · ↑↓ 切换分支 · Tab 进入子分支 · Esc 退出</div>
    </div>
  )
}
