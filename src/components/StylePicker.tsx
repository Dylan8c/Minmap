import { useEffect, useState } from 'react'
import type { EdgeStyle, LayoutMode, NodeShape, Topic } from '../types'
import { useStore, selectedTopicOf } from '../store'
import { findTopic, getActiveSheet } from '../lib/tree'
import { COLOR_SWATCHES, ICON_CATEGORIES, ICON_CHOICES, THEMES, THEME_ORDER } from '../lib/themes'
import { contrastText } from '../lib/render'
import { FONT_OPTIONS, fontLabel, resolveFontStack } from '../lib/fonts'
import Icon from './Icons'
import { useT } from '../lib/i18n'

const STRUCT_OPTIONS: { value: LayoutMode; label: string; labelEn: string }[] = [
  { value: 'logical-right', label: '逻辑图（向右）', labelEn: 'Logic Chart (Right)' },
  { value: 'logical-left', label: '逻辑图（向左）', labelEn: 'Logic Chart (Left)' },
  { value: 'mindmap', label: '思维导图', labelEn: 'Mind Map' },
  { value: 'org', label: '组织结构图', labelEn: 'Org Chart' },
  { value: 'timeline', label: '时间轴', labelEn: 'Timeline' },
  { value: 'fishbone', label: '鱼骨图', labelEn: 'Fishbone' },
]

const EDGE_STYLE_OPTIONS: { value: EdgeStyle; label: string; labelEn: string }[] = [
  { value: 'curve', label: '曲线', labelEn: 'Curve' },
  { value: 'straight', label: '直线', labelEn: 'Straight' },
  { value: 'elbow', label: '折线', labelEn: 'Elbow' },
]

const EDGE_WIDTH_OPTIONS: { value: number; label: string; labelEn: string }[] = [
  { value: 1.2, label: '细', labelEn: 'Thin' },
  { value: 1.6, label: '标准', labelEn: 'Standard' },
  { value: 2.4, label: '较粗', labelEn: 'Thick' },
  { value: 3.2, label: '粗', labelEn: 'Heavy' },
  { value: 4.5, label: '特粗', labelEn: 'Extra Heavy' },
]

const SHAPE_OPTIONS: { value: NodeShape | ''; label: string; labelEn: string }[] = [
  { value: '', label: '默认', labelEn: 'Default' },
  { value: 'rounded', label: '圆角', labelEn: 'Rounded' },
  { value: 'rect', label: '矩形', labelEn: 'Rectangle' },
  { value: 'pill', label: '胶囊', labelEn: 'Pill' },
  { value: 'underline', label: '下划线', labelEn: 'Underline' },
]

const FONT_LABELS_EN: Record<string, string> = {
  default: 'Default Sans',
  pingfang: 'PingFang',
  yahei: 'Microsoft YaHei',
  dengxian: 'DengXian',
  simhei: 'SimHei',
  simsun: 'SimSun',
  kaiti: 'KaiTi',
  fangsong: 'FangSong',
  youyuan: 'YouYuan',
  arial: 'Arial',
  georgia: 'Georgia',
}

const FONT_HINTS_EN: Record<string, string> = {
  跟随系统: 'Follow system',
  'macOS 自带': 'Built into macOS',
  'Windows 自带': 'Built into Windows',
  西文字体: 'Latin font',
  西文衬线: 'Latin serif',
}

const ICON_CATEGORY_LABELS_EN: Record<string, string> = {
  常用: 'Common',
  工作: 'Work',
  标记: 'Markers',
  学习: 'Study',
  生活: 'Life',
  自然: 'Nature',
  符号: 'Symbols',
  表情: 'Emoji',
  健康: 'Health',
}

type StyleTab = 'style' | 'canvas'

function EdgeGlyph({ type }: { type: EdgeStyle }) {
  return (
    <svg width="20" height="12" viewBox="0 0 20 12" fill="none" aria-hidden="true">
      {type === 'curve' && (
        <path d="M1 10C7 10 6 2 19 2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      )}
      {type === 'straight' && (
        <path d="M1 6H19" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      )}
      {type === 'elbow' && (
        <path d="M1 10H10V2H19" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  )
}

function StructureGlyph({ mode }: { mode: LayoutMode }) {
  const stroke = 'currentColor'
  if (mode === 'mindmap') {
    return (
      <svg width="38" height="24" viewBox="0 0 38 24" fill="none" aria-hidden="true">
        <circle cx="19" cy="12" r="4" fill={stroke} />
        <path d="M22 10C28 8 29 5 34 5M22 14C28 16 29 19 34 19M16 10C10 8 9 5 4 5M16 14C10 16 9 19 4 19" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  if (mode === 'org') {
    return (
      <svg width="38" height="24" viewBox="0 0 38 24" fill="none" aria-hidden="true">
        <rect x="13" y="2" width="12" height="6" rx="1.8" fill={stroke} />
        <path d="M19 8V13M7 13H31M7 13V17M19 13V17M31 13V17" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" />
        <rect x="3" y="17" width="8" height="5" rx="1.5" fill={stroke} />
        <rect x="15" y="17" width="8" height="5" rx="1.5" fill={stroke} />
        <rect x="27" y="17" width="8" height="5" rx="1.5" fill={stroke} />
      </svg>
    )
  }
  if (mode === 'timeline') {
    return (
      <svg width="38" height="24" viewBox="0 0 38 24" fill="none" aria-hidden="true">
        <path d="M3 10H35" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="11" cy="10" r="3.2" fill={stroke} />
        <circle cx="22" cy="10" r="3.2" fill={stroke} />
        <path d="M29 10V15M29 18H35" stroke={stroke} strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    )
  }
  if (mode === 'fishbone') {
    return (
      <svg width="38" height="24" viewBox="0 0 38 24" fill="none" aria-hidden="true">
        <path d="M34 12H3" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
        <path d="M14 12L10 5H4M24 12L20 19H14" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  const left = mode === 'logical-left'
  return (
    <svg width="38" height="24" viewBox="0 0 38 24" fill="none" aria-hidden="true" style={left ? { transform: 'scaleX(-1)' } : undefined}>
      <rect x="12" y="8" width="14" height="8" rx="2" fill={stroke} />
      <path d="M26 12H31M31 5H35M31 19H35M31 12V5M31 12V19" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

export default function StylePicker() {
  const t = useT()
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
  const setAllFontFamily = useStore((s) => s.setAllFontFamily)
  const langPref = useStore((s) => s.langPref)
  const setLangPref = useStore((s) => s.setLangPref)

  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<StyleTab>('style')
  const [iconLibraryOpen, setIconLibraryOpen] = useState(false)
  const [iconCategory, setIconCategory] = useState('common')
  const [fontMenuOpen, setFontMenuOpen] = useState(false)

  useEffect(() => {
    if (!iconLibraryOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setIconLibraryOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [iconLibraryOpen])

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
  const currentFontId = selected?.style?.fontFamily ?? sheet.fontFamily ?? 'default'
  const currentFontStack = resolveFontStack(currentFontId)
  const fillCustom = !!selected?.style?.fill && !COLOR_SWATCHES.includes(selected.style.fill)
  const textCustom = !!selected?.style?.color && !COLOR_SWATCHES.includes(selected.style.color)
  const fillPickValue = /^#[0-9a-fA-F]{6}$/.test(selected?.style?.fill || '') ? (selected?.style?.fill as string) : '#3b82f6'
  const textPickValue = /^#[0-9a-fA-F]{6}$/.test(selected?.style?.color || '') ? (selected?.style?.color as string) : '#1f2937'
  const activeIconCategory = ICON_CATEGORIES.find((c) => c.id === iconCategory) || ICON_CATEGORIES[0]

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
    <div className="style-picker-wrap">
      <button
        className={open ? 'on' : ''}
        onClick={() => {
          if (open) {
            setIconLibraryOpen(false)
            setFontMenuOpen(false)
          }
          setOpen((v) => !v)
        }}
        title={t('样式与布局：节点样式、画布结构、配色主题', 'Style & layout: node style, canvas structure, color theme')}
      >
        <Icon name="edit" />
        {t('样式', 'Style')}
      </button>
      {open && (
        <div className="style-popover">
          <div className="style-head">
            <div className="style-tabs" role="tablist" aria-label={t('样式分类', 'Style categories')}>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'style'}
                className={tab === 'style' ? 'on' : ''}
                onClick={() => setTab('style')}
              >
                {t('样式', 'Style')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'canvas'}
                className={tab === 'canvas' ? 'on' : ''}
                onClick={() => setTab('canvas')}
              >
                {t('画布', 'Canvas')}
              </button>
            </div>
            <button
              type="button"
              className="style-close"
              onClick={() => {
                setIconLibraryOpen(false)
                setFontMenuOpen(false)
                setOpen(false)
              }}
              title={t('关闭样式面板', 'Close style panel')}
              aria-label={t('关闭样式面板', 'Close style panel')}
            >
              <Icon name="close" size={13} />
            </button>
          </div>

          {/* 样式：节点外观与文字 */}
          <div className="style-tab-panel" role="tabpanel" hidden={tab !== 'style'}>
            {selected ? (
              <>
                <div className="style-preview">
                  <div className="style-preview-head">
                    <span className="style-preview-label">
                      {targetIds.length > 1
                        ? t(`实时预览（已选 ${targetIds.length} 个节点）`, `Live preview (${targetIds.length} nodes selected)`)
                        : t('实时预览', 'Live Preview')}
                    </span>
                    <span className="style-preview-title" title={selected.title}>
                      {selected.title || t('未命名节点', 'Untitled node')}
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
                        fontFamily: currentFontStack,
                        fontSize: Math.min(19, Math.max(11, previewFontSize)),
                      }}
                    >
                      {selected.icon && <span className="style-preview-icon">{selected.icon}</span>}
                      {selected.title || t('选中的节点', 'Selected node')}
                    </span>
                  </div>
                </div>

                <div className="style-section">
                  <div className="style-section-title">{t('形状', 'Shape')}</div>
                  <div className="shape-grid">
                    {SHAPE_OPTIONS.map((o) => (
                      <button
                        key={o.value || 'default'}
                        type="button"
                        className={`shape-choice${shapeValue === o.value ? ' on' : ''}`}
                        onClick={() => setTopicsStyle(targetIds, { shape: o.value || undefined })}
                        title={t(`节点形状：${o.label}`, `Node shape: ${o.labelEn}`)}
                      >
                        <span className={`shape-glyph shape-${o.value || 'default'}`} />
                        <span>{t(o.label, o.labelEn)}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="style-section">
                  <div className="style-section-title">{t('填充与文字颜色', 'Fill & Text Color')}</div>
                  <div className="style-field">
                    <span className="style-field-label">{t('填充色', 'Fill')}</span>
                    <div className="swatches">
                      {COLOR_SWATCHES.map((c) => (
                        <button
                          key={c}
                          className={`swatch${selected.style?.fill === c ? ' on' : ''}`}
                          style={{ background: c }}
                          onClick={() => setTopicsStyle(targetIds, { fill: c })}
                          title={t('设置填充色', 'Set fill color')}
                        />
                      ))}
                      <button
                        className={`swatch swatch-default${!selected.style?.fill ? ' on' : ''}`}
                        onClick={() => setTopicsStyle(targetIds, { fill: undefined })}
                        title={t('恢复主题默认配色', 'Restore theme default color')}
                      />
                      <label
                        className={`swatch swatch-pick${fillCustom ? ' on' : ''}`}
                        style={
                          fillCustom && selected.style?.fill
                            ? { background: selected.style.fill, color: contrastText(selected.style.fill) }
                            : undefined
                        }
                        title={t('自定义填充色（任意颜色）', 'Custom fill color (any color)')}
                      >
                        <span className="swatch-pick-plus">＋</span>
                        <input
                          type="color"
                          data-pick="fill"
                          value={fillPickValue}
                          onChange={(e) => setTopicsStyle(targetIds, { fill: e.target.value })}
                        />
                      </label>
                    </div>
                  </div>
                  <div className="style-field">
                    <span className="style-field-label">{t('字体色', 'Text Color')}</span>
                    <div className="swatches text-swatches">
                      {COLOR_SWATCHES.map((c) => (
                        <button
                          key={c}
                          className={`swatch text-swatch${selected.style?.color === c ? ' on' : ''}`}
                          style={{ color: c }}
                          onClick={() => setTopicsStyle(targetIds, { color: c })}
                          title={t('设置字体颜色', 'Set text color')}
                        >
                          A
                        </button>
                      ))}
                      <button
                        className={`swatch text-swatch text-swatch-default${!selected.style?.color ? ' on' : ''}`}
                        onClick={() => setTopicsStyle(targetIds, { color: undefined })}
                        title={t('恢复默认字体颜色', 'Restore default text color')}
                      >
                        A
                      </button>
                      <label
                        className={`swatch swatch-pick swatch-pick-text${textCustom ? ' on' : ''}`}
                        style={
                          textCustom && selected.style?.color
                            ? { background: selected.style.color, color: contrastText(selected.style.color) }
                            : undefined
                        }
                        title={t('自定义字体色（任意颜色）', 'Custom text color (any color)')}
                      >
                        <span className="swatch-pick-a">A</span>
                        <input
                          type="color"
                          data-pick="text"
                          value={textPickValue}
                          onChange={(e) => setTopicsStyle(targetIds, { color: e.target.value })}
                        />
                      </label>
                    </div>
                  </div>
                </div>

                <div className="style-section">
                  <div className="style-section-title">{t('图标', 'Icon')}</div>
                  <div className="style-icons">
                    <div className="icon-grid">
                      {ICON_CHOICES.map((ic) => (
                        <button
                          key={ic}
                          className={`icon-choice${selected.icon === ic ? ' on' : ''}`}
                          onClick={() => setTopicsIcon(targetIds, ic)}
                          title={t('设置图标', 'Set icon')}
                        >
                          {ic}
                        </button>
                      ))}
                    </div>
                    <div className="icon-actions">
                      <button
                        className="icon-library-open"
                        onClick={() => setIconLibraryOpen(true)}
                        title={t('打开完整图标库', 'Open full icon library')}
                      >
                        <Icon name="layers" size={13} />
                        {t(`图标库（${ICON_CATEGORIES.reduce((n, c) => n + c.icons.length, 0)}+）`, `Icon Library (${ICON_CATEGORIES.reduce((n, c) => n + c.icons.length, 0)}+)`)}
                      </button>
                      <button
                        className="icon-clear"
                        disabled={!hasAnyIcon}
                        onClick={() => setTopicsIcon(targetIds, null)}
                      >
                        {t('清除图标', 'Clear Icon')}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="style-section">
                  <div className="style-section-title">{t('文字', 'Text')}</div>
                  <div className="style-inline">
                    <span className="style-field-label">{t('字形', 'Font Style')}</span>
                    <div className="style-group">
                      <button
                        className={`fmt-btn${selected.style?.bold ? ' on' : ''}`}
                        onClick={() => toggleStyleFlag('bold')}
                        title={t('加粗', 'Bold')}
                      >
                        <b>B</b>
                      </button>
                      <button
                        className={`fmt-btn${selected.style?.italic ? ' on' : ''}`}
                        onClick={() => toggleStyleFlag('italic')}
                        title={t('斜体', 'Italic')}
                      >
                        <i>I</i>
                      </button>
                      <button className="fmt-btn" onClick={() => changeFontSize(-1)} title={t('缩小字号', 'Decrease font size')}>
                        A－
                      </button>
                      <button className="fmt-btn" onClick={() => changeFontSize(1)} title={t('增大字号', 'Increase font size')}>
                        A＋
                      </button>
                    </div>
                    <span className="style-font-hint">{t(`字号 ${previewFontSize}px`, `Size ${previewFontSize}px`)}</span>
                  </div>
                  <div className="style-inline style-inline-top">
                    <span className="style-field-label">{t('字体', 'Font')}</span>
                    <div className="font-control">
                      <div className="font-row">
                        <button
                          type="button"
                          className={`font-picker-btn${fontMenuOpen ? ' on' : ''}`}
                          onClick={() => setFontMenuOpen((v) => !v)}
                          title={t('选择免费字体（应用到选中节点）', 'Choose a free font (applies to selected nodes)')}
                          aria-expanded={fontMenuOpen}
                        >
                          <span className="font-picker-label" style={{ fontFamily: currentFontStack }}>
                            {t(fontLabel(currentFontId), FONT_LABELS_EN[currentFontId] || fontLabel(currentFontId))}
                          </span>
                          <span className="font-picker-caret">▾</span>
                        </button>
                        <button
                          type="button"
                          className="font-all-btn"
                          onClick={() => setAllFontFamily(currentFontId)}
                          title={t(
                            `将「${fontLabel(currentFontId)}」应用到全部节点`,
                            `Apply "${FONT_LABELS_EN[currentFontId] || fontLabel(currentFontId)}" to all nodes`,
                          )}
                        >
                          {t('应用全部', 'Apply to All')}
                        </button>
                      </div>
                      {fontMenuOpen && (
                        <div className="font-menu" role="listbox" aria-label={t('免费字体', 'Free fonts')}>
                          {FONT_OPTIONS.map((f) => (
                            <button
                              key={f.id}
                              type="button"
                              role="option"
                              aria-selected={currentFontId === f.id}
                              className={`font-option${currentFontId === f.id ? ' on' : ''}`}
                              onClick={() => {
                                setTopicsStyle(targetIds, { fontFamily: f.id })
                                setFontMenuOpen(false)
                              }}
                              title={`${t(f.label, FONT_LABELS_EN[f.id] || f.label)} · ${t(f.hint, FONT_HINTS_EN[f.hint] || f.hint)}`}
                            >
                              <span className="font-option-sample" style={{ fontFamily: f.stack }}>
                                {t(f.label, FONT_LABELS_EN[f.id] || f.label)}
                              </span>
                              <span className="font-option-hint">{t(f.hint, FONT_HINTS_EN[f.hint] || f.hint)}</span>
                            </button>
                          ))}
                          <div className="font-menu-note">{t('免费可用（系统自带 / 可商用），点击应用到选中节点', 'Free to use (built-in or commercially usable); click to apply to selected nodes')}</div>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="style-inline">
                    <span className="style-field-label">{t('界面语言', 'Interface Language')}</span>
                    <div className="segmented-control">
                      <button
                        type="button"
                        className={`segment-btn${langPref === 'system' ? ' on' : ''}`}
                        data-lang="system"
                        onClick={() => setLangPref('system')}
                        title={t('跟随系统语言', 'Follow system language')}
                      >
                        {t('跟随系统', 'System')}
                      </button>
                      <button
                        type="button"
                        className={`segment-btn${langPref === 'zh' ? ' on' : ''}`}
                        data-lang="zh"
                        onClick={() => setLangPref('zh')}
                        title={t('简体中文', 'Simplified Chinese')}
                      >
                        中文
                      </button>
                      <button
                        type="button"
                        className={`segment-btn${langPref === 'en' ? ' on' : ''}`}
                        data-lang="en"
                        onClick={() => setLangPref('en')}
                        title="English"
                      >
                        English
                      </button>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="style-empty">{t('选择一个节点后可调整节点样式', 'Select a node to adjust its style')}</div>
            )}
          </div>

          {/* 画布：连线、层级、结构与主题合并在一起 */}
          <div className="style-tab-panel" role="tabpanel" hidden={tab !== 'canvas'}>
            <div className="style-section">
              <div className="style-section-title">{t('连线', 'Connectors')}</div>
              <div className="style-inline">
                <span className="style-field-label">{t('样式', 'Style')}</span>
                <div className="segmented-control">
                  {EDGE_STYLE_OPTIONS.map((o) => (
                    <button
                      key={o.value}
                      type="button"
                      className={`segment-btn edge-style-choice${edgeStyle === o.value ? ' on' : ''}`}
                      data-edge-style={o.value}
                      onClick={() => setEdgeStyle(o.value)}
                      title={t(`连线样式：${o.label}`, `Connector style: ${o.labelEn}`)}
                    >
                      <EdgeGlyph type={o.value} />
                      <span>{t(o.label, o.labelEn)}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="style-inline style-inline-top">
                <span className="style-field-label">{t('粗细', 'Thickness')}</span>
                <div className="segmented-control width-control">
                  {EDGE_WIDTH_OPTIONS.map((o) => (
                    <button
                      key={o.value}
                      type="button"
                      className={`segment-btn edge-width-choice${edgeWidth === o.value ? ' on' : ''}`}
                      data-width={o.value}
                      onClick={() => setEdgeWidth(o.value)}
                      title={t(`连线粗细：${o.label}`, `Connector thickness: ${o.labelEn}`)}
                    >
                      <span className="edge-width-preview" style={{ height: Math.max(1.5, o.value * 0.8) }} />
                      <span>{t(o.label, o.labelEn)}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {hasDoc && (
              <div className="style-section">
                <div className="style-section-title">{t('画布结构', 'Canvas Structure')}</div>
                <div className="structure-grid">
                  {STRUCT_OPTIONS.map((o) => (
                    <button
                      key={o.value}
                      type="button"
                      className={`structure-choice${sheet.structure === o.value ? ' on' : ''}`}
                      data-structure={o.value}
                      onClick={() => setStructure(o.value)}
                      title={t(`画布结构：${o.label}`, `Canvas structure: ${o.labelEn}`)}
                    >
                      <StructureGlyph mode={o.value} />
                      <span>{t(o.label, o.labelEn)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="style-section">
              <div className="style-section-title">{t('配色主题', 'Color Theme')}</div>
              <div className="theme-grid">
                {THEME_ORDER.map((themeId) => (
                  <button
                    key={themeId}
                    type="button"
                    className={`theme-choice${theme === themeId ? ' on' : ''}`}
                    data-theme={themeId}
                    onClick={() => setTheme(themeId)}
                    title={t(`配色主题：${THEMES[themeId].label}`, `Color theme: ${THEMES[themeId].labelEn || THEMES[themeId].label}`)}
                  >
                    <span
                      className="theme-dot"
                      style={{
                        background: `linear-gradient(135deg, ${THEMES[themeId].rootFill} 50%, ${THEMES[themeId].branchColors[0]} 50%)`,
                      }}
                    />
                    <span>{t(THEMES[themeId].label, THEMES[themeId].labelEn || THEMES[themeId].label)}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {selected && (
            <div className="style-popover-foot">
              <button
                className="link-btn"
                disabled={!hasAnyStyle}
                onClick={() => setTopicsStyle(targetIds, null)}
                title={t('清除所选节点的全部自定义样式', 'Clear all custom styles from selected nodes')}
              >
                {targetIds.length > 1
                  ? t('清除所选节点全部样式', 'Clear All Styles from Selected Nodes')
                  : t('清除该节点全部样式', 'Clear All Styles from This Node')}
              </button>
            </div>
          )}

          {iconLibraryOpen && (
            <div
              className="icon-lib-mask"
              role="dialog"
              aria-modal="true"
              aria-label={t('图标库', 'Icon Library')}
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setIconLibraryOpen(false)
              }}
            >
              <div className="icon-lib-modal">
                <div className="icon-lib-head">
                  <h3>{t('图标库', 'Icon Library')}</h3>
                  <button
                    className="icon-lib-close"
                    onClick={() => setIconLibraryOpen(false)}
                    title={t('关闭（Esc）', 'Close (Esc)')}
                    aria-label={t('关闭图标库', 'Close icon library')}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
                <div className="icon-lib-tabs" role="tablist" aria-label={t('图标分类', 'Icon categories')}>
                  {ICON_CATEGORIES.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="tab"
                      aria-selected={iconCategory === c.id}
                      className={iconCategory === c.id ? 'on' : ''}
                      onClick={() => setIconCategory(c.id)}
                    >
                      {t(c.label, ICON_CATEGORY_LABELS_EN[c.label] || c.label)}
                    </button>
                  ))}
                </div>
                <div className="icon-lib-grid">
                  {activeIconCategory.icons.map((ic) => (
                    <button
                      key={ic}
                      type="button"
                      className={`icon-lib-item${selected?.icon === ic ? ' on' : ''}`}
                      onClick={() => {
                        setTopicsIcon(targetIds, ic)
                        setIconLibraryOpen(false)
                      }}
                      title={t('选择该图标', 'Choose this icon')}
                    >
                      {ic}
                    </button>
                  ))}
                </div>
                <div className="icon-lib-foot">
                  <button
                    type="button"
                    className="icon-clear"
                    disabled={!hasAnyIcon}
                    onClick={() => {
                      setTopicsIcon(targetIds, null)
                      setIconLibraryOpen(false)
                    }}
                  >
                    {t('清除图标', 'Clear Icon')}
                  </button>
                  <button type="button" onClick={() => setIconLibraryOpen(false)}>
                    {t('关闭', 'Close')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
