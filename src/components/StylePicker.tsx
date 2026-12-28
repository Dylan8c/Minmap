import { useEffect, useRef, useState } from 'react'
import type { EdgeStyle, LayoutMode, NodeShape, Topic, TopicStyle } from '../types'
import { useStore, selectedTopicOf } from '../store'
import { findTopic, getActiveSheet } from '../lib/tree'
import { COLOR_SWATCHES, ICON_CHOICES, THEMES, THEME_ORDER } from '../lib/themes'
import { contrastText } from '../lib/render'
import Icon from './Icons'

const EXPAND_LEVELS = [1, 2, 3, 4, 5, 6]

const STRUCT_OPTIONS: { value: LayoutMode; label: string }[] = [
  { value: 'logical-right', label: '逻辑图（向右）' },
  { value: 'logical-left', label: '逻辑图（向左）' },
  { value: 'mindmap', label: '思维导图' },
  { value: 'org', label: '组织结构图' },
]

const EDGE_WIDTH_OPTIONS: { value: number; label: string }[] = [
  { value: 1.2, label: '细' },
  { value: 1.6, label: '标准' },
  { value: 2.4, label: '较粗' },
  { value: 3.2, label: '粗' },
  { value: 4.5, label: '特粗' },
]

const SHAPE_OPTIONS: { value: NodeShape | ''; label: string }[] = [
  { value: '', label: '默认' },
  { value: 'rounded', label: '圆角' },
  { value: 'rect', label: '矩形' },
  { value: 'pill', label: '胶囊' },
  { value: 'underline', label: '下划线' },
]

const QUICK_STYLES: { key: string; label: string; patch: Partial<TopicStyle> }[] = [
  { key: 'urgent', label: '紧急', patch: { fill: '#ef4444', color: '#ffffff', bold: true } },
  { key: 'important', label: '重要', patch: { fill: '#f59e0b', color: '#ffffff', bold: true } },
  { key: 'done', label: '已完成', patch: { fill: '#10b981', color: '#ffffff', bold: false } },
  { key: 'info', label: '待确认', patch: { fill: '#3b82f6', color: '#ffffff', bold: false } },
]

type StyleTab = 'style' | 'map' | 'layout'

export default function StylePicker() {
  const doc = useStore((s) => s.doc)
  const hasDoc = useStore((s) => s.hasDoc)
  const selectedId = useStore((s) => s.selectedId)
  const selectedIds = useStore((s) => s.selectedIds)
  const theme = useStore((s) => s.theme)
  const setTheme = useStore((s) => s.setTheme)
  const setStructure = useStore((s) => s.setStructure)
  const setTopicsStyle = useStore((s) => s.setTopicsStyle)
  const setTopicsIcon = useStore((s) => s.setTopicsIcon)
  const setEdgeStyle = useStore((s) => s.setEdgeStyle)
  const setEdgeWidth = useStore((s) => s.setEdgeWidth)
  const toggleCollapse = useStore((s) => s.toggleCollapse)
  const expandToLevel = useStore((s) => s.expandToLevel)

  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<StyleTab>('style')
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const sheet = getActiveSheet(doc)
  const selected: Topic | null = selectedTopicOf({ doc, selectedId })
  const edgeStyle: EdgeStyle = sheet.edgeStyle || 'curve'
  const edgeWidth = sheet.edgeWidth ?? 1.6
  const shapeValue: NodeShape | '' = selected?.style?.shape || ''
  const rawIds = selectedIds && selectedIds.length ? selectedIds : selected ? [selected.id] : []
  const targetIds = rawIds.filter((id, i) => rawIds.indexOf(id) === i && !!findTopic(sheet.root, id))
  const targetTopics = targetIds
    .map((id) => findTopic(sheet.root, id))
    .filter((t): t is Topic => !!t)
  const hasAnyIcon = targetTopics.some((t) => !!t.icon)
  const hasAnyStyle = targetTopics.some((t) => !!t.style)

  // 样式弹层里的实时预览：复刻画布节点的配色/图标/字形，避免节点被弹层挡住时看不到调整效果
  const palette = THEMES[theme]
  let previewDepth = 0
  let previewBranch = 0
  if (open && selected && selected.id !== sheet.root.id) {
    const path: Topic[] = []
    const walk = (t: Topic, trail: Topic[]): boolean => {
      const next = [...trail, t]
      if (t.id === selected.id) {
        path.push(...next)
        return true
      }
      return t.children.some((c) => walk(c, next))
    }
    if (walk(sheet.root, [])) {
      previewDepth = path.length - 1
      previewBranch = Math.max(
        0,
        sheet.root.children.findIndex((c) => c.id === path[1]?.id),
      )
    }
  }
  const previewFill =
    selected?.style?.fill ||
    (previewDepth === 0
      ? palette.rootFill
      : previewDepth === 1
        ? palette.branchColors[previewBranch % palette.branchColors.length]
        : palette.nodeBg)
  const previewText =
    selected?.style?.color ||
    (previewDepth === 0
      ? palette.rootText
      : previewDepth === 1
        ? contrastText(previewFill)
        : selected?.style?.fill
          ? contrastText(selected.style.fill)
          : palette.nodeText)
  const previewFontSize = selected?.style?.fontSize ?? (previewDepth === 0 ? 16 : previewDepth === 1 ? 14 : 13)
  const previewShape = selected?.style?.shape || 'rounded'

  const toggleStyleFlag = (flag: 'bold' | 'italic') => {
    if (!targetIds.length) return
    const allOn = targetTopics.length > 0 && targetTopics.every((t) => !!t.style?.[flag])
    setTopicsStyle(targetIds, { [flag]: allOn ? undefined : true })
  }

  const changeFontSize = (delta: number) => {
    if (!targetIds.length) return
    setTopicsStyle(targetIds, (topic, depth) => {
      const box = depth === 0 ? 16 : depth === 1 ? 14 : 13
      const current = topic.style?.fontSize ?? box
      const next = Math.max(11, Math.min(28, current + delta))
      return { fontSize: next === box ? undefined : next }
    })
  }

  return (
    <div className="style-picker-wrap" ref={wrapRef}>
      <button
        className={open ? 'on' : ''}
        onClick={() => setOpen((v) => !v)}
        title="样式与布局：节点样式、画布结构、配色主题"
      >
        <Icon name="edit" />
        样式
      </button>
      {open && (
        <div className="style-popover">
          <div className="style-tabs" role="tablist" aria-label="样式分类">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'style'}
              className={tab === 'style' ? 'on' : ''}
              onClick={() => setTab('style')}
            >
              样式
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'map'}
              className={tab === 'map' ? 'on' : ''}
              onClick={() => setTab('map')}
            >
              导图
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'layout'}
              className={tab === 'layout' ? 'on' : ''}
              onClick={() => setTab('layout')}
            >
              结构
            </button>
          </div>

          {/* 样式：节点外观与文字 */}
          <div className="style-tab-panel" role="tabpanel" hidden={tab !== 'style'}>
            {selected ? (
              <>
                <div className="style-preview">
                  <div className="style-preview-head">
                    <span className="style-preview-label">
                      {targetIds.length > 1 ? `实时预览（已选 ${targetIds.length} 个节点）` : '实时预览'}
                    </span>
                    <span className="style-preview-title" title={selected.title}>
                      {selected.title || '未命名节点'}
                    </span>
                  </div>
                  <div className="style-preview-stage">
                    <span
                      className="style-preview-node"
                      style={{
                        background: previewShape === 'underline' ? 'transparent' : previewFill,
                        color: previewText,
                        borderRadius:
                          previewShape === 'pill'
                            ? 999
                            : previewShape === 'rect'
                              ? 3
                              : previewShape === 'underline'
                                ? 0
                                : 10,
                        borderBottom: previewShape === 'underline' ? `2px solid ${previewFill}` : undefined,
                        fontWeight: selected.style?.bold ? 700 : 500,
                        fontStyle: selected.style?.italic ? 'italic' : 'normal',
                        fontSize: Math.min(19, Math.max(11, previewFontSize)),
                      }}
                    >
                      {selected.icon && <span className="style-preview-icon">{selected.icon}</span>}
                      {selected.title || '选中的节点'}
                    </span>
                  </div>
                </div>

                <div className="style-section">
                  <div className="style-section-title">快捷样式</div>
                  <div className="quick-styles">
                    {QUICK_STYLES.map((q) => (
                      <button
                        key={q.key}
                        type="button"
                        className={`quick-style-btn quick-${q.key}`}
                        onClick={() => setTopicsStyle(targetIds, q.patch)}
                        title={`应用「${q.label}」快捷样式`}
                      >
                        {q.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="quick-style-btn quick-default"
                      onClick={() => setTopicsStyle(targetIds, null)}
                      title="恢复默认节点样式"
                    >
                      默认
                    </button>
                  </div>
                </div>

                <div className="style-section">
                  <div className="style-section-title">形状</div>
                  <div className="shape-grid">
                    {SHAPE_OPTIONS.map((o) => (
                      <button
                        key={o.value || 'default'}
                        type="button"
                        className={`shape-choice${shapeValue === o.value ? ' on' : ''}`}
                        onClick={() => setTopicsStyle(targetIds, { shape: o.value || undefined })}
                        title={`节点形状：${o.label}`}
                      >
                        <span className={`shape-glyph shape-${o.value || 'default'}`} />
                        <span>{o.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="style-section">
                  <div className="style-section-title">填充与文字颜色</div>
                  <div className="style-field">
                    <span className="style-field-label">填充色</span>
                    <div className="swatches">
                      {COLOR_SWATCHES.map((c) => (
                        <button
                          key={c}
                          className={`swatch${selected.style?.fill === c ? ' on' : ''}`}
                          style={{ background: c }}
                          onClick={() => setTopicsStyle(targetIds, { fill: c })}
                          title="设置填充色"
                        />
                      ))}
                      <button
                        className={`swatch swatch-default${!selected.style?.fill ? ' on' : ''}`}
                        onClick={() => setTopicsStyle(targetIds, { fill: undefined })}
                        title="恢复主题默认配色"
                      />
                    </div>
                  </div>
                  <div className="style-field">
                    <span className="style-field-label">字体色</span>
                    <div className="swatches text-swatches">
                      {COLOR_SWATCHES.map((c) => (
                        <button
                          key={c}
                          className={`swatch text-swatch${selected.style?.color === c ? ' on' : ''}`}
                          style={{ color: c }}
                          onClick={() => setTopicsStyle(targetIds, { color: c })}
                          title="设置字体颜色"
                        >
                          A
                        </button>
                      ))}
                      <button
                        className={`swatch text-swatch text-swatch-default${!selected.style?.color ? ' on' : ''}`}
                        onClick={() => setTopicsStyle(targetIds, { color: undefined })}
                        title="恢复默认字体颜色"
                      >
                        A
                      </button>
                    </div>
                  </div>
                </div>

                <div className="style-section">
                  <div className="style-section-title">图标</div>
                  <div className="style-icons">
                    <div className="icon-grid">
                      {ICON_CHOICES.map((ic) => (
                        <button
                          key={ic}
                          className={`icon-choice${selected.icon === ic ? ' on' : ''}`}
                          onClick={() => setTopicsIcon(targetIds, ic)}
                          title="设置图标"
                        >
                          {ic}
                        </button>
                      ))}
                    </div>
                    <button
                      className="icon-clear"
                      disabled={!hasAnyIcon}
                      onClick={() => setTopicsIcon(targetIds, null)}
                    >
                      清除图标
                    </button>
                  </div>
                </div>

                <div className="style-section">
                  <div className="style-section-title">文字</div>
                  <div className="style-inline">
                    <span className="style-field-label">字形</span>
                    <div className="style-group">
                      <button
                        className={`fmt-btn${selected.style?.bold ? ' on' : ''}`}
                        onClick={() => toggleStyleFlag('bold')}
                        title="加粗"
                      >
                        <b>B</b>
                      </button>
                      <button
                        className={`fmt-btn${selected.style?.italic ? ' on' : ''}`}
                        onClick={() => toggleStyleFlag('italic')}
                        title="斜体"
                      >
                        <i>I</i>
                      </button>
                      <button className="fmt-btn" onClick={() => changeFontSize(-1)} title="缩小字号">
                        A－
                      </button>
                      <button className="fmt-btn" onClick={() => changeFontSize(1)} title="增大字号">
                        A＋
                      </button>
                    </div>
                    <span className="style-font-hint">字号 {previewFontSize}px</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="style-empty">选择一个节点后可调整节点样式</div>
            )}
          </div>

          {/* 导图：连线与层级 */}
          <div className="style-tab-panel" role="tabpanel" hidden={tab !== 'map'}>
            <div className="style-section">
              <div className="style-section-title">连线</div>
              <div className="style-inline">
                <span className="style-field-label">样式</span>
                <select
                  className="toolbar-select style-select"
                  value={edgeStyle}
                  onChange={(e) => setEdgeStyle(e.target.value as EdgeStyle)}
                  title="连线样式"
                >
                  <option value="curve">曲线</option>
                  <option value="straight">直线</option>
                  <option value="elbow">折线</option>
                </select>
              </div>
              <div className="style-inline">
                <span className="style-field-label">粗细</span>
                <select
                  className="toolbar-select style-select style-width-select"
                  value={String(edgeWidth)}
                  onChange={(e) => setEdgeWidth(Number(e.target.value))}
                  title="连线粗细"
                >
                  {EDGE_WIDTH_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="style-section">
              <div className="style-section-title">层级</div>
              <div className="style-inline">
                <span className="style-field-label">展开</span>
                <button
                  className="style-action-btn"
                  onClick={() => selected && toggleCollapse(selected.id)}
                  disabled={!selected || selected.children.length === 0 || !!selected.collapsed}
                  title="折叠该节点的子节点"
                >
                  折叠子级
                </button>
                <select
                  className="toolbar-select style-select"
                  value=""
                  disabled={!selected || selected.children.length === 0}
                  onChange={(e) => {
                    const lv = Number(e.target.value)
                    if (lv && selected) expandToLevel(selected.id, lv)
                    e.currentTarget.value = ''
                  }}
                  title="选择展开层级（1~6 级）"
                >
                  <option value="">展开到…</option>
                  {EXPAND_LEVELS.map((lv) => (
                    <option key={lv} value={lv}>
                      展开 {lv} 级
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* 结构：画布布局与主题 */}
          <div className="style-tab-panel" role="tabpanel" hidden={tab !== 'layout'}>
            {hasDoc && (
              <div className="style-section">
                <div className="style-section-title">画布结构</div>
                <select
                  className="toolbar-select style-select"
                  value={sheet.structure}
                  onChange={(e) => setStructure(e.target.value as LayoutMode)}
                  title="切换当前画布的布局结构"
                >
                  {STRUCT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="style-section">
              <div className="style-section-title">配色主题</div>
              <div className="style-inline">
                <span className={`theme-dot ${theme}`} />
                <select
                  className="toolbar-select style-select"
                  value={theme}
                  onChange={(e) => setTheme(e.target.value)}
                  title="界面与脑图配色主题"
                >
                  {THEME_ORDER.map((t) => (
                    <option key={t} value={t}>
                      {THEMES[t].label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {selected && (
            <div className="style-popover-foot">
              <button
                className="link-btn"
                disabled={!hasAnyStyle}
                onClick={() => setTopicsStyle(targetIds, null)}
                title="清除所选节点的全部自定义样式"
              >
                {targetIds.length > 1 ? '清除所选节点全部样式' : '清除该节点全部样式'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
