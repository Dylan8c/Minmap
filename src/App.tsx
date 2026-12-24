import { useEffect, useState } from 'react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useStore } from './store'
import { THEMES, THEME_ORDER } from './lib/themes'
import type { LayoutMode, ThemeName } from './types'
import { getActiveSheet } from './lib/tree'
import Sidebar from './components/Sidebar'
import Editor from './components/Editor'
import Icon from './components/Icons'

const STRUCT_OPTIONS: { value: LayoutMode; label: string }[] = [
  { value: 'logical-right', label: '逻辑图（向右）' },
  { value: 'logical-left', label: '逻辑图（向左）' },
  { value: 'mindmap', label: '思维导图' },
  { value: 'org', label: '组织结构图' },
]

export default function App() {
  const init = useStore((s) => s.init)
  const ready = useStore((s) => s.ready)
  const doc = useStore((s) => s.doc)
  const hasDoc = useStore((s) => s.hasDoc)
  const savePrompt = useStore((s) => s.savePrompt)
  const answerSavePrompt = useStore((s) => s.answerSavePrompt)
  const tabs = useStore((s) => s.tabs)
  const activeTabId = useStore((s) => s.activeTabId)
  const switchTab = useStore((s) => s.switchTab)
  const closeTab = useStore((s) => s.closeTab)
  const fileLabel = useStore((s) => s.fileLabel)
  const dirty = useStore((s) => s.dirty)
  const theme = useStore((s) => s.theme)
  const sidebarOpen = useStore((s) => s.sidebarOpen)
  const past = useStore((s) => s.past)
  const future = useStore((s) => s.future)
  const newDoc = useStore((s) => s.newDoc)
  const openFromDialog = useStore((s) => s.openFromDialog)
  const openPath = useStore((s) => s.openPath)
  const save = useStore((s) => s.save)
  const undo = useStore((s) => s.undo)
  const redo = useStore((s) => s.redo)
  const setStructure = useStore((s) => s.setStructure)
  const setTheme = useStore((s) => s.setTheme)
  const toggleSidebar = useStore((s) => s.toggleSidebar)

  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    init()
  }, [init])

  // 关闭窗口前校验未保存的修改：弹出 保存 / 不保存 / 取消
  useEffect(() => {
    let unlisten: (() => void) | undefined
    let disposed = false
    const setup = async () => {
      try {
        const win = getCurrentWindow()
        const off = await win.onCloseRequested(async (event) => {
          const s = useStore.getState()
          if (!s.hasDoc || !s.dirty) return
          event.preventDefault()
          const ok = await s.ensureAllSaved()
          if (ok) {
            try {
              await win.destroy()
            } catch (err) {
              console.error('关闭窗口失败', err)
            }
          }
        })
        if (disposed) off()
        else unlisten = off
      } catch (err) {
        console.error('注册窗口关闭事件失败', err)
      }
    }
    setup()
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    document.title = `${dirty ? '● ' : ''}${fileLabel} - Minmap`
  }, [dirty, fileLabel])

  // 原生文件拖放（Tauri webview 事件）：拖入 .xmind 直接打开
  useEffect(() => {
    let unlisten: (() => void) | undefined
    let disposed = false
    const setup = async () => {
      try {
        const wv = getCurrentWebview()
        const off = await wv.onDragDropEvent((event) => {
          const p = event.payload
          if (p.type === 'enter' || p.type === 'over') {
            setDragging(true)
          } else if (p.type === 'drop') {
            setDragging(false)
            const paths: string[] = p.paths || []
            const xmind = paths.find((f) => f.toLowerCase().endsWith('.xmind'))
            if (xmind) openPath(xmind)
          } else if (p.type === 'leave') {
            setDragging(false)
          }
        })
        if (disposed) off()
        else unlisten = off
      } catch (err) {
        console.error('注册拖放事件失败', err)
      }
    }
    setup()
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [openPath])

  const sheet = getActiveSheet(doc)

  return (
    <div className="app">
      <header className="titlebar">
        <div className="brand">
          <span className="brand-mark">
            <Icon name="map" size={16} />
          </span>
          <span className="brand-name">Minmap</span>
        </div>

        <button
          className={`icon-text ghost${sidebarOpen ? ' on' : ''}`}
          onClick={toggleSidebar}
          title={sidebarOpen ? '隐藏侧栏' : '显示侧栏'}
        >
          <Icon name="sidebar" />
        </button>

        <div className="file-actions">
          <button onClick={() => newDoc()} title="新建脑图（Ctrl+N）">
            <Icon name="filePlus" />
            新建
          </button>
          <button onClick={() => openFromDialog()} title="打开 XMind 文件（Ctrl+O）">
            <Icon name="folderOpen" />
            打开
          </button>
          <button className="primary" onClick={() => save(false)} disabled={!hasDoc} title="保存（Ctrl+S）">
            <Icon name="save" />
            保存
          </button>
          <button onClick={() => save(true)} disabled={!hasDoc} title="另存为（Ctrl+Shift+S）">
            <Icon name="saveAs" />
            另存为
          </button>
        </div>

        <span className="topbar-divider" />

        <div className="history-actions">
          <button className="icon-btn" onClick={undo} disabled={past.length === 0} title="撤销（Ctrl+Z）">
            <Icon name="undo" />
          </button>
          <button className="icon-btn" onClick={redo} disabled={future.length === 0} title="重做（Ctrl+Y）">
            <Icon name="redo" />
          </button>
        </div>

        <div className="spacer" />

        {hasDoc && (
          <div className="select-field">
            <span className="select-label">结构</span>
            <select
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

        <div className="select-field theme-field">
          <span className={`theme-dot ${theme}`} />
          <select value={theme} onChange={(e) => setTheme(e.target.value as ThemeName)} title="界面与脑图配色主题">
            {THEME_ORDER.map((t) => (
              <option key={t} value={t}>
                {THEMES[t].label}
              </option>
            ))}
          </select>
        </div>
      </header>

      {hasDoc && tabs.length > 0 && (
        <div className="doc-tabs" role="tablist">
          {tabs.map((t) => {
            const active = t.id === activeTabId
            const label = active ? fileLabel : t.fileLabel
            const isDirty = active ? dirty : t.dirty
            return (
              <div
                key={t.id}
                className={`doc-tab${active ? ' active' : ''}`}
                role="tab"
                aria-selected={active}
                title={t.path || label}
                onClick={() => switchTab(t.id)}
              >
                <Icon name="map" size={13} />
                <span className="doc-tab-name">{label}</span>
                {isDirty && <span className="dirty-dot" title="有未保存的修改" />}
                <button
                  className="tab-close"
                  onClick={(e) => {
                    e.stopPropagation()
                    closeTab(t.id)
                  }}
                  title="关闭标签页（有修改会先询问是否保存）"
                >
                  <Icon name="close" size={11} />
                </button>
              </div>
            )
          })}
          <button className="doc-tab-add" onClick={() => newDoc()} title="新建标签页（Ctrl+N）">
            <Icon name="plus" size={13} />
          </button>
        </div>
      )}

      <div className="main">
        {sidebarOpen && <Sidebar />}
        <div className="workspace">
          {!ready ? (
            <div className="loading">正在加载…</div>
          ) : hasDoc ? (
            <Editor />
          ) : (
            <Welcome onOpen={() => openFromDialog()} onNew={() => newDoc()} />
          )}
        </div>
      </div>

      {dragging && (
        <div className="drop-overlay">
          <div className="drop-box">
            <Icon name="folderOpen" size={30} />
            <div>松开以打开 .xmind 文件</div>
            <span>支持 XMind 8 与 XMind 2020+ 格式</span>
          </div>
        </div>
      )}

      {savePrompt && (
        <div className="modal-mask" role="dialog" aria-modal="true">
          <div className="modal save-prompt">
            <h3>未保存的修改</h3>
            <p className="save-prompt-text">{savePrompt}</p>
            <div className="actions">
              <button onClick={() => answerSavePrompt('cancel')}>取消</button>
              <button className="danger" onClick={() => answerSavePrompt('discard')}>
                不保存
              </button>
              <button className="primary" onClick={() => answerSavePrompt('save')}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function Welcome({ onOpen, onNew }: { onOpen: () => void; onNew: () => void }) {
  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="welcome-mark">
          <Icon name="map" size={28} />
        </div>
        <div className="welcome-title">打开或新建一个 XMind 脑图</div>
        <div className="welcome-sub">支持 XMind 8 与 XMind 2020+ 格式，也可以把 .xmind 文件拖进窗口</div>
        <div className="welcome-actions">
          <button className="primary" onClick={onOpen}>
            <Icon name="folderOpen" />
            打开 XMind
          </button>
          <button onClick={onNew}>
            <Icon name="filePlus" />
            新建脑图
          </button>
        </div>
        <div className="welcome-tip">Ctrl + O 打开 · Ctrl + N 新建</div>
      </div>
    </div>
  )
}
