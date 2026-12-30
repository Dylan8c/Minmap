import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useStore } from './store'
import { bytesToBase64 } from './lib/pdf'
import { isImageFilePath } from './lib/images'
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
import { useT } from './lib/i18n'

const SHORTCUT_GROUPS: { title: string; titleEn: string; items: [string, string, string][] }[] = [
  {
    title: '节点编辑',
    titleEn: 'Node Editing',
    items: [
      ['Tab', '添加子节点', 'Add child node'],
      ['Enter', '添加同级节点', 'Add sibling node'],
      ['F2 / 双击', '编辑节点', 'Edit node'],
      ['Shift + 拖动空白', '框选多个节点', 'Box-select multiple nodes'],
      ['Delete', '删除节点', 'Delete node'],
      ['右键节点', '打开节点菜单', 'Open node menu'],
    ],
  },
  {
    title: '复制与查找',
    titleEn: 'Copy & Find',
    items: [
      ['Ctrl + C', '复制节点', 'Copy node'],
      ['Ctrl + X', '剪切节点', 'Cut node'],
      ['Ctrl + V', '粘贴节点或图片', 'Paste node or image'],
      ['Ctrl + F', '查找 / 替换', 'Find / Replace'],
    ],
  },
  {
    title: '布局与位置',
    titleEn: 'Layout & Position',
    items: [
      ['拖动节点', '自由摆放位置（下级跟随，多选可一起拖动）', 'Place nodes freely (children follow; multi-select moves together)'],
      ['Alt + 拖动', '临时关闭对齐 / 网格吸附', 'Temporarily disable alignment / grid snapping'],
      ['Ctrl + Shift + E', '全部展开', 'Expand all'],
      ['Ctrl + Shift + C', '全部折叠', 'Collapse all'],
    ],
  },
  {
    title: '文件与历史',
    titleEn: 'File & History',
    items: [
      ['Ctrl + Z / Y', '撤销 / 重做', 'Undo / Redo'],
      ['Ctrl + S', '保存', 'Save'],
      ['Ctrl + Shift + S', '另存为', 'Save as'],
      ['Ctrl + O / N', '打开 / 新建', 'Open / New'],
      ['Ctrl + W', '关闭当前标签页', 'Close current tab'],
      ['Ctrl + Tab', '切换标签页', 'Switch tabs'],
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
  const t = useT()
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

  const [dragMode, setDragMode] = useState<'xmind' | 'image' | null>(null)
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
      const errMsg = list.error || t('未获取到版本信息', 'No version information available')
      if (manual) useStore.setState({ notice: t(`检查更新失败：${errMsg}`, `Failed to check for updates: ${errMsg}`) })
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
          ? t(`当前已是最新版本 v${cur}（网络不可用，基于上次检查结果）`, `You are already on the latest version v${cur} (network unavailable, based on the last check)`)
          : t(`当前已是最新版本 v${cur}，可在弹窗中回退到历史版本`, `You are already on the latest version v${cur}; you can roll back to a previous version in the dialog`),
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
          t(
            `检测到程序所在文件夹仍为旧名称：\n${info.oldDir}\n\n是否重命名为 ${newName} 并自动重启应用？\n（重命名后，指向旧路径的快捷方式需要重新创建）`,
            `The program folder still uses the old name:\n${info.oldDir}\n\nRename it to ${newName} and restart the app automatically?\n(Shortcuts pointing to the old path will need to be recreated)`,
          ),
        )
        if (!ok) return
        await window.api.migrateLegacyFolder()
        await window.api.quitApp()
      } catch (err) {
        useStore.setState({ notice: t(`重命名程序文件夹失败：${String(err)}`, `Failed to rename the program folder: ${String(err)}`) })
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
    setUpdateProgress(t('正在保存当前文档…', 'Saving current document…'))
    const saved = await useStore.getState().ensureAllSaved()
    if (!saved) {
      setUpdateInstalling(false)
      setUpdateProgress('')
      return
    }
    setUpdateProgress(
      isRollback
        ? t(`正在下载 v${target} 并准备回退…`, `Downloading v${target} and preparing rollback…`)
        : t(`正在下载 v${target} 并准备更新…`, `Downloading v${target} and preparing update…`),
    )
    try {
      await window.api.installVersion(selectedRelease.tag || `v${target}`)
      setUpdateProgress(t('更新已就绪，正在重启应用…', 'Update ready, restarting app…'))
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
              // 退出前把最终状态写入草稿，避免留下已被丢弃的未保存内容
              await s.flushDraft()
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

  // 原生文件拖放（Tauri webview 事件）：拖入 .xmind 直接打开；拖入图片插入到落点节点或当前选中节点
  useEffect(() => {
    let unlisten: (() => void) | undefined
    let disposed = false
    const findDroppedTopicId = (pos?: { x: number; y: number }): string | undefined => {
      if (!pos) return undefined
      const canvas = document.querySelector<HTMLCanvasElement>('.map-wrap canvas')
      const state = (
        window as unknown as {
          __xmindLayout?: {
            layout: { boxes: { x: number; y: number; w: number; h: number; topic: { id: string } }[] }
            transform: { x: number; y: number; k: number }
          }
        }
      ).__xmindLayout
      if (!canvas || !state) return undefined
      const rect = canvas.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      const cx = pos.x / dpr
      const cy = pos.y / dpr
      if (cx < rect.left || cx > rect.right || cy < rect.top || cy > rect.bottom) return undefined
      const wx = (cx - rect.left - state.transform.x) / state.transform.k
      const wy = (cy - rect.top - state.transform.y) / state.transform.k
      const boxes = state.layout.boxes
      for (let i = boxes.length - 1; i >= 0; i--) {
        const b = boxes[i]
        if (wx >= b.x && wx <= b.x + b.w && wy >= b.y && wy <= b.y + b.h) {
          return b.topic.id
        }
      }
      return undefined
    }
    const setup = async () => {
      try {
        const wv = getCurrentWebview()
        const off = await wv.onDragDropEvent((event) => {
          const p = event.payload
          if (p.type === 'enter') {
            const paths: string[] = p.paths || []
            if (paths.some((f) => f.toLowerCase().endsWith('.xmind'))) {
              setDragMode('xmind')
            } else if (useStore.getState().hasDoc && paths.some((f) => isImageFilePath(f))) {
              setDragMode('image')
            } else {
              setDragMode('xmind')
            }
          } else if (p.type === 'over') {
            setDragMode((prev) => prev || 'xmind')
          } else if (p.type === 'drop') {
            setDragMode(null)
            const paths: string[] = p.paths || []
            const xmind = paths.find((f) => f.toLowerCase().endsWith('.xmind'))
            if (xmind) {
              openPath(xmind)
              return
            }
            const img = paths.find((f) => isImageFilePath(f))
            if (img && useStore.getState().hasDoc) {
              const targetId = findDroppedTopicId(p.position)
              void useStore.getState().insertImageFromFile(img, targetId)
            }
          } else if (p.type === 'leave') {
            setDragMode(null)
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
          title={sidebarOpen ? t('隐藏侧栏', 'Hide sidebar') : t('显示侧栏', 'Show sidebar')}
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
            title={t('文件操作：新建 / 模板 / 打开 / 导入大纲 / 另存为', 'File actions: New / Templates / Open / Import outline / Save as')}
          >
            <Icon name="folderOpen" />
            {t('文件', 'File')}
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
                <span className="file-menu-label">{t('新建', 'New')}</span>
                <kbd>{shortcutLabel('Ctrl+N')}</kbd>
              </button>
              <button
                className="file-menu-item"
                role="menuitem"
                onClick={() => {
                  setFileMenuOpen(false)
                  setTemplateOpen(true)
                }}
                title={t('从模板新建（周报 / 读书笔记 / 项目拆解 / OKR / 会议纪要）', 'New from template (Weekly Report / Reading Notes / Project Breakdown / OKR / Meeting Minutes)')}
              >
                <Icon name="layers" />
                <span className="file-menu-label">{t('从模板新建', 'New from Template')}</span>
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
                <span className="file-menu-label">{t('打开', 'Open')}</span>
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
                <span className="file-menu-label">{t('导入大纲', 'Import Outline')}</span>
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
                <span className="file-menu-label">{t('另存为', 'Save As')}</span>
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
                title={t('查看并恢复本地自动保存的历史快照', 'View and restore local autosaved snapshots')}
              >
                <Icon name="refresh" />
                <span className="file-menu-label">{t('历史快照', 'Snapshots')}</span>
                <span className="file-menu-hint">{t('自动保存', 'Autosaved')}</span>
              </button>
            </div>
          )}
        </div>

        <button
          className="primary topbar-save"
          onClick={() => save(false)}
          disabled={!hasDoc}
          title={t(`保存（${shortcutLabel('Ctrl+S')}）`, `Save (${shortcutLabel('Ctrl+S')})`)}
        >
          <Icon name="save" />
          {t('保存', 'Save')}
        </button>

        <span className="topbar-divider" />

        <div className="history-actions">
          <button className="icon-btn" onClick={undo} disabled={past.length === 0} title={t(`撤销（${shortcutLabel('Ctrl+Z')}）`, `Undo (${shortcutLabel('Ctrl+Z')})`)}>
            <Icon name="undo" />
          </button>
          <button className="icon-btn" onClick={redo} disabled={future.length === 0} title={t(`重做（${shortcutLabel('Ctrl+Y')}）`, `Redo (${shortcutLabel('Ctrl+Y')})`)}>
            <Icon name="redo" />
          </button>
          <button className="icon-btn" onClick={() => setShortcutsOpen(true)} title={t('快捷键一览（?）', 'Keyboard shortcuts (?)')}>
            <Icon name="shortcut" />
          </button>
        </div>

        {hasDoc && (
          <>
            <span className="topbar-divider" />
            <button
              className="topbar-image-btn"
              onClick={() => void useStore.getState().insertImageFromDialog()}
              title={t(
                `为当前节点插入图片（也支持 ${shortcutLabel('Ctrl+V')} 粘贴截图或拖入图片文件）`,
                `Insert image into selected topic (or press ${shortcutLabel('Ctrl+V')} to paste / drag & drop image files)`,
              )}
            >
              <Icon name="image" />
              {t('插图', 'Image')}
            </button>
          </>
        )}

        <div className="spacer" />

        <button
          className={`update-check-btn${updateInfo?.available ? ' has-update' : ''}`}
          onClick={() => void runUpdateCheck(true)}
          disabled={updateChecking || updateInstalling}
          title={t('查看版本并检查更新 / 回退到历史版本', 'View versions, check for updates / roll back to a previous version')}
        >
          {updateChecking
            ? t('检查中…', 'Checking…')
            : updateInfo?.available
              ? t(`发现 v${updateInfo.version}`, `v${updateInfo.version} available`)
              : t('检查更新', 'Check for Updates')}
        </button>

        <button
          className="icon-btn github-btn"
          onClick={() => void window.api.openUrl(GITHUB_REPO_URL)}
          title={t('打开 GitHub 仓库', 'Open GitHub repository')}
        >
          <Icon name="github" size={16} />
        </button>

        <button
          className={`icon-btn mcp-btn${mcpOpen ? ' on' : ''}`}
          onClick={() => setMcpOpen(true)}
          title={t('MCP 服务：让 AI 模型读取当前思维导图内容', 'MCP service: let AI models read the current mind map')}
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
          <button onClick={() => dismissNotice()} title={t('关闭提示（10 秒后自动关闭）', 'Dismiss notice (auto-closes after 10 seconds)')} aria-label={t('关闭提示', 'Dismiss notice')}>
            <Icon name="close" size={11} />
          </button>
        </div>
      )}

      {hasDoc && tabs.length > 0 && (
        <div className="doc-tabs" role="tablist">
          {tabs.map((tab) => {
            const active = tab.id === activeTabId
            const label = active ? fileLabel : tab.fileLabel
            const isDirty = active ? dirty : tab.dirty
            return (
              <div
                key={tab.id}
                data-tab-id={tab.id}
                className={`doc-tab${active ? ' active' : ''}${tabDrag?.id === tab.id ? ' dragging' : ''}${tabDrag && tabDrag.id !== tab.id && tabDrag.targetId === tab.id ? ' tab-drop-target' : ''}`}
                role="tab"
                aria-selected={active}
                title={t(`${tab.path || label}（按住拖动可调整标签页顺序）`, `${tab.path || label} (drag to reorder tabs)`)}
                onMouseDown={(e) => beginTabDrag(e, tab.id)}
                onClick={() => {
                  if (tabDragSuppressClickRef.current) return
                  switchTab(tab.id)
                }}
              >
                <Icon name="map" size={13} />
                <span className="doc-tab-name">{label}</span>
                {isDirty && <span className="dirty-dot" title={t('有未保存的修改', 'Unsaved changes')} />}
                <button
                  className="tab-close"
                  onClick={(e) => {
                    e.stopPropagation()
                    closeTab(tab.id)
                  }}
                  title={t('关闭标签页（有修改会先询问是否保存）', 'Close tab (you will be asked to save changes first)')}
                >
                  <Icon name="close" size={11} />
                </button>
              </div>
            )
          })}
          <button className="doc-tab-add" onClick={() => newDoc()} title={t(`新建标签页（${shortcutLabel('Ctrl+N')}）`, `New tab (${shortcutLabel('Ctrl+N')})`)}>
            <Icon name="plus" size={13} />
          </button>
        </div>
      )}

      <div className="main">
        {sidebarOpen && <Sidebar />}
        <div className="workspace">
          {!ready ? (
            <div className="loading">{t('正在加载…', 'Loading…')}</div>
          ) : hasDoc ? (
            <Editor />
          ) : (
            <Welcome onOpen={() => openFromDialog()} onNew={() => newDoc()} onTemplate={() => setTemplateOpen(true)} />
          )}
        </div>
      </div>

      {dragMode && (
        <div className="drop-overlay">
          <div className="drop-box">
            <Icon name={dragMode === 'image' ? 'image' : 'folderOpen'} size={30} />
            <div>
              {dragMode === 'image'
                ? t('松开以插入图片到节点', 'Drop to insert image into topic')
                : t('松开以打开 .xmind 文件', 'Drop to open the .xmind file')}
            </div>
            <span>
              {dragMode === 'image'
                ? t('支持 PNG / JPEG / GIF / WebP，拖到具体节点上可直接插入该节点', 'Supports PNG / JPEG / GIF / WebP — drop on a specific topic or canvas')
                : t('支持 XMind 8 与 XMind 2020+ 格式', 'Supports XMind 8 and XMind 2020+ formats')}
            </span>
          </div>
        </div>
      )}

      {shortcutsOpen && (
        <div className="modal-mask" role="dialog" aria-modal="true" onMouseDown={(e) => e.target === e.currentTarget && setShortcutsOpen(false)}>
          <div className="modal shortcuts-modal">
            <div className="shortcuts-head">
              <h3>{t('快捷键一览', 'Keyboard Shortcuts')}</h3>
              <button className="shortcuts-close" onClick={() => setShortcutsOpen(false)} title={t('关闭（Esc）', 'Close (Esc)')}>
                <Icon name="close" size={14} />
              </button>
            </div>
            <div className="shortcuts-grid">
              {SHORTCUT_GROUPS.map((group) => (
                <div key={group.title} className="shortcut-group">
                  <div className="shortcut-group-title">{t(group.title, group.titleEn)}</div>
                  {group.items.map(([keys, desc, descEn]) => (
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
                      <span className="shortcut-desc">{t(desc, descEn)}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div className="shortcuts-foot">{t('按 Esc 或点击空白处关闭', 'Press Esc or click outside to close')}</div>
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
            <h3>{t('版本管理', 'Version Management')}</h3>
            <div className="update-versions">
              {t('当前版本', 'Current version')} v{versionList.currentVersion}
              {versionList.offlineCheck ? t(' · 离线检查结果', ' · Offline check result') : t(' · 最多可回退 5 个版本', ' · Up to 5 versions available for rollback')}
            </div>
            <div className="version-list" role="listbox" aria-label={t('可选版本', 'Available versions')}>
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
                      {idx === 0 ? t(' · 最新', ' · Latest') : ''}
                    </span>
                    {r.publishedAt && <span className="version-date">{r.publishedAt.slice(0, 10)}</span>}
                    <span className={`version-tag ${cmp > 0 ? 'up' : cmp < 0 ? 'down' : 'current'}`}>
                      {cmp === 0 ? t('当前版本', 'Current') : cmp > 0 ? t('升级', 'Upgrade') : t('回退', 'Rollback')}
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
                {t(
                  `${selectedCmp > 0 ? `将升级到 v${selectedRelease.version}` : `将回退到 v${selectedRelease.version}`}，点击下方按钮会自动保存文档、下载并重启应用。`,
                  `Will ${selectedCmp > 0 ? 'upgrade to' : 'roll back to'} v${selectedRelease.version}. Clicking the button below will automatically save the document, download, and restart the app.`,
                )}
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
                {t('关闭', 'Close')}
              </button>
              <button
                className="primary"
                onClick={() => void startUpdate()}
                disabled={updateInstalling || !selectedRelease || selectedCmp === 0}
              >
                {updateInstalling
                  ? selectedCmp < 0
                    ? t('正在回退…', 'Rolling back…')
                    : t('正在更新…', 'Updating…')
                  : selectedCmp < 0
                    ? t(`回退到 v${selectedVersion}`, `Roll back to v${selectedVersion}`)
                    : selectedCmp > 0
                      ? t(`升级到 v${selectedVersion}`, `Upgrade to v${selectedVersion}`)
                      : t('当前版本', 'Current version')}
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
            <h3>{t('未保存的修改', 'Unsaved Changes')}</h3>
            <p className="save-prompt-text">{savePrompt}</p>
            <div className="actions">
              <button onClick={() => answerSavePrompt('cancel')}>{t('取消', 'Cancel')}</button>
              <button className="danger" onClick={() => answerSavePrompt('discard')}>
                {t('不保存', "Don't Save")}
              </button>
              <button className="primary" onClick={() => answerSavePrompt('save')}>
                {t('保存', 'Save')}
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
  const t = useT()
  const recent = useStore((s) => s.recent)
  const openPath = useStore((s) => s.openPath)
  const quickRecent = recent.slice(0, 5)

  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="welcome-mark">
          <Icon name="map" size={28} />
        </div>
        <div className="welcome-title">{t('打开或新建一个 XMind 脑图', 'Open or create an XMind mind map')}</div>
        <div className="welcome-actions">
          <button className="primary" onClick={onOpen}>
            <Icon name="folderOpen" />
            {t('打开 XMind', 'Open XMind')}
          </button>
          <button onClick={onNew}>
            <Icon name="filePlus" />
            {t('新建脑图', 'New Mind Map')}
          </button>
          <button onClick={onTemplate}>
            <Icon name="layers" />
            {t('从模板开始', 'Start from Template')}
          </button>
        </div>
        <div className="welcome-tip">{t(`${shortcutLabel('Ctrl + O')} 打开 · ${shortcutLabel('Ctrl + N')} 新建 · 也可直接把 .xmind 拖进窗口`, `${shortcutLabel('Ctrl + O')} to open · ${shortcutLabel('Ctrl + N')} to create · or drag a .xmind file into the window`)}</div>

        {quickRecent.length > 0 && (
          <div className="welcome-recent">
            <span className="welcome-section-label">{t('最近文件', 'Recent Files')}</span>
            <div className="welcome-recent-list">
              {quickRecent.map((r) => (
                <button
                  key={r.path}
                  className="welcome-recent-item"
                  title={r.path}
                  onClick={() => {
                    if (r.exists === false) {
                      useStore.setState({ notice: t(`文件不存在或已被移动，无法打开：${r.path}`, `File does not exist or has been moved and cannot be opened: ${r.path}`) })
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
