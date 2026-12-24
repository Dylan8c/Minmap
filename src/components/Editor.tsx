import { useEffect, useRef, useState } from 'react'
import type { LayoutMode, Topic } from '../types'
import { useStore, selectedTopicOf } from '../store'
import { countTopics, getActiveSheet } from '../lib/tree'
import { COLOR_SWATCHES, ICON_CHOICES } from '../lib/themes'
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
  const addChild = useStore((s) => s.addChild)
  const addSibling = useStore((s) => s.addSibling)
  const deleteTopic = useStore((s) => s.deleteTopic)
  const toggleCollapse = useStore((s) => s.toggleCollapse)
  const setTopicStyle = useStore((s) => s.setTopicStyle)
  const setTopicIcon = useStore((s) => s.setTopicIcon)
  const expandToLevel = useStore((s) => s.expandToLevel)

  const [modal, setModal] = useState<ModalState | null>(null)
  const modalRef = useRef<ModalState | null>(null)
  modalRef.current = modal
  const [iconPickerOpen, setIconPickerOpen] = useState(false)
  const iconPickerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!iconPickerOpen) return
    const onDown = (e: MouseEvent) => {
      if (iconPickerRef.current && !iconPickerRef.current.contains(e.target as Node)) setIconPickerOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [iconPickerOpen])

  const sheet = getActiveSheet(doc)
  const selected: Topic | null = selectedTopicOf({ doc, selectedId })
  const isRoot = !!selected && selected.id === sheet.root.id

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
        <button onClick={openAddChild} title="添加子节点（Tab）">
          <Icon name="plus" />
          子节点
        </button>
        <button onClick={openAddSibling} title="添加同级节点（Enter）">
          <Icon name="layers" />
          同级
        </button>
        <button onClick={openEdit} title="编辑节点（F2 / 双击节点）">
          <Icon name="edit" />
          编辑
        </button>
        <button className="danger" onClick={handleDelete} disabled={isRoot} title="删除节点及其子节点（Delete）">
          <Icon name="trash" />
          删除
        </button>
        <button
          onClick={() => selected && toggleCollapse(selected.id)}
          disabled={!selected || selected.children.length === 0 || !!selected.collapsed}
          title="折叠该节点的子节点"
        >
          <Icon name="chevronDown" />
          折叠
        </button>
        <select
          className="toolbar-select"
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

        <span className="toolbar-sep" />

        <div className="swatches" title="节点填充色">
          {COLOR_SWATCHES.map((c) => (
            <button
              key={c}
              className={`swatch${selected?.style?.fill === c ? ' on' : ''}`}
              style={{ background: c }}
              onClick={() => selected && setTopicStyle(selected.id, { fill: c })}
              title="设置填充色"
            />
          ))}
          <button
            className={`swatch swatch-default${!selected?.style?.fill ? ' on' : ''}`}
            onClick={() => selected && setTopicStyle(selected.id, { fill: undefined })}
            title="恢复主题默认配色"
          />
        </div>

        <span className="toolbar-sep" />

        <div className="swatches text-swatches" title="字体颜色">
          {COLOR_SWATCHES.map((c) => (
            <button
              key={c}
              className={`swatch text-swatch${selected?.style?.color === c ? ' on' : ''}`}
              style={{ color: c }}
              onClick={() => selected && setTopicStyle(selected.id, { color: c })}
              title="设置字体颜色"
            >
              A
            </button>
          ))}
          <button
            className={`swatch text-swatch text-swatch-default${!selected?.style?.color ? ' on' : ''}`}
            onClick={() => selected && setTopicStyle(selected.id, { color: undefined })}
            title="恢复默认字体颜色"
          >
            A
          </button>
        </div>

        <span className="toolbar-sep" />

        <div className="icon-picker-wrap" ref={iconPickerRef}>
          <button
            className={iconPickerOpen ? 'on' : ''}
            onClick={() => setIconPickerOpen((v) => !v)}
            disabled={!selected}
            title="为节点添加图标"
          >
            <span className="icon-glyph">{selected?.icon || '☺'}</span>
            图标
          </button>
          {iconPickerOpen && selected && (
            <div className="icon-picker">
              <div className="icon-grid">
                {ICON_CHOICES.map((ic) => (
                  <button
                    key={ic}
                    className={`icon-choice${selected.icon === ic ? ' on' : ''}`}
                    onClick={() => {
                      setTopicIcon(selected.id, ic)
                      setIconPickerOpen(false)
                    }}
                    title="设置图标"
                  >
                    {ic}
                  </button>
                ))}
              </div>
              <button
                className="icon-clear"
                disabled={!selected.icon}
                onClick={() => {
                  setTopicIcon(selected.id, null)
                  setIconPickerOpen(false)
                }}
              >
                清除图标
              </button>
            </div>
          )}
        </div>

        <span className="toolbar-sep" />

        <div className="style-group">
          <button className={`fmt-btn${selected?.style?.bold ? ' on' : ''}`} onClick={() => toggleStyleFlag('bold')} title="加粗">
            <b>B</b>
          </button>
          <button className={`fmt-btn${selected?.style?.italic ? ' on' : ''}`} onClick={() => toggleStyleFlag('italic')} title="斜体">
            <i>I</i>
          </button>
          <button className="fmt-btn" onClick={() => changeFontSize(-1)} title="缩小字号">
            A－
          </button>
          <button className="fmt-btn" onClick={() => changeFontSize(1)} title="增大字号">
            A＋
          </button>
          <button
            className="link-btn"
            disabled={!selected || !selected.style}
            onClick={() => selected && setTopicStyle(selected.id, null)}
            title="清除该节点的全部自定义样式"
          >
            清除样式
          </button>
        </div>
      </div>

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
          {countTopics(sheet.root)} 个主题 · {STRUCTURE_LABELS[sheet.structure]}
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
