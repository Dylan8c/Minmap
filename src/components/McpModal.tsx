import { useEffect, useState } from 'react'
import { useStore } from '../store'
import type { McpCallLog, McpInfo, Topic } from '../types'
import Icon from './Icons'

function countTopics(t: Topic): number {
  return 1 + (t.children || []).reduce((acc, c) => acc + countTopics(c), 0)
}

const TOOL_GROUPS: {
  key: 'read' | 'ui' | 'write'
  label: string
  tools: { name: string; desc: string }[]
}[] = [
  {
    key: 'read',
    label: '读取',
    tools: [
      { name: 'read_mindmap', desc: '读取导图内容（默认当前文件，可用 file 指定其他已打开文件或 all）' },
      { name: 'list_sheets', desc: '列出所有已打开的导图文件及其画布与节点数量' },
      { name: 'search_topics', desc: '按关键词搜索标题、备注、标签与负责人，支持跨已打开文件' },
    ],
  },
  {
    key: 'ui',
    label: '界面定位',
    tools: [{ name: 'set_view', desc: '在画布中定位并选中指定节点（不改内容）' }],
  },
  {
    key: 'write',
    label: '写入',
    tools: [
      { name: 'create_topic', desc: '创建子节点，可带备注、标签、任务' },
      { name: 'update_topic', desc: '修改标题、备注、标签、任务与样式' },
      { name: 'move_topic', desc: '移动节点到其他位置' },
      { name: 'delete_topic', desc: '删除节点及其子节点' },
      { name: 'create_outline', desc: '用 Markdown 大纲批量创建子树（单次撤销）' },
      { name: 'apply_template', desc: '按模板新建画布并切换' },
    ],
  },
]

function formatLogTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function toolDisplayName(tool: string): string {
  return tool === 'initialize' ? 'AI 连接' : tool
}

export default function McpModal({ onClose }: { onClose: () => void }) {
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
      aria-label="MCP 服务"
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
            <h3>MCP 服务</h3>
            {info?.version && <span className="mcp-version">v{info.version}</span>}
          </div>
          <button className="mcp-close" onClick={onClose} title="关闭（Esc）" aria-label="关闭 MCP 服务面板">
            <Icon name="close" size={15} />
          </button>
        </div>

        <p className="mcp-desc">让外部 AI 模型通过 MCP 读取或编辑当前思维导图，默认只读。</p>

        <div className="mcp-status">
          <span className={`mcp-dot${hasDoc ? ' on' : ''}`} />
          <span className="mcp-status-text">
            {hasDoc
              ? `${fileLabel || '未命名'} · ${sheets.length} 个画布 · ${nodeCount} 个节点`
              : '当前未打开思维导图'}
          </span>
        </div>

        <div className={`mcp-write-row${allowWrite ? ' on' : ''}`}>
          <div className="mcp-write-info">
            <div className="mcp-write-title">允许 AI 修改导图（可写权限）</div>
            <div className="mcp-write-desc">
              {allowWrite
                ? '已开启：模型可创建、修改、移动或删除节点，改动实时写入当前文档'
                : '已关闭：模型只能读取导图内容，不能做任何修改'}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={allowWrite}
            aria-label="允许 AI 修改导图"
            className={`mcp-switch${allowWrite ? ' on' : ''}`}
            onClick={() => void toggleWrite()}
            disabled={savingWrite}
            title={allowWrite ? '点击关闭可写权限' : '点击开启可写权限'}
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
            可用工具
          </button>
          <button
            role="tab"
            aria-selected={tab === 'logs'}
            className={tab === 'logs' ? 'on' : ''}
            onClick={() => setTab('logs')}
          >
            AI 连接与调用
            {logs.length > 0 && <span className="mcp-tab-count">{logs.length}</span>}
          </button>
        </div>

        {tab === 'tools' ? (
          <div className="mcp-section">
            <div className="mcp-tools-bar">
              <span className="mcp-section-title">工具分组</span>
              <button
                type="button"
                className="mcp-copy mcp-toggle-all"
                onClick={toggleAllGroups}
                title={allExpanded ? '收起全部工具分组' : '展开全部工具分组'}
              >
                {allExpanded ? '全部收起' : '全部展开'}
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
                        {group.label}
                        <span className="mcp-group-count">{group.tools.length}</span>
                      </span>
                      {group.key === 'write' && (
                        <span className={`mcp-perm-badge${allowWrite ? ' on' : ''}`}>
                          {allowWrite ? '可写权限已开启' : '需开启可写权限'}
                        </span>
                      )}
                    </button>
                    {open &&
                      group.tools.map((t) => (
                        <div
                          className={`mcp-tool-line${group.key === 'write' && !allowWrite ? ' locked' : ''}`}
                          key={t.name}
                        >
                          <code>{t.name}</code>
                          <span>{t.desc}</span>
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
                <span className="mcp-section-title">MCP 客户端配置</span>
                <button type="button" className="mcp-copy" onClick={() => void copyConfig()} disabled={!info}>
                  {copied ? '已复制' : '复制配置'}
                </button>
              </div>
              <pre className="mcp-config">{info ? info.configJson : '加载中…'}</pre>
            </div>

            <div className="mcp-section">
              <div className="mcp-config-head">
                <span className="mcp-section-title">AI 连接与调用记录</span>
                <button type="button" className="mcp-copy" onClick={() => void refreshLogs()} disabled={logsLoading}>
                  {logsLoading ? '刷新中…' : '刷新'}
                </button>
              </div>
              {logs.length === 0 ? (
                <div className="mcp-log-empty">
                  暂无连接或调用记录。当 AI 客户端按上方配置启动 `--mcp` 服务并连接后，这里会显示连接与每次工具调用的结果。
                </div>
              ) : (
                <div className="mcp-log-list mcp-log-list-tall">
                  {logs.map((item, idx) => (
                    <div className={`mcp-log-row ${item.ok ? 'ok' : 'err'}`} key={`${item.time}-${idx}`} title={item.detail}>
                      <span className="mcp-log-time">{formatLogTime(item.time)}</span>
                      <span className="mcp-log-tool">
                        {item.ok ? '✓' : '✗'} {toolDisplayName(item.tool)}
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
          <span className="mcp-hint">配置后重启 MCP 客户端生效；写入需保持 Minmap 打开，开关即时生效。</span>
          <button className="primary mcp-done" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  )
}
