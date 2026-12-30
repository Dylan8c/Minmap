import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { LayoutMode, Topic, TopicAttachment } from '../types'
import { useStore, selectedTopicOf } from '../store'
import { countTopics, findTopic, getActiveSheet } from '../lib/tree'
import { renderNoteHtml } from '../lib/richtext'
import { useT } from '../lib/i18n'
import MindMap from './MindMap'
import Icon from './Icons'
import DatePicker from './DatePicker'

type ModalState = { kind: 'rename-sheet'; sheetId: string; text: string }

const STRUCTURE_LABELS: Record<LayoutMode, [zh: string, en: string]> = {
  'logical-right': ['逻辑图（向右）', 'Logic chart (right)'],
  'logical-left': ['逻辑图（向左）', 'Logic chart (left)'],
  mindmap: ['思维导图', 'Mind map'],
  org: ['组织结构图', 'Org chart'],
  timeline: ['时间轴', 'Timeline'],
  fishbone: ['鱼骨图', 'Fishbone'],
}

export default function Editor() {
  const t = useT()
  const doc = useStore((s) => s.doc)
  const selectedId = useStore((s) => s.selectedId)
  const expandAll = useStore((s) => s.expandAll)
  const collapseAll = useStore((s) => s.collapseAll)
  const setTopicMeta = useStore((s) => s.setTopicMeta)
  const metaRequest = useStore((s) => s.metaRequest)
  const lastAutoSave = useStore((s) => s.lastAutoSave)
  const autoSave = useStore((s) => s.autoSave)
  const autoSaveError = useStore((s) => s.autoSaveError)
  const setAutoSave = useStore((s) => s.setAutoSave)

  const [modal, setModal] = useState<ModalState | null>(null)
  const modalRef = useRef<ModalState | null>(null)
  modalRef.current = modal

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
  // 附件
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
    if (!metaOpen) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      // 点击样式面板（含开关按钮与弹层）不关闭备注面板，两个浮层可同时保留
      if (target?.closest('.style-picker-wrap')) return
      if (metaRef.current && !metaRef.current.contains(e.target as Node)) setMetaOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [metaOpen])

  const sheet = getActiveSheet(doc)
  const selected: Topic | null = selectedTopicOf({ doc, selectedId })

  const applyMetaFields = (t: Topic | null) => {
    setMetaNote(t?.note || '')
    setMetaHref(t?.href || '')
    setMetaLabels((t?.labels || []).join(', '))
    setMetaTaskOn(!!t?.task)
    setMetaTaskDone(!!t?.task?.done)
    setMetaProgress(typeof t?.task?.progress === 'number' ? t.task.progress : t?.task?.done ? 100 : 0)
    setMetaAssignee(t?.task?.assignee || '')
    setMetaDue(t?.task?.due || '')
  }

  // 选中节点变化时同步属性面板字段（仅切换节点时同步，避免编辑中被覆盖）
  useEffect(() => {
    applyMetaFields(selected)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id])

  // 右键「备注 / 链接 / 标签」请求打开面板：每次都从最新节点数据同步，避免快捷勾选后进度滞后
  useEffect(() => {
    if (!metaRequest) return
    if (lastMetaReqRef.current === metaRequest.nonce) return
    lastMetaReqRef.current = metaRequest.nonce
    const st = useStore.getState()
    const cur = getActiveSheet(st.doc)
    const t = findTopic(cur.root, metaRequest.id)
    if (!t) return
    applyMetaFields(t)
    setMetaOpen(true)
  }, [metaRequest])

  /** Tab / Enter 直接新增节点并进入内联编辑（不弹窗） */
  const addChildInline = () => {
    const s = useStore.getState()
    const topic = selectedTopicOf(s)
    if (!topic) return
    const id = s.addChild(topic.id, t('新主题', 'New Topic'))
    if (id) s.requestEdit(id)
  }

  const addSiblingInline = () => {
    const s = useStore.getState()
    const topic = selectedTopicOf(s)
    if (!topic) return
    const id = s.addSibling(topic.id, t('新主题', 'New Topic'))
    if (id) s.requestEdit(id)
  }

  const openEdit = () => {
    const s = useStore.getState()
    const t = selectedTopicOf(s)
    if (!t) return
    s.requestEdit(t.id)
  }

  const handleDelete = () => {
    const s = useStore.getState()
    const curSheet = getActiveSheet(s.doc)
    const ids = (s.selectedIds?.length ? s.selectedIds : s.selectedId ? [s.selectedId] : []).filter(
      (id) => id !== curSheet.root.id,
    )
    if (ids.length === 0) return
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
    if (total === 0) return
    const children = total - topCount
    if (children > 0) {
      const first = findTopic(curSheet.root, ids[0])
      const msg =
        topCount > 1
          ? t(
              `删除选中的 ${topCount} 个节点及其 ${children} 个子节点？可通过撤销恢复。`,
              `Delete ${topCount} selected topics and their ${children} subtopics? You can undo this.`,
            )
          : t(
              `删除「${first?.title || ''}」及其 ${children} 个子节点？可通过撤销恢复。`,
              `Delete "${first?.title || ''}" and its ${children} subtopics? You can undo this.`,
            )
      if (!window.confirm(msg)) return
    }
    s.deleteTopics(ids)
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
      // 页面内有选中的文本（如 MCP 记录、提示文案）时，复制 / 剪切交给浏览器原生行为
      const hasTextSelection = !!window.getSelection()?.toString()
      if (mod) {
        if (typing && (key === 'z' || key === 'y' || key === 'c' || key === 'x' || key === 'v' || key === 'a')) return
        if ((key === 'c' || key === 'x') && !e.shiftKey && hasTextSelection) return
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
        addChildInline()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        addSiblingInline()
      } else if (e.key === 'F2') {
        e.preventDefault()
        openEdit()
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        handleDelete()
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
    setSheetTitleSafe(modal.sheetId, text)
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
      reader.onerror = () => reject(new Error(t('读取文件失败', 'Failed to read file')))
      reader.readAsDataURL(file)
    })

  const resizeSelectedImage = (targetWidth: number) => {
    if (!selected?.image?.src) return
    const curW = selected.image.width || 180
    const curH = selected.image.height || 120
    const ratio = curW > 0 && curH > 0 ? curW / curH : 1.5
    const width = Math.max(80, Math.min(360, targetWidth))
    const height = Math.max(48, Math.min(320, Math.round(width / ratio)))
    useStore.getState().setTopicImage(selected.id, { ...selected.image, width, height })
  }

  const onAttachFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (!selected || files.length === 0) return
    const list: TopicAttachment[] = []
    for (const file of files) {
      if (file.size > MAX_FILE) {
        window.alert(t(`「${file.name}」超过 8 MB，已跳过`, `"${file.name}" exceeds 8 MB and was skipped`))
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
        window.alert(t(`读取「${file.name}」失败`, `Failed to read "${file.name}"`))
      }
    }
    if (list.length) useStore.getState().addAttachments(selected.id, list)
  }

  const saveAttachment = async (att: TopicAttachment) => {
    const b64 = (att.data || '').split(',')[1]
    if (!b64) {
      window.alert(t('该附件没有可保存的内容', 'This attachment has no content to save'))
      return
    }
    const ext = (att.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin'
    const name = att.name.replace(/\.[^.]+$/, '')
    const res = await window.api.exportFile({ base64: b64, name, ext, filterLabel: t('附件', 'Attachment') })
    if (!res.ok && !res.canceled) window.alert(res.error || t('保存附件失败', 'Failed to save attachment'))
  }

  const formatSize = (size?: number) => {
    if (!size || size <= 0) return ''
    if (size < 1024) return `${size} B`
    if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
    return `${(size / 1024 / 1024).toFixed(1)} MB`
  }

  const saveMeta = () => {
    if (!selected) return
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

  return (
    <div className="editor-area">
      {metaOpen && selected && (
        <div className="meta-panel" ref={metaRef} onMouseDown={(e) => e.stopPropagation()}>
          <div className="meta-head">
            <span>{t('节点属性', 'Topic properties')}</span>
            <span className="meta-topic" title={selected.title}>
              {selected.title || t('未命名', 'Untitled')}
            </span>
            <button className="meta-close" onClick={() => setMetaOpen(false)} title={t('关闭', 'Close')}>
              <Icon name="close" size={12} />
            </button>
          </div>
          <div className="meta-body">
          <div className="meta-field">
            <div className="meta-field-head">
              <span>{t('备注', 'Notes')}</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => setMetaNotePreview((v) => !v)}
                disabled={!metaNote.trim()}
                title={t(
                  '支持 **粗体**、*斜体*、`代码`、- 列表、# 标题、[链接](url)',
                  'Supports **bold**, *italic*, `code`, - lists, # headings, [link](url)',
                )}
              >
                {metaNotePreview ? t('编辑', 'Edit') : t('预览', 'Preview')}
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
                placeholder={t(
                  '记录补充说明，支持 Markdown 语法，会随文件保存并参与搜索',
                  'Add extra notes. Markdown is supported; saved with the file and included in search',
                )}
                spellCheck={false}
                rows={4}
                onChange={(e) => setMetaNote(e.target.value)}
              />
            )}
          </div>
          <label className="meta-field">
            <span>{t('超链接', 'Hyperlink')}</span>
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
                title={t('用系统浏览器打开该链接', 'Open this link in the system browser')}
              >
                {t('打开', 'Open')}
              </button>
            </div>
            <span className="meta-hint">
              {t(
                '保存后：悬停 ≡ 徽标预览备注，点击 ≡ 重新编辑；双击 ↗ 徽标打开链接',
                'After saving: hover the ≡ badge to preview the note, click ≡ to edit again; double-click the ↗ badge to open the link',
              )}
            </span>
          </label>
          <label className="meta-field">
            <span>{t('标签', 'Labels')}</span>
            <input
              type="text"
              value={metaLabels}
              placeholder={t('多个标签用逗号分隔，例如：重点, 待办', 'Separate multiple labels with commas, e.g. Important, To-do')}
              spellCheck={false}
              onChange={(e) => setMetaLabels(e.target.value)}
            />
          </label>
          <div className="meta-section">
            <label className="meta-check">
              <input type="checkbox" checked={metaTaskOn} onChange={(e) => setMetaTaskOn(e.target.checked)} />
              <span>{t('任务型节点', 'Task topic')}</span>
            </label>
            {metaTaskOn && (
              <div className="meta-task">
                <label className="meta-field">
                  <span>
                    {t('进度', 'Progress')} {metaProgress}%
                  </span>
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
                    <span>{t('负责人', 'Assignee')}</span>
                    <input
                      type="text"
                      value={metaAssignee}
                      placeholder={t('例如：张三', 'e.g. John Doe')}
                      spellCheck={false}
                      onChange={(e) => setMetaAssignee(e.target.value)}
                    />
                  </label>
                  <div className="meta-field">
                    <span>{t('截止日期', 'Due date')}</span>
                    <DatePicker value={metaDue} onChange={setMetaDue} />
                  </div>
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
                  <span>{t('已完成（节点上勾选框可快速切换）', 'Completed (you can also toggle the checkbox on the topic)')}</span>
                </label>
              </div>
            )}
          </div>
          <div className="meta-section">
            <div className="meta-field-head">
              <span>{t('图片', 'Image')}</span>
              <div className="meta-inline-actions">
                <button
                  className="link-btn"
                  onClick={() => void useStore.getState().insertImageFromDialog(selected.id)}
                >
                  {selected.image ? t('更换图片', 'Replace image') : t('插入图片', 'Insert image')}
                </button>
                {selected.image && (
                  <button
                    className="link-btn danger"
                    onClick={() => useStore.getState().setTopicImage(selected.id, null)}
                  >
                    {t('移除', 'Remove')}
                  </button>
                )}
              </div>
            </div>
            {selected.image ? (
              <>
                <div className="meta-image-preview">
                  <img src={selected.image.src} alt={t('节点图片', 'Topic image')} />
                </div>
                <div className="meta-image-sizes">
                  <span className="meta-hint">{t('显示尺寸', 'Display size')}</span>
                  <div className="meta-inline-actions">
                    {[
                      { label: t('小', 'S'), w: 120 },
                      { label: t('中', 'M'), w: 200 },
                      { label: t('大', 'L'), w: 300 },
                    ].map((preset) => (
                      <button
                        key={preset.w}
                        type="button"
                        className={`meta-size-chip${Math.abs((selected.image?.width || 0) - preset.w) <= 15 ? ' on' : ''}`}
                        onClick={() => resizeSelectedImage(preset.w)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <span className="meta-hint">
                {t(
                  '支持 PNG / JPEG / GIF / WebP（≤ 8 MB），也可直接粘贴截图或拖拽图片到节点上',
                  'Supports PNG / JPEG / GIF / WebP (≤ 8 MB); you can also paste screenshots or drag images onto a topic',
                )}
              </span>
            )}
          </div>

          <div className="meta-section">
            <div className="meta-field-head">
              <span>
                {t(
                  `附件（${selected.attachments?.length || 0}）`,
                  `Attachments (${selected.attachments?.length || 0})`,
                )}
              </span>
              <button className="link-btn" onClick={() => attachInputRef.current?.click()}>
                {t('添加附件', 'Add attachment')}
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
                      {t('另存为', 'Save as')}
                    </button>
                    <button
                      className="link-btn danger"
                      onClick={() => useStore.getState().removeAttachment(selected.id, att.id)}
                    >
                      {t('移除', 'Remove')}
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <span className="meta-hint">
                {t(
                  '附件会随 .xmind 文件一起保存，可随时另存到本地',
                  'Attachments are saved with the .xmind file and can be saved locally anytime',
                )}
              </span>
            )}
            <input ref={attachInputRef} type="file" multiple hidden onChange={(e) => void onAttachFiles(e)} />
          </div>
          </div>

          <div className="meta-actions">
            <button onClick={() => setMetaOpen(false)}>{t('取消', 'Cancel')}</button>
            <button className="primary" onClick={saveMeta}>
              {t('保存', 'Save')}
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
            title={t('单击切换 · 双击重命名', 'Click to switch · Double-click to rename')}
          >
            <span className="tab-title">{s.title}</span>
            {doc.sheets.length > 1 && (
              <button
                className="tab-close"
                onClick={(e) => {
                  e.stopPropagation()
                  useStore.getState().deleteSheet(s.id)
                }}
                title={t('删除画布', 'Delete canvas')}
              >
                <Icon name="close" size={11} />
              </button>
            )}
          </div>
        ))}
        <button className="sheet-add" onClick={() => useStore.getState().addSheet()} title={t('新建画布', 'New canvas')}>
          <Icon name="plus" size={13} />
        </button>
        <div className="status-info">
          <span>
            {t(
              `${countTopics(sheet.root)} 个主题`,
              `${countTopics(sheet.root)} ${countTopics(sheet.root) === 1 ? 'topic' : 'topics'}`,
            )}{' '}
            · {t(...STRUCTURE_LABELS[sheet.structure])}
          </span>
          <span
            className="autosave-info"
            title={t(
              '已保存过的文件在停止编辑约 1.5 秒后自动写回原文件，另有 45 秒兜底；覆盖前自动生成 .xmind.bak 备份',
              'Saved files are written back automatically about 1.5 seconds after you stop editing (with a 45-second fallback); an .xmind.bak backup is created before overwriting',
            )}
          >
            {autoSaveError
              ? t('自动保存失败，请手动保存', 'Auto-save failed, please save manually')
              : autoSave
                ? lastAutoSave
                  ? t(
                      `已自动保存 ${new Date(lastAutoSave).toLocaleTimeString('zh-CN', { hour12: false })}`,
                      `Auto-saved ${new Date(lastAutoSave).toLocaleTimeString('zh-CN', { hour12: false })}`,
                    )
                  : t('自动保存已开启', 'Auto-save enabled')
                : t('自动保存已关闭', 'Auto-save disabled')}
          </span>
          <button className="link-btn autosave-toggle" onClick={() => setAutoSave(!autoSave)}>
            {autoSave ? t('关闭自动保存', 'Disable auto-save') : t('开启自动保存', 'Enable auto-save')}
          </button>
        </div>
      </div>

      {modal && (
        <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && setModal(null)}>
          <div className="modal">
            <h3>{t('重命名画布', 'Rename canvas')}</h3>
            <input
              type="text"
              autoFocus
              value={modal.text}
              placeholder={t('输入画布名称', 'Enter canvas name')}
              onChange={(e) => setModal({ ...modal, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitModal()
                if (e.key === 'Escape') setModal(null)
              }}
            />
            <div className="modal-hint">{t('Enter 确认 · Esc 取消', 'Enter to confirm · Esc to cancel')}</div>
            <div className="actions">
              <button onClick={() => setModal(null)}>{t('取消', 'Cancel')}</button>
              <button className="primary" onClick={submitModal} disabled={!modal.text.trim()}>
                {t('保存', 'Save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
