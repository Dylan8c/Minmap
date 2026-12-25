import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { EdgeStyle, LayoutMode, NodeShape, Topic, TopicAttachment } from '../types'
import { useStore, selectedTopicOf } from '../store'
import { countTopics, findTopic, getActiveSheet } from '../lib/tree'
import { COLOR_SWATCHES, ICON_CHOICES, THEMES } from '../lib/themes'
import { contrastText } from '../lib/render'
import { renderNoteHtml } from '../lib/richtext'
import MindMap from './MindMap'
import Icon from './Icons'

type ModalState =
  | { kind: 'add-child'; topicId: string; text: string }
  | { kind: 'add-sibling'; topicId: string; text: string }
  | { kind: 'rename-sheet'; sheetId: string; text: string }

const MODAL_TITLES: Record<ModalState['kind'], string> = {
  'add-child': '添加子节点',
  'add-sibling': '添加同级节点',
  'rename-sheet': '重命名画布',
}

const MODAL_PLACEHOLDERS: Record<ModalState['kind'], string> = {
  'add-child': '输入子节点内容（将添加到当前选中节点下）',
  'add-sibling': '输入同级节点内容（将插入到当前节点之后）',
  'rename-sheet': '输入画布名称',
}

const EXPAND_LEVELS = [1, 2, 3, 4, 5, 6]

const STRUCTURE_LABELS: Record<LayoutMode, string> = {
  'logical-right': '逻辑图（向右）',
  'logical-left': '逻辑图（向左）',
  mindmap: '思维导图',
  org: '组织结构图',
}

export default function Editor() {
  const doc = useStore((s) => s.doc)
  const selectedId = useStore((s) => s.selectedId)
  const theme = useStore((s) => s.theme)
  const addChild = useStore((s) => s.addChild)
  const addSibling = useStore((s) => s.addSibling)
  const deleteTopic = useStore((s) => s.deleteTopic)
  const toggleCollapse = useStore((s) => s.toggleCollapse)
  const setTopicStyle = useStore((s) => s.setTopicStyle)
  const setTopicIcon = useStore((s) => s.setTopicIcon)
  const setEdgeStyle = useStore((s) => s.setEdgeStyle)
  const expandToLevel = useStore((s) => s.expandToLevel)
  const expandAll = useStore((s) => s.expandAll)
  const collapseAll = useStore((s) => s.collapseAll)
  const nudgeTopic = useStore((s) => s.nudgeTopic)
  const setTopicMeta = useStore((s) => s.setTopicMeta)
  const metaRequest = useStore((s) => s.metaRequest)
  const lastAutoSave = useStore((s) => s.lastAutoSave)
  const autoSave = useStore((s) => s.autoSave)
  const setAutoSave = useStore((s) => s.setAutoSave)

  const [modal, setModal] = useState<ModalState | null>(null)
  const modalRef = useRef<ModalState | null>(null)
  modalRef.current = modal
  const [styleOpen, setStyleOpen] = useState(false)
  const stylePickerRef = useRef<HTMLDivElement>(null)

  // 节点属性面板（备注 / 超链接 / 标签 / 任务）
  const [metaOpen, setMetaOpen] = useState(false)
  const [metaNote, setMetaNote] = useState('')
  const [metaHref, setMetaHref] = useState('')
  const [metaLabels, setMetaLabels] = useState('')
  const [metaTaskOn, setMetaTaskOn] = useState(false)
  const [metaTaskDone, setMetaTaskDone] = useState(false)
  const [metaProgress, setMetaProgress] = useState(0)
  const [metaAssignee, setMetaAssignee] = useState('')
  const [metaDue, setMetaDue] = useState('')
  const metaRef = useRef<HTMLDivElement>(null)
  const lastMetaReqRef = useRef<number | null>(null)
  // 图片 / 附件
  const imageInputRef = useRef<HTMLInputElement>(null)
  const attachInputRef = useRef<HTMLInputElement>(null)
  // 备注预览（Markdown 渲染）
  const [metaNotePreview, setMetaNotePreview] = useState(false)

  /** 预览区内的链接：阻止 WebView 内部跳转，交给系统浏览器打开 */
  const handlePreviewClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest('a')
    if (!anchor) return
    e.preventDefault()
    const href = anchor.getAttribute('href') || ''
    if (/^(https?:\/\/|mailto:)/i.test(href)) void window.api.openUrl(href)
  }

  useEffect(() => {
    if (!styleOpen) return
    const onDown = (e: MouseEvent) => {
      if (stylePickerRef.current && !stylePickerRef.current.contains(e.target as Node)) setStyleOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [styleOpen])

  useEffect(() => {
    if (!metaOpen) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (metaRef.current && !metaRef.current.contains(e.target as Node)) setMetaOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [metaOpen])

  const sheet = getActiveSheet(doc)
  const selected: Topic | null = selectedTopicOf({ doc, selectedId })
  const edgeStyle: EdgeStyle = sheet.edgeStyle || 'curve'
  const shapeValue: NodeShape | '' = selected?.style?.shape || ''

  // 样式弹层里的实时预览：复刻画布节点的配色/图标/字形，避免节点被弹层挡住时看不到调整效果
  const palette = THEMES[theme]
  let previewDepth = 0
  let previewBranch = 0
  if (selected && selected.id !== sheet.root.id) {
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
      previewBranch = Math.max(0, sheet.root.children.findIndex((c) => c.id === path[1]?.id))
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

  // 选中节点变化时同步属性面板字段（仅切换节点时同步，避免编辑中被覆盖）
  useEffect(() => {
    setMetaNote(selected?.note || '')
    setMetaHref(selected?.href || '')
    setMetaLabels((selected?.labels || []).join(', '))
    setMetaTaskOn(!!selected?.task)
    setMetaTaskDone(!!selected?.task?.done)
    setMetaProgress(
      typeof selected?.task?.progress === 'number'
        ? selected.task.progress
        : selected?.task?.done
          ? 100
          : 0,
    )
    setMetaAssignee(selected?.task?.assignee || '')
    setMetaDue(selected?.task?.due || '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id])

  // 右键「备注 / 链接 / 标签」请求打开面板
  useEffect(() => {
    if (!metaRequest) return
    if (lastMetaReqRef.current === metaRequest.nonce) return
    lastMetaReqRef.current = metaRequest.nonce
    const st = useStore.getState()
    const cur = getActiveSheet(st.doc)
    const t = findTopic(cur.root, metaRequest.id)
    if (!t) return
    setMetaNote(t.note || '')
    setMetaHref(t.href || '')
    setMetaLabels((t.labels || []).join(', '))
    setMetaOpen(true)
  }, [metaRequest])

  const openAddChild = () => {
    const s = useStore.getState()
    const t = selectedTopicOf(s)
    if (!t) return
    setModal({ kind: 'add-child', topicId: t.id, text: '' })
  }

  const openAddSibling = () => {
    const s = useStore.getState()
    const t = selectedTopicOf(s)
    if (!t) return
    setModal({ kind: 'add-sibling', topicId: t.id, text: '' })
  }

  const openEdit = () => {
    const s = useStore.getState()
    const t = selectedTopicOf(s)
    if (!t) return
    s.requestEdit(t.id)
  }

  const handleDelete = () => {
    const s = useStore.getState()
    const t = selectedTopicOf(s)
    if (!t) return
    const curSheet = getActiveSheet(s.doc)
    if (t.id === curSheet.root.id) return
    const total = countTopics(t) - 1
    if (total > 0 && !window.confirm(`删除「${t.title}」及其 ${total} 个子节点？可通过撤销恢复。`)) return
    deleteTopic(t.id)
  }

  const modalOpenRef = useRef(false)
  modalOpenRef.current = modal !== null

  // 全局快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      const store = useStore.getState()
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod) {
        if (typing && (key === 'z' || key === 'y' || key === 'c' || key === 'x' || key === 'v' || key === 'a')) return
        if (e.shiftKey && key === 'e') {
          e.preventDefault()
          store.expandAll()
          return
        }
        if (e.shiftKey && key === 'c') {
          e.preventDefault()
          store.collapseAll()
          return
        }
        if (key === 'c') {
          e.preventDefault()
          store.copySelected()
          return
        }
        if (key === 'x') {
          e.preventDefault()
          store.cutSelected()
          return
        }
        if (key === 'v') {
          e.preventDefault()
          void store.pasteClipboard()
          return
        }
        if (key === 'z') {
          e.preventDefault()
          if (e.shiftKey) store.redo()
          else store.undo()
          return
        }
        if (key === 'y') {
          e.preventDefault()
          store.redo()
          return
        }
        if (key === 's') {
          e.preventDefault()
          store.save(e.shiftKey)
          return
        }
        if (key === 'n') {
          e.preventDefault()
          store.newDoc()
          return
        }
        if (key === 'o') {
          e.preventDefault()
          store.openFromDialog()
          return
        }
        if (key === 'w') {
          e.preventDefault()
          if (store.activeTabId) store.closeTab(store.activeTabId)
          return
        }
        if (key === 'tab') {
          e.preventDefault()
          if (store.tabs.length > 1) {
            const idx = store.tabs.findIndex((t) => t.id === store.activeTabId)
            const next = e.shiftKey ? (idx - 1 + store.tabs.length) % store.tabs.length : (idx + 1) % store.tabs.length
            store.switchTab(store.tabs[next].id)
          }
          return
        }
        return
      }
      if (typing || modalOpenRef.current) return
      if (e.key === 'Tab') {
        e.preventDefault()
        openAddChild()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        openAddSibling()
      } else if (e.key === 'F2') {
        e.preventDefault()
        openEdit()
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        handleDelete()
      } else if (e.key.startsWith('Arrow')) {
        if (document.querySelector('.context-menu')) return
        const s = useStore.getState()
        const t = selectedTopicOf(s)
        if (!t) return
        e.preventDefault()
        const step = e.shiftKey ? 24 : e.altKey ? 1 : 8
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
        if (dx || dy) s.nudgeTopic(t.id, dx, dy)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const submitModal = () => {
    if (!modal) return
    const text = modal.text.trim()
    if (!text) return
    if (modal.kind === 'add-child') addChild(modal.topicId, text)
    else if (modal.kind === 'add-sibling') addSibling(modal.topicId, text)
    else setSheetTitleSafe(modal.sheetId, text)
    setModal(null)
  }

  const setSheetTitleSafe = (sheetId: string, title: string) => {
    useStore.getState().setSheetTitle(sheetId, title)
  }

  const MAX_FILE = 8 * 1024 * 1024

  const readAsDataUrl = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('读取文件失败'))
      reader.readAsDataURL(file)
    })

  const onImageFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !selected) return
    if (!/^image\/(png|jpeg|gif|webp)$/i.test(file.type)) {
      window.alert('仅支持 PNG / JPEG / GIF / WebP 格式的图片')
      return
    }
    if (file.size > MAX_FILE) {
      window.alert('图片超过 8 MB，请压缩后再插入')
      return
    }
    try {
      const src = await readAsDataUrl(file)
      if (src) useStore.getState().setTopicImage(selected.id, { src })
    } catch {
      window.alert('读取图片失败')
    }
  }

  const onAttachFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (!selected || files.length === 0) return
    const list: TopicAttachment[] = []
    for (const file of files) {
      if (file.size > MAX_FILE) {
        window.alert(`「${file.name}」超过 8 MB，已跳过`)
        continue
      }
      try {
        const data = await readAsDataUrl(file)
        if (!data) continue
        list.push({
          id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          data,
          size: file.size,
        })
      } catch {
        window.alert(`读取「${file.name}」失败`)
      }
    }
    if (list.length) useStore.getState().addAttachments(selected.id, list)
  }

  const saveAttachment = async (att: TopicAttachment) => {
    const b64 = (att.data || '').split(',')[1]
    if (!b64) {
      window.alert('该附件没有可保存的内容')
      return
    }
    const ext = (att.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin'
    const name = att.name.replace(/\.[^.]+$/, '')
    const res = await window.api.exportFile({ base64: b64, name, ext, filterLabel: '附件' })
    if (!res.ok && !res.canceled) window.alert(res.error || '保存附件失败')
  }

  const formatSize = (size?: number) => {
    if (!size || size <= 0) return ''
    if (size < 1024) return `${size} B`
    if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
    return `${(size / 1024 / 1024).toFixed(1)} MB`
  }

  const saveMeta = () => {    if (!selected) return
    setTopicMeta(selected.id, {
      note: metaNote,
      href: metaHref,
      labels: metaLabels.split(/[,，\n]/),
    })
    const nextTask = metaTaskOn
      ? {
          done: metaTaskDone || undefined,
          progress: metaProgress || undefined,
          assignee: metaAssignee.trim() || undefined,
          due: metaDue || undefined,
        }
      : null
    const cur = selected.task || null
    if (JSON.stringify(cur) !== JSON.stringify(nextTask)) {
      useStore.getState().setTopicTask(selected.id, nextTask)
    }
    setMetaOpen(false)
  }

  const toggleStyleFlag = (flag: 'bold' | 'italic') => {
    if (!selected) return
    const cur = !!selected.style?.[flag]
    setTopicStyle(selected.id, { [flag]: cur ? undefined : true })
  }

  const changeFontSize = (delta: number) => {
    if (!selected) return
    const box = (() => {
      // 取当前节点深度对应的默认字号
      let depth = 0
      let cur: Topic | undefined = sheet.root
      const stack: { t: Topic; d: number }[] = [{ t: sheet.root, d: 0 }]
      while (stack.length) {
        const { t, d } = stack.pop()!
        if (t.id === selected.id) {
          depth = d
          cur = t
          break
        }
        for (const c of t.children) stack.push({ t: c, d: d + 1 })
      }
      return depth === 0 ? 16 : depth === 1 ? 14 : 13
    })()
    const current = selected.style?.fontSize ?? box
    const next = Math.max(11, Math.min(28, current + delta))
    setTopicStyle(selected.id, { fontSize: next === box ? undefined : next })
  }

  return (
    <div className="editor-area">
      <div className="style-toolbar">
        <div className="selected-chip" title={selected?.title}>
          <span className="chip-dot" />
          {selected?.icon && <span className="chip-icon">{selected.icon}</span>}
          <span className="chip-text">{selected?.title || '未选中节点'}</span>
        </div>
        <span className="toolbar-sep" />

        <div className="style-picker-wrap" ref={stylePickerRef}>
          <button
            className={styleOpen ? 'on' : ''}
            disabled={!selected}
            onClick={() => setStyleOpen((v) => !v)}
            title="节点样式：填充色、字体颜色、图标、字形与字号"
          >
            <Icon name="edit" />
            样式
          </button>
          {styleOpen && selected && (
            <div className="style-popover">
              <div className="style-preview">
                <span className="style-preview-label">实时预览</span>
                <div className="style-preview-stage">
                  <span
                    className="style-preview-node"
                    style={{
                      background: previewShape === 'underline' ? 'transparent' : previewFill,
                      color: previewText,
                      borderRadius: previewShape === 'pill' ? 999 : previewShape === 'rect' ? 3 : previewShape === 'underline' ? 0 : 10,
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
              <div className="style-popover-row">
                <span className="style-popover-label">填充色</span>
                <div className="swatches">
                  {COLOR_SWATCHES.map((c) => (
                    <button
                      key={c}
                      className={`swatch${selected.style?.fill === c ? ' on' : ''}`}
                      style={{ background: c }}
                      onClick={() => setTopicStyle(selected.id, { fill: c })}
                      title="设置填充色"
                    />
                  ))}
                  <button
                    className={`swatch swatch-default${!selected.style?.fill ? ' on' : ''}`}
                    onClick={() => setTopicStyle(selected.id, { fill: undefined })}
                    title="恢复主题默认配色"
                  />
                </div>
              </div>
              <div className="style-popover-row">
                <span className="style-popover-label">字体色</span>
                <div className="swatches text-swatches">
                  {COLOR_SWATCHES.map((c) => (
                    <button
                      key={c}
                      className={`swatch text-swatch${selected.style?.color === c ? ' on' : ''}`}
                      style={{ color: c }}
                      onClick={() => setTopicStyle(selected.id, { color: c })}
                      title="设置字体颜色"
                    >
                      A
                    </button>
                  ))}
                  <button
                    className={`swatch text-swatch text-swatch-default${!selected.style?.color ? ' on' : ''}`}
                    onClick={() => setTopicStyle(selected.id, { color: undefined })}
                    title="恢复默认字体颜色"
                  >
                    A
                  </button>
                </div>
              </div>
              <div className="style-popover-row">
                <span className="style-popover-label">图标</span>
                <div className="style-icons">
                  <div className="icon-grid">
                    {ICON_CHOICES.map((ic) => (
                      <button
                        key={ic}
                        className={`icon-choice${selected.icon === ic ? ' on' : ''}`}
                        onClick={() => setTopicIcon(selected.id, ic)}
                        title="设置图标"
                      >
                        {ic}
                      </button>
                    ))}
                  </div>
                  <button
                    className="icon-clear"
                    disabled={!selected.icon}
                    onClick={() => setTopicIcon(selected.id, null)}
                  >
                    清除图标
                  </button>
                </div>
              </div>
              <div className="style-popover-row">
                <span className="style-popover-label">字形</span>
                <div className="style-group">
                  <button className={`fmt-btn${selected.style?.bold ? ' on' : ''}`} onClick={() => toggleStyleFlag('bold')} title="加粗">
                    <b>B</b>
                  </button>
                  <button className={`fmt-btn${selected.style?.italic ? ' on' : ''}`} onClick={() => toggleStyleFlag('italic')} title="斜体">
                    <i>I</i>
                  </button>
                  <button className="fmt-btn" onClick={() => changeFontSize(-1)} title="缩小字号">
                    A－
                  </button>
                  <button className="fmt-btn" onClick={() => changeFontSize(1)} title="增大字号">
                    A＋
                  </button>
                </div>
              </div>
              <div className="style-popover-row style-popover-inline">
                <span className="style-popover-label">形状</span>
                <select
                  className="toolbar-select style-select"
                  value={shapeValue}
                  onChange={(e) => {
                    const v = e.target.value as NodeShape | ''
                    setTopicStyle(selected.id, { shape: v || undefined })
                  }}
                  title="节点形状"
                >
                  <option value="">默认</option>
                  <option value="rounded">圆角</option>
                  <option value="rect">矩形</option>
                  <option value="pill">胶囊</option>
                  <option value="underline">下划线</option>
                </select>
                <span className="style-popover-label style-popover-label-inline">连线</span>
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
              <div className="style-popover-row style-popover-inline">
                <span className="style-popover-label">结构</span>
                <button
                  className="style-action-btn"
                  onClick={() => toggleCollapse(selected.id)}
                  disabled={selected.children.length === 0 || !!selected.collapsed}
                  title="折叠该节点的子节点"
                >
                  折叠子级
                </button>
                <select
                  className="toolbar-select style-select"
                  value=""
                  disabled={selected.children.length === 0}
                  onChange={(e) => {
                    const lv = Number(e.target.value)
                    if (lv) expandToLevel(selected.id, lv)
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
              <div className="style-popover-foot">
                <button
                  className="link-btn"
                  disabled={!selected.style}
                  onClick={() => setTopicStyle(selected.id, null)}
                  title="清除该节点的全部自定义样式"
                >
                  清除该节点全部样式
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {metaOpen && selected && (
        <div className="meta-panel" ref={metaRef} onMouseDown={(e) => e.stopPropagation()}>
          <div className="meta-head">
            <span>节点属性</span>
            <span className="meta-topic" title={selected.title}>
              {selected.title || '未命名'}
            </span>
            <button className="meta-close" onClick={() => setMetaOpen(false)} title="关闭">
              <Icon name="close" size={12} />
            </button>
          </div>
          <div className="meta-field">
            <div className="meta-field-head">
              <span>备注</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => setMetaNotePreview((v) => !v)}
                disabled={!metaNote.trim()}
                title="支持 **粗体**、*斜体*、`代码`、- 列表、# 标题、[链接](url)"
              >
                {metaNotePreview ? '编辑' : '预览'}
              </button>
            </div>
            {metaNotePreview ? (
              <div
                className="note-preview"
                onClick={handlePreviewClick}
                dangerouslySetInnerHTML={{ __html: renderNoteHtml(metaNote) }}
              />
            ) : (
              <textarea
                value={metaNote}
                placeholder="记录补充说明，支持 Markdown 语法，会随文件保存并参与搜索"
                spellCheck={false}
                rows={4}
                onChange={(e) => setMetaNote(e.target.value)}
              />
            )}
          </div>
          <label className="meta-field">
            <span>超链接</span>
            <div className="meta-href-row">
              <input
                type="text"
                value={metaHref}
                placeholder="https://example.com"
                spellCheck={false}
                onChange={(e) => setMetaHref(e.target.value)}
              />
              <button
                className="link-btn"
                disabled={!metaHref.trim()}
                onClick={() => {
                  const u = metaHref.trim()
                  if (u) void window.api.openUrl(u)
                }}
                title="用系统浏览器打开该链接"
              >
                打开
              </button>
            </div>
            <span className="meta-hint">保存后：悬停 ≡ 徽标预览备注，点击 ≡ 重新编辑；双击 ↗ 徽标打开链接</span>
          </label>
          <label className="meta-field">
            <span>标签</span>
            <input
              type="text"
              value={metaLabels}
              placeholder="多个标签用逗号分隔，例如：重点, 待办"
              spellCheck={false}
              onChange={(e) => setMetaLabels(e.target.value)}
            />
          </label>
          <div className="meta-section">
            <label className="meta-check">
              <input type="checkbox" checked={metaTaskOn} onChange={(e) => setMetaTaskOn(e.target.checked)} />
              <span>任务型节点</span>
            </label>
            {metaTaskOn && (
              <div className="meta-task">
                <label className="meta-field">
                  <span>进度 {metaProgress}%</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={metaProgress}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      setMetaProgress(v)
                      setMetaTaskDone(v === 100)
                    }}
                  />
                </label>
                <div className="meta-row">
                  <label className="meta-field">
                    <span>负责人</span>
                    <input
                      type="text"
                      value={metaAssignee}
                      placeholder="例如：张三"
                      spellCheck={false}
                      onChange={(e) => setMetaAssignee(e.target.value)}
                    />
                  </label>
                  <label className="meta-field">
                    <span>截止日期</span>
                    <input type="date" value={metaDue} onChange={(e) => setMetaDue(e.target.value)} />
                  </label>
                </div>
                <label className="meta-check">
                  <input
                    type="checkbox"
                    checked={metaTaskDone}
                    onChange={(e) => {
                      const checked = e.target.checked
                      setMetaTaskDone(checked)
                      // 勾选完成时进度设为 100；取消完成时若进度仍为 100 则回落到 90，避免又被判定为完成
                      setMetaProgress((p) => (checked ? 100 : p >= 100 ? 90 : p))
                    }}
                  />
                  <span>已完成（节点上勾选框可快速切换）</span>
                </label>
              </div>
            )}
          </div>
          <div className="meta-section">
            <div className="meta-field-head">
              <span>图片</span>
              <div className="meta-inline-actions">
                <button className="link-btn" onClick={() => imageInputRef.current?.click()}>
                  {selected.image ? '更换图片' : '插入图片'}
                </button>
                {selected.image && (
                  <button
                    className="link-btn danger"
                    onClick={() => useStore.getState().setTopicImage(selected.id, null)}
                  >
                    移除
                  </button>
                )}
              </div>
            </div>
            {selected.image ? (
              <div className="meta-image-preview">
                <img src={selected.image.src} alt="节点图片" />
              </div>
            ) : (
              <span className="meta-hint">支持 PNG / JPEG / GIF / WebP，单张不超过 8 MB，会随 .xmind 一起保存</span>
            )}
            <input
              ref={imageInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              hidden
              onChange={(e) => void onImageFile(e)}
            />
          </div>

          <div className="meta-section">
            <div className="meta-field-head">
              <span>附件（{selected.attachments?.length || 0}）</span>
              <button className="link-btn" onClick={() => attachInputRef.current?.click()}>
                添加附件
              </button>
            </div>
            {selected.attachments?.length ? (
              <div className="meta-attach-list">
                {selected.attachments.map((att) => (
                  <div key={att.id} className="meta-attach-item">
                    <span className="meta-attach-name" title={att.name}>
                      {att.name}
                    </span>
                    <span className="meta-attach-size">{formatSize(att.size)}</span>
                    <button className="link-btn" onClick={() => void saveAttachment(att)}>
                      另存为
                    </button>
                    <button
                      className="link-btn danger"
                      onClick={() => useStore.getState().removeAttachment(selected.id, att.id)}
                    >
                      移除
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <span className="meta-hint">附件会随 .xmind 文件一起保存，可随时另存到本地</span>
            )}
            <input ref={attachInputRef} type="file" multiple hidden onChange={(e) => void onAttachFiles(e)} />
          </div>

          <div className="meta-actions">
            <button onClick={() => setMetaOpen(false)}>取消</button>
            <button className="primary" onClick={saveMeta}>
              保存
            </button>
          </div>
        </div>
      )}

      <MindMap />

      <div className="sheet-tabs">
        {doc.sheets.map((s) => (
          <div
            key={s.id}
            className={`sheet-tab${s.id === doc.activeSheetId ? ' active' : ''}`}
            onClick={() => useStore.getState().setActiveSheet(s.id)}
            onDoubleClick={() => setModal({ kind: 'rename-sheet', sheetId: s.id, text: s.title })}
            title="单击切换 · 双击重命名"
          >
            <span className="tab-title">{s.title}</span>
            {doc.sheets.length > 1 && (
              <button
                className="tab-close"
                onClick={(e) => {
                  e.stopPropagation()
                  useStore.getState().deleteSheet(s.id)
                }}
                title="删除画布"
              >
                <Icon name="close" size={11} />
              </button>
            )}
          </div>
        ))}
        <button className="sheet-add" onClick={() => useStore.getState().addSheet()} title="新建画布">
          <Icon name="plus" size={13} />
        </button>
        <div className="status-info">
          <span>
            {countTopics(sheet.root)} 个主题 · {STRUCTURE_LABELS[sheet.structure]}
          </span>
          <span className="autosave-info" title="已保存过的文件会定时自动保存，覆盖前自动生成 .xmind.bak 备份">
            {autoSave
              ? lastAutoSave
                ? `已自动保存 ${new Date(lastAutoSave).toLocaleTimeString('zh-CN', { hour12: false })}`
                : '自动保存已开启'
              : '自动保存已关闭'}
          </span>
          <button className="link-btn autosave-toggle" onClick={() => setAutoSave(!autoSave)}>
            {autoSave ? '关闭自动保存' : '开启自动保存'}
          </button>
        </div>
      </div>

      {modal && (
        <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && setModal(null)}>
          <div className="modal">
            <h3>{MODAL_TITLES[modal.kind]}</h3>
            {modal.kind === 'rename-sheet' ? (
              <input
                type="text"
                autoFocus
                value={modal.text}
                placeholder={MODAL_PLACEHOLDERS[modal.kind]}
                onChange={(e) => setModal({ ...modal, text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitModal()
                  if (e.key === 'Escape') setModal(null)
                }}
              />
            ) : (
              <textarea
                autoFocus
                value={modal.text}
                placeholder={MODAL_PLACEHOLDERS[modal.kind]}
                onChange={(e) => setModal({ ...modal, text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submitModal()
                  if (e.key === 'Escape') setModal(null)
                }}
              />
            )}
            <div className="modal-hint">
              {modal.kind === 'rename-sheet' ? 'Enter 确认 · Esc 取消' : 'Ctrl + Enter 确认 · Esc 取消'}
            </div>
            <div className="actions">
              <button onClick={() => setModal(null)}>取消</button>
              <button className="primary" onClick={submitModal} disabled={!modal.text.trim()}>
                {modal.kind === 'rename-sheet' ? '保存' : '添加'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
