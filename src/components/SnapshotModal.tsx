import { useEffect, useState } from 'react'
import { useStore } from '../store'
import type { SnapshotSettings } from '../types'
import Icon from './Icons'
import { useT } from '../lib/i18n'

function formatTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function relativeTime(ms: number, tr: (zh: string, en: string) => string): string {
  const diff = Date.now() - ms
  if (diff < 60000) return tr('刚刚', 'Just now')
  if (diff < 3600000) return tr(`${Math.floor(diff / 60000)} 分钟前`, `${Math.floor(diff / 60000)} min ago`)
  if (diff < 86400000) return tr(`${Math.floor(diff / 3600000)} 小时前`, `${Math.floor(diff / 3600000)} h ago`)
  return tr(`${Math.floor(diff / 86400000)} 天前`, `${Math.floor(diff / 86400000)} d ago`)
}

export default function SnapshotModal({ onClose }: { onClose: () => void }) {
  const t = useT()
  const snapshots = useStore((s) => s.snapshots)
  const refreshSnapshots = useStore((s) => s.refreshSnapshots)
  const restoreSnapshot = useStore((s) => s.restoreSnapshot)
  const saveSnapshotNow = useStore((s) => s.saveSnapshotNow)
  const clearSnapshots = useStore((s) => s.clearSnapshots)
  const hasDoc = useStore((s) => s.hasDoc)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [clearError, setClearError] = useState('')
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

  const onClearAll = async () => {
    if (clearing || snapshots.length === 0) return
    setClearError('')
    setConfirmClear(true)
  }

  const doClearAll = async () => {
    if (clearing) return
    setClearing(true)
    setClearError('')
    try {
      await clearSnapshots()
      setConfirmClear(false)
    } catch (err) {
      setClearError(
        t(
          `清空快照失败：${err instanceof Error ? err.message : String(err)}`,
          `Failed to clear snapshots: ${err instanceof Error ? err.message : String(err)}`,
        ),
      )
    } finally {
      setClearing(false)
    }
  }

  return (
    <div
      className="modal-mask"
      role="dialog"
      aria-modal="true"
      aria-label={t('历史快照', 'History Snapshots')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal snapshot-modal">
        <div className="snapshot-head">
          <h3>{t('历史快照', 'History Snapshots')}</h3>
          <button
            className="snapshot-close"
            onClick={onClose}
            title={t('关闭（Esc）', 'Close (Esc)')}
            aria-label={t('关闭历史快照面板', 'Close snapshot history panel')}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
        <p className="snapshot-desc">
          {t('编辑过程中约每分钟自动保存一份本地快照（最多保留 10 份）。恢复会在新标签页中打开快照内容，不会覆盖当前工作。', 'A local snapshot is saved automatically about once per minute while editing (up to 10 kept). Restoring opens the snapshot in a new tab without overwriting your current work.')}
        </p>
        <div className="snapshot-storage">
          <div className="snapshot-storage-info">
            <span className="snapshot-storage-label">{t('保存位置', 'Save Location')}</span>
            <span className="snapshot-storage-path" title={settings?.effectiveDir || ''}>
              {settings?.effectiveDir || t('加载中…', 'Loading…')}
            </span>
          </div>
          <div className="snapshot-storage-actions">
            <button className="snapshot-dir-btn" onClick={() => void onChooseDir()} disabled={choosingDir}>
              {choosingDir ? t('选择中…', 'Choosing…') : t('更改位置', 'Change Location')}
            </button>
            {settings?.custom && (
              <button className="snapshot-dir-btn" onClick={() => void onResetDir()} disabled={choosingDir}>
                {t('恢复默认', 'Reset to Default')}
              </button>
            )}
          </div>
          <div className="snapshot-storage-hint">
            {t('切换后新的快照会保存到新位置，已有快照不会自动迁移。', 'After switching, new snapshots are saved to the new location; existing snapshots are not migrated automatically.')}
          </div>
        </div>
        <div className="snapshot-toolbar">
          <button className="snapshot-create" onClick={() => void onCreate()} disabled={!hasDoc || saving}>
            {saving ? t('保存中…', 'Saving…') : t('立即创建快照', 'Create Snapshot Now')}
          </button>
          <span className="snapshot-count">{t(`共 ${snapshots.length} 份`, `${snapshots.length} snapshots`)}</span>
          <button
            className="danger-btn snapshot-clear"
            onClick={() => void onClearAll()}
            disabled={snapshots.length === 0 || clearing || saving}
            title={t('清空全部历史快照', 'Clear all history snapshots')}
          >
            {clearing ? t('清空中…', 'Clearing…') : t('清空快照', 'Clear Snapshots')}
          </button>
        </div>
        {confirmClear && snapshots.length > 0 && (
          <div className="confirm-bar" role="alertdialog" aria-label={t('确认清空历史快照', 'Confirm clearing history snapshots')}>
            <span>{t(`确定清空全部 ${snapshots.length} 份历史快照吗？此操作不可恢复。`, `Clear all ${snapshots.length} history snapshots? This cannot be undone.`)}</span>
            <div className="confirm-bar-actions">
              <button className="confirm-cancel" onClick={() => setConfirmClear(false)} disabled={clearing}>
                {t('取消', 'Cancel')}
              </button>
              <button className="confirm-danger" onClick={() => void doClearAll()} disabled={clearing}>
                {clearing ? t('清空中…', 'Clearing…') : t('确认清空', 'Confirm Clear')}
              </button>
            </div>
          </div>
        )}
        {clearError && <div className="confirm-error">{clearError}</div>}
        <div className="snapshot-list">
          {snapshots.length === 0 ? (
            <div className="snapshot-empty">{t('还没有历史快照。打开并编辑导图后会自动保存。', 'No snapshots yet. They are saved automatically once you open and edit a mind map.')}</div>
          ) : (
            snapshots.map((s) => (
              <div className="snapshot-row" key={s.id}>
                <div className="snapshot-meta">
                  <div className="snapshot-label">
                    {s.label}
                    <span className="snapshot-rel">{relativeTime(s.time, t)}</span>
                  </div>
                  <div className="snapshot-sub">
                    {formatTime(s.time)} · {t(`${s.tabCount} 个标签页 · ${s.sheetCount} 个画布 · ${s.nodeCount} 个节点`, `${s.tabCount} tabs · ${s.sheetCount} sheets · ${s.nodeCount} nodes`)}
                  </div>
                </div>
                <button
                  className="snapshot-restore"
                  onClick={() => void onRestore(s.id)}
                  disabled={busyId !== null}
                  title={t('把该快照作为新标签页恢复', 'Restore this snapshot in a new tab')}
                >
                  {busyId === s.id ? t('恢复中…', 'Restoring…') : t('恢复', 'Restore')}
                </button>
              </div>
            ))
          )}
        </div>
        <div className="snapshot-footer">
          <button className="primary" onClick={onClose}>
            {t('关闭', 'Close')}
          </button>
        </div>
      </div>
    </div>
  )
}
