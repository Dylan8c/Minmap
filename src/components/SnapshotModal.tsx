import { useEffect, useState } from 'react'
import { useStore } from '../store'
import type { SnapshotSettings } from '../types'
import Icon from './Icons'

function formatTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function relativeTime(ms: number): string {
  const diff = Date.now() - ms
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
}

export default function SnapshotModal({ onClose }: { onClose: () => void }) {
  const snapshots = useStore((s) => s.snapshots)
  const refreshSnapshots = useStore((s) => s.refreshSnapshots)
  const restoreSnapshot = useStore((s) => s.restoreSnapshot)
  const saveSnapshotNow = useStore((s) => s.saveSnapshotNow)
  const hasDoc = useStore((s) => s.hasDoc)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [settings, setSettings] = useState<SnapshotSettings | null>(null)
  const [choosingDir, setChoosingDir] = useState(false)

  useEffect(() => {
    void refreshSnapshots()
    void window.api.snapshotSettings().then(setSettings)
  }, [refreshSnapshots])

  const onChooseDir = async () => {
    if (choosingDir) return
    setChoosingDir(true)
    const res = await window.api.snapshotChooseDir()
    if (res) {
      setSettings(res)
      await refreshSnapshots()
    }
    setChoosingDir(false)
  }

  const onResetDir = async () => {
    if (choosingDir) return
    setChoosingDir(true)
    const res = await window.api.snapshotResetDir()
    if (res) {
      setSettings(res)
      await refreshSnapshots()
    }
    setChoosingDir(false)
  }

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

  const onRestore = async (id: string) => {
    if (busyId) return
    setBusyId(id)
    const ok = await restoreSnapshot(id)
    setBusyId(null)
    if (ok) onClose()
  }

  const onCreate = async () => {
    if (saving) return
    setSaving(true)
    await saveSnapshotNow()
    await refreshSnapshots()
    setSaving(false)
  }

  return (
    <div
      className="modal-mask"
      role="dialog"
      aria-modal="true"
      aria-label="历史快照"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal snapshot-modal">
        <div className="snapshot-head">
          <h3>历史快照</h3>
          <button className="snapshot-close" onClick={onClose} title="关闭（Esc）" aria-label="关闭历史快照面板">
            <Icon name="close" size={14} />
          </button>
        </div>
        <p className="snapshot-desc">
          编辑过程中约每分钟自动保存一份本地快照（最多保留 10 份）。恢复会在新标签页中打开快照内容，不会覆盖当前工作。
        </p>
        <div className="snapshot-storage">
          <div className="snapshot-storage-info">
            <span className="snapshot-storage-label">保存位置</span>
            <span className="snapshot-storage-path" title={settings?.effectiveDir || ''}>
              {settings?.effectiveDir || '加载中…'}
            </span>
          </div>
          <div className="snapshot-storage-actions">
            <button className="snapshot-dir-btn" onClick={() => void onChooseDir()} disabled={choosingDir}>
              {choosingDir ? '选择中…' : '更改位置'}
            </button>
            {settings?.custom && (
              <button className="snapshot-dir-btn" onClick={() => void onResetDir()} disabled={choosingDir}>
                恢复默认
              </button>
            )}
          </div>
          <div className="snapshot-storage-hint">切换后新的快照会保存到新位置，已有快照不会自动迁移。</div>
        </div>
        <div className="snapshot-toolbar">
          <button className="snapshot-create" onClick={() => void onCreate()} disabled={!hasDoc || saving}>
            {saving ? '保存中…' : '立即创建快照'}
          </button>
          <span className="snapshot-count">共 {snapshots.length} 份</span>
        </div>
        <div className="snapshot-list">
          {snapshots.length === 0 ? (
            <div className="snapshot-empty">还没有历史快照。打开并编辑导图后会自动保存。</div>
          ) : (
            snapshots.map((s) => (
              <div className="snapshot-row" key={s.id}>
                <div className="snapshot-meta">
                  <div className="snapshot-label">
                    {s.label}
                    <span className="snapshot-rel">{relativeTime(s.time)}</span>
                  </div>
                  <div className="snapshot-sub">
                    {formatTime(s.time)} · {s.tabCount} 个标签页 · {s.sheetCount} 个画布 · {s.nodeCount} 个节点
                  </div>
                </div>
                <button
                  className="snapshot-restore"
                  onClick={() => void onRestore(s.id)}
                  disabled={busyId !== null}
                  title="把该快照作为新标签页恢复"
                >
                  {busyId === s.id ? '恢复中…' : '恢复'}
                </button>
              </div>
            ))
          )}
        </div>
        <div className="snapshot-footer">
          <button className="primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
