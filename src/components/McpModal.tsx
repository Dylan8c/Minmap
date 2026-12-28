import { useEffect, useState } from 'react'
import { useStore } from '../store'
import type { McpInfo, Topic } from '../types'
import Icon from './Icons'

function countTopics(t: Topic): number {
  return 1 + (t.children || []).reduce((acc, c) => acc + countTopics(c), 0)
}

const READ_TOOLS: { name: string; desc: string }[] = [
  { name: 'read_mindmap', desc: '读取当前画布内容（Markdown 大纲或 JSON）' },
  { name: 'list_sheets', desc: '列出全部画布与节点数量' },
]

const WRITE_TOOLS: { name: string; desc: string }[] = [
  { name: 'create_topic', desc: '创建子节点，可带备注、标签、任务' },
  { name: 'update_topic', desc: '修改标题、备注、标签、任务与样式' },
  { name: 'move_topic', desc: '移动节点到其他位置' },
  { name: 'delete_topic', desc: '删除节点及其子节点' },
]

export default function McpModal({ onClose }: { onClose: () => void }) {
  const doc = useStore((s) => s.doc)
  const hasDoc = useStore((s) => s.hasDoc)
  const fileLabel = useStore((s) => s.fileLabel)
  const [info, setInfo] = useState<McpInfo | null>(null)
  const [allowWrite, setAllowWrite] = useState(false)
  const [savingWrite, setSavingWrite] = useState(false)
  const [copied, setCopied] = useState(false)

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

        <div className="mcp-section">
          <div className="mcp-section-title">可用工具</div>
          <div className="mcp-tool-list">
            <div className="mcp-tool-group-label">
              <span>读取</span>
            </div>
            {READ_TOOLS.map((t) => (
              <div className="mcp-tool-line" key={t.name}>
                <code>{t.name}</code>
                <span>{t.desc}</span>
              </div>
            ))}
            <div className="mcp-tool-group-label">
              <span>写入</span>
              <span className={`mcp-perm-badge${allowWrite ? ' on' : ''}`}>
                {allowWrite ? '可写权限已开启' : '需开启可写权限'}
              </span>
            </div>
            {WRITE_TOOLS.map((t) => (
              <div className={`mcp-tool-line${allowWrite ? '' : ' locked'}`} key={t.name}>
                <code>{t.name}</code>
                <span>{t.desc}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="mcp-section">
          <div className="mcp-config-head">
            <span className="mcp-section-title">MCP 客户端配置</span>
            <button type="button" className="mcp-copy" onClick={() => void copyConfig()} disabled={!info}>
              {copied ? '已复制' : '复制配置'}
            </button>
          </div>
          <pre className="mcp-config">{info ? info.configJson : '加载中…'}</pre>
        </div>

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
