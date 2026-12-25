import { useEffect, useRef, useState } from 'react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useStore } from './store'
import { THEMES, THEME_ORDER } from './lib/themes'
import { bytesToBase64 } from './lib/pdf'
import type { LayoutMode, UpdateInfo } from './types'
import { getActiveSheet } from './lib/tree'
import Sidebar from './components/Sidebar'
import Editor from './components/Editor'
import StylePicker from './components/StylePicker'
import TemplatePicker from './components/TemplatePicker'
import Icon from './components/Icons'

const STRUCT_OPTIONS: { value: LayoutMode; label: string }[] = [
  { value: 'logical-right', label: '逻辑图（向右）' },
  { value: 'logical-left', label: '逻辑图（向左）' },
  { value: 'mindmap', label: '思维导图' },
  { value: 'org', label: '组织结构图' },
]

const SHORTCUT_GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: '节点编辑',
    items: [
      ['Tab', '添加子节点'],
      ['Enter', '添加同级节点'],
      ['F2 / 双击', '编辑节点'],
      ['Delete', '删除节点'],
      ['右键节点', '打开节点菜单'],
    ],
  },
  {
    title: '复制与查找',
    items: [
      ['Ctrl + C', '复制节点'],
      ['Ctrl + X', '剪切节点'],
      ['Ctrl + V', '粘贴节点'],
      ['Ctrl + F', '查找 / 替换'],
    ],
  },
  {
    title: '布局与位置',
    items: [
      ['Ctrl + Shift + E', '全部展开'],
      ['Ctrl + Shift + C', '全部折叠'],
      ['↑ ↓ ← →', '微调节点位置（8px）'],
      ['Shift + 方向键', '加大步长移动（24px）'],
      ['Alt + 方向键', '精细微调（1px）'],
    ],
  },
  {
    title: '文件与历史',
    items: [
      ['Ctrl + Z / Y', '撤销 / 重做'],
      ['Ctrl + S', '保存'],
      ['Ctrl + Shift + S', '另存为'],
      ['Ctrl + O / N', '打开 / 新建'],
      ['Ctrl + W', '关闭当前标签页'],
      ['Ctrl + Tab', '切换标签页'],
    ],
  },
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
  const notice = useStore((s) => s.notice)
  const dismissNotice = useStore((s) => s.dismissNotice)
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
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [fileMenuOpen, setFileMenuOpen] = useState(false)
  const fileMenuRef = useRef<HTMLDivElement>(null)

  // 在线更新（便携版自动更新）
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [updateModalOpen, setUpdateModalOpen] = useState(false)
  const [updateChecking, setUpdateChecking] = useState(false)
  const [updateInstalling, setUpdateInstalling] = useState(false)
  const [updateProgress, setUpdateProgress] = useState('')
  const [updateError, setUpdateError] = useState('')
  const autoUpdateChecked = useRef(false)

  const runUpdateCheck = async (manual: boolean) => {
    if (updateChecking || updateInstalling) return
    setUpdateChecking(true)
    const info = await window.api.checkUpdate()
    setUpdateChecking(false)
    if (info.error) {
      if (manual) useStore.setState({ notice: `检查更新失败：${info.error}` })
      return
    }
    setUpdateInfo(info)
    if (info.available) {
      setUpdateError('')
      setUpdateModalOpen(true)
    } else if (manual) {
      useStore.setState({ notice: `当前已是最新版本 v${info.currentVersion || '0.1.0'}` })
    }
  }

  useEffect(() => {
    if (!ready || autoUpdateChecked.current) return
    autoUpdateChecked.current = true
    const timer = setTimeout(() => {
      void runUpdateCheck(false)
    }, 2500)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  const startUpdate = async () => {
    if (!updateInfo?.downloadUrl || updateInstalling) return
    setUpdateError('')
    setUpdateInstalling(true)
    setUpdateProgress('正在保存当前文档…')
    const saved = await useStore.getState().ensureAllSaved()
    if (!saved) {
      setUpdateInstalling(false)
      setUpdateProgress('')
      return
    }
    setUpdateProgress('正在下载更新包并准备替换文件…')
    try {
      await window.api.installUpdate(updateInfo.downloadUrl, updateInfo.version)
      setUpdateProgress('更新已就绪，正在重启应用…')
      await new Promise((r) => setTimeout(r, 600))
      await window.api.quitApp()
    } catch (err) {
      setUpdateError(String(err instanceof Error ? err.message : err))
      setUpdateInstalling(false)
      setUpdateProgress('')
    }
  }

  useEffect(() => {
    if (!shortcutsOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShortcutsOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shortcutsOpen])

  // 文件菜单：点击外部或按 Esc 关闭
  useEffect(() => {
    if (!fileMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (fileMenuRef.current && !fileMenuRef.current.contains(e.target as Node)) setFileMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFileMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [fileMenuOpen])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      // 欢迎页没有 Editor 的快捷键监听，这里补上 Ctrl+N / Ctrl+O
      if (mod && !useStore.getState().hasDoc) {
        if (key === 'n') {
          e.preventDefault()
          newDoc()
          return
        }
        if (key === 'o') {
          e.preventDefault()
          openFromDialog()
          return
        }
      }
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '?') {
        e.preventDefault()
        setShortcutsOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [newDoc, openFromDialog])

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

        <span className="topbar-divider" />

        <div className="file-menu-wrap" ref={fileMenuRef}>
          <button
            className={`file-menu-btn${fileMenuOpen ? ' on' : ''}`}
            onClick={() => setFileMenuOpen((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={fileMenuOpen}
            title="文件操作：新建 / 模板 / 打开 / 导入大纲 / 另存为"
          >
            <Icon name="folderOpen" />
            文件
            <Icon name="chevronDown" size={12} style={{ opacity: 0.55 }} />
          </button>
          {fileMenuOpen && (
            <div className="file-menu" role="menu">
              <button
                className="file-menu-item"
                role="menuitem"
                onClick={() => {
                  setFileMenuOpen(false)
                  newDoc()
                }}
              >
                <Icon name="filePlus" />
                <span className="file-menu-label">新建</span>
                <kbd>Ctrl+N</kbd>
              </button>
              <button
                className="file-menu-item"
                role="menuitem"
                onClick={() => {
                  setFileMenuOpen(false)
                  setTemplateOpen(true)
                }}
                title="从模板新建（周报 / 读书笔记 / 项目拆解 / OKR / 会议纪要）"
              >
                <Icon name="layers" />
                <span className="file-menu-label">从模板新建</span>
              </button>
              <button
                className="file-menu-item"
                role="menuitem"
                onClick={() => {
                  setFileMenuOpen(false)
                  openFromDialog()
                }}
              >
                <Icon name="folderOpen" />
                <span className="file-menu-label">打开</span>
                <kbd>Ctrl+O</kbd>
              </button>
              <button
                className="file-menu-item"
                role="menuitem"
                onClick={() => {
                  setFileMenuOpen(false)
                  void useStore.getState().importOutline()
                }}
              >
                <Icon name="fileText" />
                <span className="file-menu-label">导入大纲</span>
                <span className="file-menu-hint">Markdown / OPML</span>
              </button>
              <div className="file-menu-sep" />
              <button
                className="file-menu-item"
                role="menuitem"
                disabled={!hasDoc}
                onClick={() => {
                  setFileMenuOpen(false)
                  save(true)
                }}
              >
                <Icon name="saveAs" />
                <span className="file-menu-label">另存为</span>
                <kbd>Ctrl+Shift+S</kbd>
              </button>
            </div>
          )}
        </div>

        <button className="primary topbar-save" onClick={() => save(false)} disabled={!hasDoc} title="保存（Ctrl+S）">
          <Icon name="save" />
          保存
        </button>

        <span className="topbar-divider" />

        <div className="history-actions">
          <button className="icon-btn" onClick={undo} disabled={past.length === 0} title="撤销（Ctrl+Z）">
            <Icon name="undo" />
          </button>
          <button className="icon-btn" onClick={redo} disabled={future.length === 0} title="重做（Ctrl+Y）">
            <Icon name="redo" />
          </button>
          <button className="icon-btn" onClick={() => setShortcutsOpen(true)} title="快捷键一览（?）">
            <Icon name="shortcut" />
          </button>
        </div>

        <div className="spacer" />

        <button
          className={`update-check-btn${updateInfo?.available ? ' has-update' : ''}`}
          onClick={() => void runUpdateCheck(true)}
          disabled={updateChecking || updateInstalling}
          title="从 GitHub Release 检查新版本"
        >
          {updateChecking
            ? '检查中…'
            : updateInfo?.available
              ? `发现 v${updateInfo.version}`
              : '检查更新'}
        </button>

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
          <select value={theme} onChange={(e) => setTheme(e.target.value)} title="界面与脑图配色主题">
            {THEME_ORDER.map((t) => (
              <option key={t} value={t}>
                {THEMES[t].label}
              </option>
            ))}
          </select>
        </div>

        <StylePicker />
      </header>

      {notice && (
        <div className="notice-banner" role="status">
          <span>{notice}</span>
          <button onClick={() => dismissNotice()} title="知道了">
            <Icon name="close" size={12} />
          </button>
        </div>
      )}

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
            <Welcome onOpen={() => openFromDialog()} onNew={() => newDoc()} onTemplate={() => setTemplateOpen(true)} />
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

      {shortcutsOpen && (
        <div className="modal-mask" role="dialog" aria-modal="true" onMouseDown={(e) => e.target === e.currentTarget && setShortcutsOpen(false)}>
          <div className="modal shortcuts-modal">
            <div className="shortcuts-head">
              <h3>快捷键一览</h3>
              <button className="shortcuts-close" onClick={() => setShortcutsOpen(false)} title="关闭（Esc）">
                <Icon name="close" size={14} />
              </button>
            </div>
            <div className="shortcuts-grid">
              {SHORTCUT_GROUPS.map((group) => (
                <div key={group.title} className="shortcut-group">
                  <div className="shortcut-group-title">{group.title}</div>
                  {group.items.map(([keys, desc]) => (
                    <div key={desc} className="shortcut-row">
                      <span className="shortcut-keys">
                        {keys.split(' + ').map((k, i) => (
                          <span key={i}>
                            {i > 0 && <span className="shortcut-plus">+</span>}
                            <kbd>{k}</kbd>
                          </span>
                        ))}
                      </span>
                      <span className="shortcut-desc">{desc}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div className="shortcuts-foot">按 Esc 或点击空白处关闭</div>
          </div>
        </div>
      )}

      {updateModalOpen && updateInfo && (
        <div
          className="modal-mask"
          role="dialog"
          aria-modal="true"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !updateInstalling) setUpdateModalOpen(false)
          }}
        >
          <div className="modal update-modal">
            <h3>发现新版本 v{updateInfo.version}</h3>
            <div className="update-versions">
              当前版本 v{updateInfo.currentVersion} → 最新版本 v{updateInfo.version}
            </div>
            {updateInfo.notes && <pre className="update-notes">{updateInfo.notes}</pre>}
            <div className="update-meta">
              {updateInfo.assetName ? `更新包：${updateInfo.assetName}` : ''}
              {updateInfo.size > 0 ? ` · ${(updateInfo.size / 1024 / 1024).toFixed(1)} MB` : ''}
              <div>点击「立即更新」会自动下载并重启应用，替换为最新版本。</div>
            </div>
            {updateError && <div className="update-error">{updateError}</div>}
            {updateInstalling && (
              <div className="update-progress">
                <span className="update-spinner" />
                {updateProgress}
              </div>
            )}
            <div className="actions">
              <button onClick={() => setUpdateModalOpen(false)} disabled={updateInstalling}>
                稍后
              </button>
              <button
                className="primary"
                onClick={() => void startUpdate()}
                disabled={updateInstalling || !updateInfo.downloadUrl}
              >
                {updateInstalling ? '正在更新…' : '立即更新'}
              </button>
            </div>
          </div>
        </div>
      )}

      {templateOpen && <TemplatePicker onClose={() => setTemplateOpen(false)} />}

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

function Welcome({
  onOpen,
  onNew,
  onTemplate,
}: {
  onOpen: () => void
  onNew: () => void
  onTemplate: () => void
}) {
  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="welcome-mark">
          <Icon name="map" size={28} />
        </div>
        <div className="welcome-title">打开或新建一个 XMind 脑图</div>
        <div className="welcome-actions">
          <button className="primary" onClick={onOpen}>
            <Icon name="folderOpen" />
            打开 XMind
          </button>
          <button onClick={onNew}>
            <Icon name="filePlus" />
            新建脑图
          </button>
          <button onClick={onTemplate}>
            <Icon name="layers" />
            从模板开始
          </button>
        </div>
        <div className="welcome-tip">Ctrl + O 打开 · Ctrl + N 新建</div>
      </div>
    </div>
  )
}
