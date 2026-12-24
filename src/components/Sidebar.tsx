import { useStore } from '../store'
import Icon from './Icons'

export default function Sidebar() {
  const recent = useStore((s) => s.recent)
  const openPath = useStore((s) => s.openPath)
  const removeRecent = useStore((s) => s.removeRecent)
  const openFromDialog = useStore((s) => s.openFromDialog)
  const newDoc = useStore((s) => s.newDoc)

  return (
    <aside className="sidebar">
      <div className="sidebar-section recent-section">
        <div className="sidebar-title">
          <Icon name="folderOpen" />
          <span>最近文件</span>
          <span className="head-count">{recent.length}</span>
        </div>
        <div className="recent-list">
          {recent.length === 0 && (
            <div className="recent-empty">
              <div className="recent-empty-icon">
                <Icon name="map" size={26} />
              </div>
              <div>还没有最近文件</div>
              <div className="recent-empty-sub">点击「打开」或把 .xmind 拖进窗口</div>
            </div>
          )}
          {recent.map((r) => (
            <div key={r.path} className="recent-item" onClick={() => openPath(r.path)} title={r.path}>
              <span className="recent-icon">
                <Icon name="map" size={14} />
              </span>
              <div className="recent-meta">
                <div className="recent-name">{r.name}</div>
                <div className="recent-path">{r.path}</div>
              </div>
              <button
                className="recent-del"
                onClick={(e) => {
                  e.stopPropagation()
                  removeRecent(r.path)
                }}
                title="从列表移除（不删除文件）"
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="sidebar-section">
        <div className="sidebar-title">
          <Icon name="shortcut" />
          <span>快捷键</span>
        </div>
        <ul className="shortcut-list">
          <li>
            <kbd>Tab</kbd>
            <span>添加子节点</span>
          </li>
          <li>
            <kbd>Enter</kbd>
            <span>添加同级节点</span>
          </li>
          <li>
            <kbd>F2</kbd>
            <span>编辑节点</span>
          </li>
          <li>
            <kbd>Delete</kbd>
            <span>删除节点</span>
          </li>
          <li>
            <kbd>Ctrl</kbd>+<kbd>F</kbd>
            <span>搜索节点</span>
          </li>
          <li>
            <kbd>Ctrl</kbd>+<kbd>C</kbd>/<kbd>V</kbd>
            <span>复制粘贴节点</span>
          </li>
          <li>
            <kbd>Ctrl</kbd>+<kbd>Z</kbd>
            <span>撤销</span>
          </li>
          <li>
            <kbd>Ctrl</kbd>+<kbd>Y</kbd>
            <span>重做</span>
          </li>
          <li>
            <kbd>Ctrl</kbd>+<kbd>S</kbd>
            <span>保存</span>
          </li>
          <li>
            <kbd>Ctrl</kbd>+<kbd>O</kbd>
            <span>打开</span>
          </li>
          <li>
            <kbd>Ctrl</kbd>+<kbd>N</kbd>
            <span>新建标签页</span>
          </li>
          <li>
            <kbd>Ctrl</kbd>+<kbd>W</kbd>
            <span>关闭标签页</span>
          </li>
          <li>
            <kbd>Ctrl</kbd>+<kbd>Tab</kbd>
            <span>切换标签页</span>
          </li>
        </ul>
      </div>

      <div className="sidebar-foot">
        <button className="primary" onClick={() => openFromDialog()}>
          <Icon name="folderOpen" />
          打开 XMind
        </button>
        <button onClick={() => newDoc()}>
          <Icon name="filePlus" />
          新建脑图
        </button>
      </div>
    </aside>
  )
}
