import { useState } from 'react'
import { useStore } from '../store'
import { useT } from '../lib/i18n'
import Icon from './Icons'

export default function Sidebar() {
  const t = useT()
  const recent = useStore((s) => s.recent)
  const openPath = useStore((s) => s.openPath)
  const removeRecent = useStore((s) => s.removeRecent)
  const openFromDialog = useStore((s) => s.openFromDialog)
  const newDoc = useStore((s) => s.newDoc)
  const [recentQuery, setRecentQuery] = useState('')

  const q = recentQuery.trim().toLowerCase()
  const filtered = q
    ? recent.filter((r) => r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q))
    : recent

  return (
    <aside className="sidebar">
      <div className="sidebar-section recent-section">
        <div className="sidebar-title">
          <Icon name="folderOpen" />
          <span>{t('最近文件', 'Recent Files')}</span>
          <span className="head-count">{q ? `${filtered.length}/${recent.length}` : recent.length}</span>
        </div>
        <div className="recent-search">
          <Icon name="search" size={13} />
          <input
            type="text"
            value={recentQuery}
            placeholder={t('搜索最近文件…', 'Search recent files…')}
            spellCheck={false}
            onChange={(e) => setRecentQuery(e.target.value)}
          />
          {recentQuery && (
            <button className="recent-search-clear" onClick={() => setRecentQuery('')} title={t('清空搜索', 'Clear search')}>
              <Icon name="close" size={11} />
            </button>
          )}
        </div>
        <div className="recent-list">
          {recent.length === 0 && (
            <div className="recent-empty">
              <div className="recent-empty-icon">
                <Icon name="map" size={26} />
              </div>
              <div>{t('还没有最近文件', 'No recent files yet')}</div>
              <div className="recent-empty-sub">{t('点击「打开」或把 .xmind 拖进窗口', 'Click "Open" or drag a .xmind file into the window')}</div>
            </div>
          )}
          {recent.length > 0 && filtered.length === 0 && (
            <div className="recent-empty">
              <div className="recent-empty-sub">{t(`没有匹配「${recentQuery.trim()}」的最近文件`, `No recent files match "${recentQuery.trim()}"`)}</div>
            </div>
          )}
          {filtered.map((r) => {
            const missing = r.exists === false
            return (
              <div
                key={r.path}
                className={`recent-item${missing ? ' missing' : ''}`}
                onClick={() => {
                  if (missing) {
                    useStore.setState({ notice: t(`文件不存在或已被移动，无法打开：${r.path}`, `File does not exist or has been moved and cannot be opened: ${r.path}`) })
                    return
                  }
                  openPath(r.path)
                }}
                title={missing ? t(`${r.path}（文件不存在）`, `${r.path} (file not found)`) : r.path}
              >
                <span className="recent-icon">
                  <Icon name="map" size={14} />
                </span>
                <div className="recent-meta">
                  <div className="recent-name-row">
                    <div className="recent-name">{r.name}</div>
                    {missing && <span className="recent-badge">{t('已失效', 'Missing')}</span>}
                  </div>
                  <div className="recent-path">{r.path}</div>
                </div>
                {missing ? (
                  <button
                    className="recent-remove"
                    onClick={(e) => {
                      e.stopPropagation()
                      removeRecent(r.path)
                    }}
                    title={t('从最近文件列表移除（不删除文件）', 'Remove from recent files (does not delete the file)')}
                  >
                    {t('移除', 'Remove')}
                  </button>
                ) : (
                  <button
                    className="recent-del"
                    onClick={(e) => {
                      e.stopPropagation()
                      removeRecent(r.path)
                    }}
                    title={t('从列表移除（不删除文件）', 'Remove from list (does not delete the file)')}
                  >
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div className="sidebar-foot">
        <button className="primary" onClick={() => openFromDialog()}>
          <Icon name="folderOpen" />
          {t('打开 XMind', 'Open XMind')}
        </button>
        <button onClick={() => newDoc()}>
          <Icon name="filePlus" />
          {t('新建脑图', 'New Mind Map')}
        </button>
      </div>
    </aside>
  )
}
