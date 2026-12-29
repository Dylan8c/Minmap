import { useEffect, useState } from 'react'
import { useStore } from '../store'
import type { McpCallLog, McpInfo, Topic } from '../types'
import Icon from './Icons'
import { useT } from '../lib/i18n'

function countTopics(t: Topic): number {
  return 1 + (t.children || []).reduce((acc, c) => acc + countTopics(c), 0)
}

const TOOL_GROUPS: {
  key: 'read' | 'ui' | 'write'
  label: string
  labelEn: string
  tools: { name: string; desc: string; descEn: string }[]
}[] = [
  {
    key: 'read',
    label: '读取',
    labelEn: 'Read',
    tools: [
      { name: 'read_mindmap', desc: '读取导图内容（默认当前文件，可用 file 指定其他已打开文件或 all）', descEn: 'Read mind map content (current file by default; use file to specify another open file or all)' },
      { name: 'list_sheets', desc: '列出所有已打开的导图文件及其画布与节点数量', descEn: 'List all open mind map files with their sheet and node counts' },
      { name: 'search_topics', desc: '按关键词搜索标题、备注、标签与负责人，支持跨已打开文件', descEn: 'Search titles, notes, labels and assignees by keyword across open files' },
    ],
  },
  {
    key: 'ui',
    label: '界面定位',
    labelEn: 'View Locate',
    tools: [{ name: 'set_view', desc: '在画布中定位并选中指定节点（不改内容，无需可写权限）', descEn: 'Locate and select a node on the canvas (no content change, no write permission needed)' }],
  },
  {
    key: 'write',
    label: '写入',
    labelEn: 'Write',
    tools: [
      { name: 'create_topic', desc: '创建子节点，可带备注、标签、任务', descEn: 'Create a child topic with optional note, labels and task' },
      { name: 'update_topic', desc: '修改标题、备注、标签、任务与样式', descEn: 'Update title, note, labels, task and style' },
      { name: 'move_topic', desc: '移动节点到其他位置', descEn: 'Move a topic to another position' },
      { name: 'delete_topic', desc: '删除节点及其子节点', descEn: 'Delete a topic and its children' },
      { name: 'create_outline', desc: '用 Markdown 大纲批量创建子树（单次撤销）', descEn: 'Batch-create a subtree from a Markdown outline (single undo)' },
      { name: 'apply_template', desc: '按模板新建画布并切换', descEn: 'Create a new sheet from a template and switch to it' },
    ],
  },
]

function formatLogTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function toolDisplayName(tool: string, tr: (zh: string, en: string) => string): string {
  return tool === 'initialize' ? tr('AI 连接', 'AI connection') : tool
}

export default function McpModal({ onClose }: { onClose: () => void }) {
  const t = useT()
  const doc = useStore((s) => s.doc)
  const hasDoc = useStore((s) => s.hasDoc)
  const fileLabel = useStore((s) => s.fileLabel)
  const [info, setInfo] = useState<McpInfo | null>(null)
  const [allowWrite, setAllowWrite] = useState(false)
  const [savingWrite, setSavingWrite] = useState(false)
  const [copied, setCopied] = useState(false)
  const [tab, setTab] = useState<'tools' | 'logs'>('tools')
  // 工具分组默认全部收起
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [logs, setLogs] = useState<McpCallLog[]>([])
  const [logsLoading, setLogsLoading] = useState(false)
  const [clearingLogs, setClearingLogs] = useState(false)
  const [confirmClearLogs, setConfirmClearLogs] = useState(false)
  const [clearLogsError, setClearLogsError] = useState('')

  useEffect(() => {
    let alive = true
    void window.api.mcpInfo().then((res) => {
      if (alive) setInfo(res)
    })
    void window.api.mcpGetSettings().then((res) => {
      if (alive) setAllowWrite(res.allowWrite)
    })
    return () => {
      alive = false
    }
  }, [])

  const refreshLogs = async () => {
    setLogsLoading(true)
    const list = await window.api.mcpCallLog()
    setLogs(list)
    setLogsLoading(false)
  }

  const clearLogs = async () => {
    if (clearingLogs || logs.length === 0) return
    setClearLogsError('')
    setConfirmClearLogs(true)
  }

  const doClearLogs = async () => {
    if (clearingLogs) return
    setClearingLogs(true)
    setClearLogsError('')
    try {
      await window.api.mcpClearCallLog()
      setLogs([])
      setConfirmClearLogs(false)
    } catch (err) {
      setClearLogsError(
        t(
          `清空调用记录失败：${err instanceof Error ? err.message : String(err)}`,
          `Failed to clear call logs: ${err instanceof Error ? err.message : String(err)}`,
        ),
      )
    } finally {
      setClearingLogs(false)
    }
  }

  useEffect(() => {
    if (tab !== 'logs') return
    void refreshLogs()
    const timer = window.setInterval(() => {
      void window.api.mcpCallLog().then(setLogs)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [tab])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const sheets = doc.sheets || []
  const nodeCount = hasDoc ? sheets.reduce((acc, s) => acc + countTopics(s.root), 0) : 0

  const copyConfig = async () => {
    if (!info) return
    await window.api.clipboardWriteText(info.configJson)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  const toggleWrite = async () => {
    if (savingWrite) return
    const next = !allowWrite
    setSavingWrite(true)
    const res = await window.api.mcpSetSettings(next)
    setAllowWrite(res.allowWrite)
    setSavingWrite(false)
  }

  const toggleGroup = (key: string) => {
    setExpanded((cur) => ({ ...cur, [key]: !cur[key] }))
  }

  const allExpanded = TOOL_GROUPS.every((g) => !!expanded[g.key])
  const toggleAllGroups = () => {
    if (allExpanded) {
      setExpanded({})
    } else {
      setExpanded(Object.fromEntries(TOOL_GROUPS.map((g) => [g.key, true])))
    }
  }

  return (
    <div
      className="modal-mask"
      role="dialog"
      aria-modal="true"
      aria-label={t('MCP 服务', 'MCP Service')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal mcp-modal">
        <div className="mcp-head">
          <div className="mcp-title">
            <span className="mcp-mark">
              <Icon name="mcp" size={17} />
            </span>
            <h3>{t('MCP 服务', 'MCP Service')}</h3>
            {info?.version && <span className="mcp-version">v{info.version}</span>}
          </div>
          <button
            className="mcp-close"
            onClick={onClose}
            title={t('关闭（Esc）', 'Close (Esc)')}
            aria-label={t('关闭 MCP 服务面板', 'Close MCP service panel')}
          >
            <Icon name="close" size={15} />
          </button>
        </div>

        <p className="mcp-desc">
          {t('让外部 AI 模型通过 MCP 读取或编辑当前思维导图，默认只读。', 'Let external AI models read or edit the current mind map via MCP. Read-only by default.')}
        </p>

        <div className="mcp-status">
          <span className={`mcp-dot${hasDoc ? ' on' : ''}`} />
          <span className="mcp-status-text">
            {hasDoc
              ? t(
                  `${fileLabel || '未命名'} · ${sheets.length} 个画布 · ${nodeCount} 个节点`,
                  `${fileLabel || 'Untitled'} · ${sheets.length} sheets · ${nodeCount} nodes`,
                )
              : t('当前未打开思维导图', 'No mind map is open')}
          </span>
        </div>

        <div className={`mcp-write-row${allowWrite ? ' on' : ''}`}>
          <div className="mcp-write-info">
            <div className="mcp-write-title">{t('允许 AI 修改导图（可写权限）', 'Allow AI to modify mind map (write access)')}</div>
            <div className="mcp-write-desc">
              {allowWrite
                ? t('已开启：模型可创建、修改、移动或删除节点，改动实时写入当前文档', 'Enabled: models can create, update, move or delete topics; changes are written to the current document in real time')
                : t('已关闭：模型只能读取导图内容，不能做任何修改', 'Disabled: models can only read the mind map and cannot make any changes')}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={allowWrite}
            aria-label={t('允许 AI 修改导图', 'Allow AI to modify mind map')}
            className={`mcp-switch${allowWrite ? ' on' : ''}`}
            onClick={() => void toggleWrite()}
            disabled={savingWrite}
            title={allowWrite ? t('点击关闭可写权限', 'Click to disable write access') : t('点击开启可写权限', 'Click to enable write access')}
          >
            <span className="mcp-switch-knob" />
          </button>
        </div>

        <div className="mcp-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={tab === 'tools'}
            className={tab === 'tools' ? 'on' : ''}
            onClick={() => setTab('tools')}
          >
            {t('可用工具', 'Available Tools')}
          </button>
          <button
            role="tab"
            aria-selected={tab === 'logs'}
            className={tab === 'logs' ? 'on' : ''}
            onClick={() => setTab('logs')}
          >
            {t('AI 连接与调用', 'AI Connections & Calls')}
            {logs.length > 0 && <span className="mcp-tab-count">{logs.length}</span>}
          </button>
        </div>

        {tab === 'tools' ? (
          <div className="mcp-section">
            <div className="mcp-tools-bar">
              <span className="mcp-section-title">{t('工具分组', 'Tool Groups')}</span>
              <button
                type="button"
                className="mcp-copy mcp-toggle-all"
                onClick={toggleAllGroups}
                title={allExpanded ? t('收起全部工具分组', 'Collapse all tool groups') : t('展开全部工具分组', 'Expand all tool groups')}
              >
                {allExpanded ? t('全部收起', 'Collapse All') : t('全部展开', 'Expand All')}
              </button>
            </div>
            <div className="mcp-tool-list">
              {TOOL_GROUPS.map((group) => {
                const open = !!expanded[group.key]
                return (
                  <div className="mcp-tool-group" key={group.key}>
                    <button
                      type="button"
                      className="mcp-tool-group-label mcp-group-toggle"
                      aria-expanded={open}
                      onClick={() => toggleGroup(group.key)}
                    >
                      <span className="mcp-group-name">
                        <span className="mcp-group-arrow">{open ? '▾' : '▸'}</span>
                        {t(group.label, group.labelEn)}
                        <span className="mcp-group-count">{group.tools.length}</span>
                      </span>
                      {group.key === 'write' && (
                        <span className={`mcp-perm-badge${allowWrite ? ' on' : ''}`}>
                          {allowWrite ? t('可写权限已开启', 'Write access enabled') : t('需开启可写权限', 'Write access required')}
                        </span>
                      )}
                      {group.key === 'ui' && <span className="mcp-perm-badge on">{t('无需可写权限', 'No write access needed')}</span>}
                    </button>
                    {open &&
                      group.tools.map((tool) => (
                        <div
                          className={`mcp-tool-line${group.key === 'write' && !allowWrite ? ' locked' : ''}`}
                          key={tool.name}
                        >
                          <code>{tool.name}</code>
                          <span>{t(tool.desc, tool.descEn)}</span>
                        </div>
                      ))}
                  </div>
                )
              })}
            </div>
          </div>
        ) : (
          <>
            <div className="mcp-section">
              <div className="mcp-config-head">
                <span className="mcp-section-title">{t('MCP 客户端配置', 'MCP Client Configuration')}</span>
                <button type="button" className="mcp-copy" onClick={() => void copyConfig()} disabled={!info}>
                  {copied ? t('已复制', 'Copied') : t('复制配置', 'Copy Config')}
                </button>
              </div>
              <pre className="mcp-config">{info ? info.configJson : t('加载中…', 'Loading…')}</pre>
            </div>

            <div className="mcp-section">
              <div className="mcp-config-head">
                <span className="mcp-section-title">{t('AI 连接与调用记录', 'AI Connections & Call Logs')}</span>
                <div className="mcp-log-actions">
                  <button type="button" className="mcp-copy" onClick={() => void refreshLogs()} disabled={logsLoading}>
                    {logsLoading ? t('刷新中…', 'Refreshing…') : t('刷新', 'Refresh')}
                  </button>
                  <button
                    type="button"
                    className="danger-btn"
                    onClick={() => void clearLogs()}
                    disabled={logs.length === 0 || clearingLogs}
                    title={t('清空全部 AI 连接与调用记录', 'Clear all AI connections and call logs')}
                  >
                    {clearingLogs ? t('清空中…', 'Clearing…') : t('清空记录', 'Clear Logs')}
                  </button>
                </div>
              </div>
              {confirmClearLogs && logs.length > 0 && (
                <div className="confirm-bar" role="alertdialog" aria-label={t('确认清空调用记录', 'Confirm clearing call logs')}>
                  <span>{t(`确定清空全部 ${logs.length} 条 AI 连接与调用记录吗？此操作不可恢复。`, `Clear all ${logs.length} AI connection and call log entries? This cannot be undone.`)}</span>
                  <div className="confirm-bar-actions">
                    <button
                      type="button"
                      className="confirm-cancel"
                      onClick={() => setConfirmClearLogs(false)}
                      disabled={clearingLogs}
                    >
                      {t('取消', 'Cancel')}
                    </button>
                    <button
                      type="button"
                      className="confirm-danger"
                      onClick={() => void doClearLogs()}
                      disabled={clearingLogs}
                    >
                      {clearingLogs ? t('清空中…', 'Clearing…') : t('确认清空', 'Confirm Clear')}
                    </button>
                  </div>
                </div>
              )}
              {clearLogsError && <div className="confirm-error">{clearLogsError}</div>}
              {logs.length === 0 ? (
                <div className="mcp-log-empty">
                  {t('暂无连接或调用记录。当 AI 客户端按上方配置启动 `--mcp` 服务并连接后，这里会显示连接与每次工具调用的结果。', 'No connections or calls yet. Once an AI client starts the `--mcp` service with the configuration above and connects, connections and each tool call result will appear here.')}
                </div>
              ) : (
                <div className="mcp-log-list mcp-log-list-tall">
                  {logs.map((item, idx) => (
                    <div className={`mcp-log-row ${item.ok ? 'ok' : 'err'}`} key={`${item.time}-${idx}`} title={item.detail}>
                      <span className="mcp-log-time">{formatLogTime(item.time)}</span>
                      <span className="mcp-log-tool">
                        {item.ok ? '✓' : '✗'} {toolDisplayName(item.tool, t)}
                      </span>
                      <span className="mcp-log-detail">{item.detail}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        <div className="mcp-footer">
          <span className="mcp-hint">{t('配置后重启 MCP 客户端生效；写入需保持 Minmap 打开，开关即时生效。', 'Restart the MCP client after configuring; Minmap must stay open for writing. The toggle takes effect immediately.')}</span>
          <button className="primary mcp-done" onClick={onClose}>
            {t('知道了', 'Got it')}
          </button>
        </div>
      </div>
    </div>
  )
}
