import { useMemo, useState } from 'react'
import { useStore } from '../store'
import { getActiveSheet } from '../lib/tree'
import type { Topic } from '../types'
import Icon from './Icons'

interface TaskStats {
  total: number
  done: number
}

function taskStats(t: Topic): TaskStats {
  let total = t.task ? 1 : 0
  let done = t.task?.done ? 1 : 0
  for (const c of t.children) {
    const s = taskStats(c)
    total += s.total
    done += s.done
  }
  return { total, done }
}

function matchesQuery(t: Topic, q: string): boolean {
  if (!q) return true
  const s = q.toLowerCase()
  return (
    (t.title || '').toLowerCase().includes(s) ||
    (t.note || '').toLowerCase().includes(s) ||
    (t.labels || []).some((l) => l.toLowerCase().includes(s)) ||
    (t.task?.assignee || '').toLowerCase().includes(s)
  )
}

function matchesSubtree(t: Topic, q: string): boolean {
  return matchesQuery(t, q) || t.children.some((c) => matchesSubtree(c, q))
}

export default function OutlinePanel({ onClose }: { onClose: () => void }) {
  const doc = useStore((s) => s.doc)
  const selectedId = useStore((s) => s.selectedId)
  const revealTopic = useStore((s) => s.revealTopic)
  const setTopicTask = useStore((s) => s.setTopicTask)
  const [tab, setTab] = useState<'outline' | 'tasks'>('outline')
  const [filter, setFilter] = useState<'all' | 'todo' | 'done'>('all')
  const [query, setQuery] = useState('')
  /** 大纲默认全部收起，点击节点前的箭头展开/收起下级 */
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const sheet = getActiveSheet(doc)
  const root = sheet.root
  const stats = useMemo(() => taskStats(root), [root])

  const tasks = useMemo(() => {
    const list: { topic: Topic; depth: number }[] = []
    const walk = (t: Topic, depth: number) => {
      if (t.task && matchesQuery(t, query)) {
        if (filter === 'all' || (filter === 'done' ? t.task.done : !t.task.done)) {
          list.push({ topic: t, depth })
        }
      }
      t.children.forEach((c) => walk(c, depth + 1))
    }
    walk(root, 0)
    return list
  }, [root, filter, query])

  const renderOutline = (t: Topic, depth: number) => {
    const q = query.trim()
    if (q && !matchesSubtree(t, q)) return null
    const st = taskStats(t)
    const active = t.id === selectedId
    const hasChildren = t.children.length > 0
    const hasMatchingChild = !!q && t.children.some((c) => matchesSubtree(c, q))
    // 搜索时自动展开包含命中项的分支；平时默认收起，仅展开用户点开的节点
    const open = q ? hasMatchingChild : expanded.has(t.id)
    const hasChildTasks = t.children.some((c) => taskStats(c).total > 0)
    return (
      <div key={t.id}>
        <div
          className={`outline-row${active ? ' active' : ''}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          onClick={() => revealTopic(t.id)}
          title={t.note || t.title}
          role="treeitem"
          aria-expanded={hasChildren ? open : undefined}
        >
          {hasChildren ? (
            <button
              className="outline-toggle"
              disabled={!!q}
              onClick={(e) => {
                e.stopPropagation()
                toggleExpand(t.id)
              }}
              title={open ? '收起下级' : '展开下级'}
              aria-label={open ? '收起下级' : '展开下级'}
            >
              {open ? '▾' : '▸'}
            </button>
          ) : (
            <span className="outline-toggle placeholder" />
          )}
          {t.task && <span className={`outline-check${t.task.done ? ' done' : ''}`}>{t.task.done ? '✓' : ''}</span>}
          <span className="outline-title">
            {q ? (
              (() => {
                const idx = t.title.toLowerCase().indexOf(q.toLowerCase())
                if (idx < 0) return t.title || '未命名'
                return (
                  <>
                    {t.title.slice(0, idx)}
                    <mark>{t.title.slice(idx, idx + q.length)}</mark>
                    {t.title.slice(idx + q.length)}
                  </>
                )
              })()
            ) : (
              t.title || '未命名'
            )}
          </span>
          {t.labels && t.labels.length > 0 && <span className="outline-label">{t.labels[0]}</span>}
          {hasChildTasks && st.total > 0 && (
            <span className="outline-progress" title={`下级任务完成 ${st.done}/${st.total}`}>
              {st.done}/{st.total}
            </span>
          )}
        </div>
        {open && t.children.map((c) => renderOutline(c, depth + 1))}
      </div>
    )
  }

  return (
    <aside className="outline-panel" onMouseDown={(e) => e.stopPropagation()}>
      <div className="outline-head">
        <div className="outline-tabs" role="tablist">
          <button className={tab === 'outline' ? 'on' : ''} onClick={() => setTab('outline')} role="tab">
            大纲
          </button>
          <button className={tab === 'tasks' ? 'on' : ''} onClick={() => setTab('tasks')} role="tab">
            任务 {stats.total > 0 ? `${stats.done}/${stats.total}` : ''}
          </button>
        </div>
        <button className="outline-close" onClick={onClose} title="关闭" aria-label="关闭大纲任务面板">
          <Icon name="close" size={13} />
        </button>
      </div>

      {tab === 'outline' ? (
        <>
          <div className="outline-search">
            <Icon name="search" size={13} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="筛选标题 / 备注 / 标签" />
            {query && (
              <button onClick={() => setQuery('')} title="清空">
                <Icon name="close" size={11} />
              </button>
            )}
          </div>
          <div className="outline-body" role="tree">{renderOutline(root, 0)}</div>
        </>
      ) : (
        <>
          <div className="task-summary">
            <div className="task-summary-top">
              <span>任务进度</span>
              <strong>
                {stats.done}/{stats.total}
                {stats.total > 0 ? ` · ${Math.round((stats.done / stats.total) * 100)}%` : ''}
              </strong>
            </div>
            <div className="task-summary-bar">
              <span style={{ width: stats.total ? `${(stats.done / stats.total) * 100}%` : '0%' }} />
            </div>
          </div>
          <div className="task-filters">
            {(
              [
                ['all', '全部'],
                ['todo', '未完成'],
                ['done', '已完成'],
              ] as const
            ).map(([key, label]) => (
              <button key={key} className={filter === key ? 'on' : ''} onClick={() => setFilter(key)}>
                {label}
              </button>
            ))}
          </div>
          <div className="outline-search">
            <Icon name="search" size={13} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="筛选任务 / 负责人 / 标签" />
            {query && (
              <button onClick={() => setQuery('')} title="清空">
                <Icon name="close" size={11} />
              </button>
            )}
          </div>
          <div className="outline-body">
            {tasks.length === 0 ? (
              <div className="task-empty">暂无任务节点</div>
            ) : (
              tasks.map(({ topic, depth }) => {
                const task = topic.task || {}
                const progress = typeof task.progress === 'number' ? task.progress : task.done ? 100 : 0
                return (
                  <div key={topic.id} className={`task-row${topic.id === selectedId ? ' active' : ''}`}>
                    <button
                      className={`task-check${task.done ? ' done' : ''}`}
                      onClick={() => setTopicTask(topic.id, { done: !task.done })}
                      title={task.done ? '标记为未完成' : '标记为已完成'}
                    >
                      {task.done && '✓'}
                    </button>
                    <button className="task-main" onClick={() => revealTopic(topic.id)} style={{ paddingLeft: depth * 6 }}>
                      <span className="task-title">{topic.title || '未命名'}</span>
                      <span className="task-meta">
                        {progress > 0 && <span className="task-pct">{progress}%</span>}
                        {task.assignee && <span className="task-person">@{task.assignee}</span>}
                        {task.due && <span className="task-due">{task.due.slice(5)}</span>}
                      </span>
                    </button>
                  </div>
                )
              })
            )}
          </div>
        </>
      )}
    </aside>
  )
}
