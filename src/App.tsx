import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useStore } from './store'
import { bytesToBase64 } from './lib/pdf'
import type { ReleaseInfo, UpdateInfo, VersionList } from './types'
import Sidebar from './components/Sidebar'
import Editor from './components/Editor'
import StylePicker from './components/StylePicker'
import TemplatePicker from './components/TemplatePicker'
import McpModal from './components/McpModal'
import SnapshotModal from './components/SnapshotModal'
import { applyMcpWrite } from './lib/mcpActions'
import { isMac, shortcutLabel } from './lib/platform'
import { renderReleaseNotesHtml } from './lib/richtext'
import Icon from './components/Icons'

const SHORTCUT_GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: '节点编辑',
    items: [
      ['Tab', '添加子节点'],
      ['Enter', '添加同级节点'],
      ['F2 / 双击', '编辑节点'],
      ['Shift + 拖动空白', '框选多个节点'],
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
      ['拖动节点', '自由摆放位置（下级跟随，多选可一起拖动）'],
      ['Alt + 拖动', '临时关闭对齐 / 网格吸附'],
      ['Ctrl + Shift + E', '全部展开'],
      ['Ctrl + Shift + C', '全部折叠'],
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

const GITHUB_REPO_URL = 'https://github.com/Dylan8c/Minmap'

/** 比较两个语义化版本号：a>b 返回 1，a<b 返回 -1，相等返回 0 */
function compareVersions(a: string, b: string): number {
  const pa = a.trim().replace(/^[vV]/, '').split('.').map((x) => parseInt(x, 10) || 0)
  const pb = b.trim().replace(/^[vV]/, '').split('.').map((x) => parseInt(x, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

export default function App() {
  const init = useStore((s) => s.init)
  const ready = useStore((s) => s.ready)
  const hasDoc = useStore((s) => s.hasDoc)
  const savePrompt = useStore((s) => s.savePrompt)
  const answerSavePrompt = useStore((s) => s.answerSavePrompt)
  const tabs = useStore((s) => s.tabs)
  const activeTabId = useStore((s) => s.activeTabId)
  const switchTab = useStore((s) => s.switchTab)
  const reorderTabs = useStore((s) => s.reorderTabs)
  const closeTab = useStore((s) => s.closeTab)
  const focusMode = useStore((s) => s.focusMode)
  const fileLabel = useStore((s) => s.fileLabel)
  const dirty = useStore((s) => s.dirty)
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
  const toggleSidebar = useStore((s) => s.toggleSidebar)

  const [dragging, setDragging] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [mcpOpen, setMcpOpen] = useState(false)
  const [snapshotOpen, setSnapshotOpen] = useState(false)
  const [fileMenuOpen, setFileMenuOpen] = useState(false)
  const fileMenuRef = useRef<HTMLDivElement>(null)
  const tabDragSuppressClickRef = useRef(false)
  const [tabDrag, setTabDrag] = useState<{ id: string; targetId: string | null } | null>(null)

  // 标签页拖拽排序：不使用 HTML5 drag 事件（WebView2 会被系统文件拖放拦截），改用鼠标事件实现
  const beginTabDrag = (e: ReactMouseEvent, tabId: string) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('.tab-close')) return
    const startX = e.clientX
    const startY = e.clientY
    let dragging = false

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.classList.remove('tab-reordering')
      setTabDrag(null)
    }

    const findTarget = (x: number): string | null => {
      const els = Array.from(document.querySelectorAll<HTMLElement>('.doc-tabs .doc-tab[data-tab-id]'))
      let bestId: string | null = null
      let bestDist = Infinity
      for (const el of els) {
        const id = el.dataset.tabId || ''
        if (!id || id === tabId) continue
        const r = el.getBoundingClientRect()
        const dist = Math.abs(x - (r.left + r.width / 2))
        if (dist < bestDist) {
          bestDist = dist
          bestId = id
        }
      }
      return bestId
    }

    const onMove = (ev: MouseEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return
        dragging = true
        document.body.classList.add('tab-reordering')
      }
      const targetId = findTarget(ev.clientX)
      setTabDrag({ id: tabId, targetId })
    }

    const onUp = (ev: MouseEvent) => {
      if (dragging) {
        tabDragSuppressClickRef.current = true
        window.setTimeout(() => {
          tabDragSuppressClickRef.current = false
        }, 0)
        const targetId = findTarget(ev.clientX)
        if (targetId && targetId !== tabId) reorderTabs(tabId, targetId)
      }
      cleanup()
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // 在线更新（便携版自动更新）
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [updateModalOpen, setUpdateModalOpen] = useState(false)
  const [updateChecking, setUpdateChecking] = useState(false)
  const [updateInstalling, setUpdateInstalling] = useState(false)
  const [updateProgress, setUpdateProgress] = useState('')
  const [updateError, setUpdateError] = useState('')
  const [versionList, setVersionList] = useState<VersionList | null>(null)
  const [selectedVersion, setSelectedVersion] = useState('')
  const autoUpdateChecked = useRef(false)

  const runUpdateCheck = async (manual: boolean) => {
    if (updateChecking || updateInstalling) return
    setUpdateChecking(true)
    const list = await window.api.listVersions()
    setUpdateChecking(false)
    if (list.error || !list.releases || list.releases.length === 0) {
      if (manual) useStore.setState({ notice: `检查更新失败：${list.error || '未获取到版本信息'}` })
      return
    }
    const cur = list.currentVersion || '0.1.0'
    const latest = list.releases[0]
    const newer = list.releases.find((r) => compareVersions(r.version, cur) > 0) || null
    setVersionList(list)
    setUpdateInfo({
      available: !!newer,
      currentVersion: cur,
      version: newer?.version || latest.version,
      name: newer?.name || latest.name,
      notes: newer?.notes || '',
      downloadUrl: null,
      assetName: null,
      size: 0,
      publishedAt: newer?.publishedAt || latest.publishedAt,
      offlineCheck: list.offlineCheck,
    })
    if (newer) {
      setSelectedVersion(newer.version)
      setUpdateError('')
      setUpdateModalOpen(true)
    } else if (manual) {
      // 当前版本已发布时选中自己；若当前是尚未发布的新版本，则选中列表中最新的已发布版本以展示说明
      const hasCurrent = list.releases.some((r) => r.version === cur)
      setSelectedVersion(hasCurrent ? cur : latest.version)
      setUpdateError('')
      setUpdateModalOpen(true)
      useStore.setState({
        notice: list.offlineCheck
          ? `当前已是最新版本 v${cur}（网络不可用，基于上次检查结果）`
          : `当前已是最新版本 v${cur}，可在弹窗中回退到历史版本`,
      })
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

  // 启动后检测程序目录是否仍为旧版命名（带版本号/portable），提示重命名为 Minmap-win-x64 并重启
  const folderMigrateChecked = useRef(false)
  useEffect(() => {
    if (!ready || folderMigrateChecked.current) return
    folderMigrateChecked.current = true
    const timer = setTimeout(async () => {
      try {
        const info = await window.api.legacyFolderInfo()
        if (!info) return
        const newName = info.newDir.split(/[\\/]/).pop() || 'Minmap-win-x64'
        const ok = window.confirm(
          `检测到程序所在文件夹仍为旧名称：\n${info.oldDir}\n\n是否重命名为 ${newName} 并自动重启应用？\n（重命名后，指向旧路径的快捷方式需要重新创建）`,
        )
        if (!ok) return
        await window.api.migrateLegacyFolder()
        await window.api.quitApp()
      } catch (err) {
        useStore.setState({ notice: `重命名程序文件夹失败：${String(err)}` })
      }
    }, 600)
    return () => clearTimeout(timer)
  }, [ready])

  const selectedRelease: ReleaseInfo | null =
    versionList?.releases.find((r) => r.version === selectedVersion) || null
  const selectedCmp =
    selectedRelease && versionList ? compareVersions(selectedRelease.version, versionList.currentVersion) : 0

  const startUpdate = async () => {
    if (!selectedRelease || !versionList || selectedCmp === 0 || updateInstalling) return
    const target = selectedRelease.version
    const isRollback = selectedCmp < 0
    setUpdateError('')
    setUpdateInstalling(true)
    setUpdateProgress('正在保存当前文档…')
    const saved = await useStore.getState().ensureAllSaved()
    if (!saved) {
      setUpdateInstalling(false)
      setUpdateProgress('')
      return
    }
    setUpdateProgress(isRollback ? `正在下载 v${target} 并准备回退…` : `正在下载 v${target} 并准备更新…`)
    try {
      await window.api.installVersion(selectedRelease.tag || `v${target}`)
      setUpdateProgress('更新已就绪，正在重启应用…')
      await new Promise((r) => setTimeout(r, 600))
      await window.api.quitApp()
    } catch (err) {
      setUpdateError(String(err instanceof Error ? err.message : err))
      setUpdateInstalling(false)
      setUpdateProgress('')
    }
  }

  // 顶部轻提示展示 10 秒后自动关闭
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => dismissNotice(), 10000)
    return () => clearTimeout(timer)
  }, [notice, dismissNotice])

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

  // 禁用 WebView 默认右键菜单（最近文件、标签页等界面元素）；输入框保留原生菜单，画布节点使用自定义菜单
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      const editable =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          !!target.closest('input, textarea, [contenteditable="true"]'))
      if (!editable) e.preventDefault()
    }
    window.addEventListener('contextmenu', onContextMenu)
    return () => window.removeEventListener('contextmenu', onContextMenu)
  }, [])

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
          if (!s.hasDoc || !s.tabs.some((t) => t.dirty)) return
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

  // MCP 写入请求：Rust 回环桥接通过事件转发，前端应用到当前文档后回传结果
  useEffect(() => {
    let unlisten: (() => void) | undefined
    let disposed = false
    const setup = async () => {
      try {
        const off = await listen<{ id: string; tool: string; args: unknown }>('mcp-request', (event) => {
          const { id, tool, args } = event.payload
          const res = applyMcpWrite(tool, args)
          void window.api.mcpRespond(id, res.ok, res.text ?? null, res.error ?? null)
        })
        if (disposed) off()
        else unlisten = off
      } catch {
        /* 事件监听失败时忽略 */
      }
    }
    void setup()
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    document.title = `${dirty ? '● ' : ''}${fileLabel} - Minmap`
  }, [dirty, fileLabel])

  // 打开命令行/文件关联传入的 .xmind；已有实例时由单实例插件转发后也会触发
  useEffect(() => {
    if (!ready) return
    let disposed = false
    let unlisten: (() => void) | undefined
    const consumePending = async () => {
      const file = await window.api.takeLaunchFile()
      if (file && !disposed) await openPath(file)
    }
    const setup = async () => {
      try {
        const off = await listen('open-file', () => {
          void consumePending()
        })
        if (disposed) {
          off()
          return
        }
        unlisten = off
      } catch (err) {
        console.error('监听打开文件事件失败', err)
      }
      await consumePending()
    }
    void setup()
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [ready, openPath])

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

  return (
    <div className={`app${focusMode ? ' focus-mode' : ''}`}>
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
                <kbd>{shortcutLabel('Ctrl+N')}</kbd>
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
                <kbd>{shortcutLabel('Ctrl+O')}</kbd>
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
                <kbd>{shortcutLabel('Ctrl+Shift+S')}</kbd>
              </button>
              <div className="file-menu-sep" />
              <button
                className="file-menu-item"
                role="menuitem"
                onClick={() => {
                  setFileMenuOpen(false)
                  setSnapshotOpen(true)
                }}
                title="查看并恢复本地自动保存的历史快照"
              >
                <Icon name="refresh" />
                <span className="file-menu-label">历史快照</span>
                <span className="file-menu-hint">自动保存</span>
              </button>
            </div>
          )}
        </div>

        <button
          className="primary topbar-save"
          onClick={() => save(false)}
          disabled={!hasDoc}
          title={`保存（${shortcutLabel('Ctrl+S')}）`}
        >
          <Icon name="save" />
          保存
        </button>

        <span className="topbar-divider" />

        <div className="history-actions">
          <button className="icon-btn" onClick={undo} disabled={past.length === 0} title={`撤销（${shortcutLabel('Ctrl+Z')}）`}>
            <Icon name="undo" />
          </button>
          <button className="icon-btn" onClick={redo} disabled={future.length === 0} title={`重做（${shortcutLabel('Ctrl+Y')}）`}>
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
          title="查看版本并检查更新 / 回退到历史版本"
        >
          {updateChecking
            ? '检查中…'
            : updateInfo?.available
              ? `发现 v${updateInfo.version}`
              : '检查更新'}
        </button>

        <button
          className="icon-btn github-btn"
          onClick={() => void window.api.openUrl(GITHUB_REPO_URL)}
          title="打开 GitHub 仓库"
        >
          <Icon name="github" size={16} />
        </button>

        <button
          className={`icon-btn mcp-btn${mcpOpen ? ' on' : ''}`}
          onClick={() => setMcpOpen(true)}
          title="MCP 服务：让 AI 模型读取当前思维导图内容"
        >
          <Icon name="mcp" size={16} />
        </button>

        <StylePicker />
      </header>

      {notice && (
        <div className="notice-banner" role="status" aria-live="polite" key={notice}>
          <span className="notice-icon">
            <Icon name="info" size={13} />
          </span>
          <span className="notice-text">{notice}</span>
          <button onClick={() => dismissNotice()} title="关闭提示（10 秒后自动关闭）" aria-label="关闭提示">
            <Icon name="close" size={11} />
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
                data-tab-id={t.id}
                className={`doc-tab${active ? ' active' : ''}${tabDrag?.id === t.id ? ' dragging' : ''}${tabDrag && tabDrag.id !== t.id && tabDrag.targetId === t.id ? ' tab-drop-target' : ''}`}
                role="tab"
                aria-selected={active}
                title={`${t.path || label}（按住拖动可调整标签页顺序）`}
                onMouseDown={(e) => beginTabDrag(e, t.id)}
                onClick={() => {
                  if (tabDragSuppressClickRef.current) return
                  switchTab(t.id)
                }}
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
          <button className="doc-tab-add" onClick={() => newDoc()} title={`新建标签页（${shortcutLabel('Ctrl+N')}）`}>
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
                        {isMac ? (
                          <kbd>{shortcutLabel(keys)}</kbd>
                        ) : (
                          keys.split(' + ').map((k, i) => (
                            <span key={i}>
                              {i > 0 && <span className="shortcut-plus">+</span>}
                              <kbd>{k}</kbd>
                            </span>
                          ))
                        )}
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

      {updateModalOpen && versionList && (
        <div
          className="modal-mask"
          role="dialog"
          aria-modal="true"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !updateInstalling) setUpdateModalOpen(false)
          }}
        >
          <div className="modal update-modal">
            <h3>版本管理</h3>
            <div className="update-versions">
              当前版本 v{versionList.currentVersion}
              {versionList.offlineCheck ? ' · 离线检查结果' : ' · 最多可回退 5 个版本'}
            </div>
            <div className="version-list" role="listbox" aria-label="可选版本">
              {versionList.releases.map((r, idx) => {
                const cmp = compareVersions(r.version, versionList.currentVersion)
                const active = r.version === selectedVersion
                return (
                  <button
                    key={r.version}
                    type="button"
                    className={`version-item${active ? ' selected' : ''}`}
                    onClick={() => {
                      if (updateInstalling) return
                      setSelectedVersion(r.version)
                      setUpdateError('')
                    }}
                    disabled={updateInstalling}
                  >
                    <span className="version-number">
                      v{r.version}
                      {idx === 0 ? ' · 最新' : ''}
                    </span>
                    {r.publishedAt && <span className="version-date">{r.publishedAt.slice(0, 10)}</span>}
                    <span className={`version-tag ${cmp > 0 ? 'up' : cmp < 0 ? 'down' : 'current'}`}>
                      {cmp === 0 ? '当前版本' : cmp > 0 ? '升级' : '回退'}
                    </span>
                  </button>
                )
              })}
            </div>
            {selectedRelease?.notes && (
              <div
                className="update-notes"
                dangerouslySetInnerHTML={{ __html: renderReleaseNotesHtml(selectedRelease.notes) }}
              />
            )}
            {selectedRelease && selectedCmp !== 0 && (
              <div className="update-meta">
                {selectedCmp > 0 ? `将升级到 v${selectedRelease.version}` : `将回退到 v${selectedRelease.version}`}
                ，点击下方按钮会自动保存文档、下载并重启应用。
              </div>
            )}
            {updateError && <div className="update-error">{updateError}</div>}
            {updateInstalling && (
              <div className="update-progress">
                <span className="update-spinner" />
                {updateProgress}
              </div>
            )}
            <div className="actions">
              <button onClick={() => setUpdateModalOpen(false)} disabled={updateInstalling}>
                关闭
              </button>
              <button
                className="primary"
                onClick={() => void startUpdate()}
                disabled={updateInstalling || !selectedRelease || selectedCmp === 0}
              >
                {updateInstalling
                  ? selectedCmp < 0
                    ? '正在回退…'
                    : '正在更新…'
                  : selectedCmp < 0
                    ? `回退到 v${selectedVersion}`
                    : selectedCmp > 0
                      ? `升级到 v${selectedVersion}`
                      : '当前版本'}
              </button>
            </div>
          </div>
        </div>
      )}

      {templateOpen && <TemplatePicker onClose={() => setTemplateOpen(false)} />}

      {mcpOpen && <McpModal onClose={() => setMcpOpen(false)} />}

      {snapshotOpen && <SnapshotModal onClose={() => setSnapshotOpen(false)} />}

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
  const recent = useStore((s) => s.recent)
  const openPath = useStore((s) => s.openPath)
  const quickRecent = recent.slice(0, 5)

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
        <div className="welcome-tip">{shortcutLabel('Ctrl + O')} 打开 · {shortcutLabel('Ctrl + N')} 新建 · 也可直接把 .xmind 拖进窗口</div>

        {quickRecent.length > 0 && (
          <div className="welcome-recent">
            <span className="welcome-section-label">最近文件</span>
            <div className="welcome-recent-list">
              {quickRecent.map((r) => (
                <button
                  key={r.path}
                  className="welcome-recent-item"
                  title={r.path}
                  onClick={() => {
                    if (r.exists === false) {
                      useStore.setState({ notice: `文件不存在或已被移动，无法打开：${r.path}` })
                      return
                    }
                    void openPath(r.path)
                  }}
                >
                  <Icon name="map" size={13} />
                  <span className="welcome-recent-name">{r.name}</span>
                  <span className="welcome-recent-path">{r.path}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
