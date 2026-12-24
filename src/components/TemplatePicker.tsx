import { useEffect } from 'react'
import type { CSSProperties } from 'react'
import { TEMPLATES } from '../lib/templates'
import { useStore } from '../store'
import Icon from './Icons'

/** 模板库：新建文档时选择结构模板（不影响当前已打开的文档） */
export default function TemplatePicker({ onClose }: { onClose: () => void }) {
  const newDocFromTemplate = useStore((s) => s.newDocFromTemplate)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="modal-mask"
      role="dialog"
      aria-modal="true"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="modal template-modal">
        <div className="template-head">
          <h3>选择模板</h3>
          <button className="shortcuts-close" onClick={onClose} title="关闭（Esc）">
            <Icon name="close" size={14} />
          </button>
        </div>
        <p className="template-sub">模板仅用于新建文档，不会修改当前已打开的脑图</p>
        <div className="template-grid">
          {TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              className="template-card"
              style={{ '--tpl-accent': tpl.accent } as CSSProperties}
              onClick={() => {
                onClose()
                void newDocFromTemplate(tpl.id)
              }}
            >
              <span className="template-icon">{tpl.icon}</span>
              <span className="template-name">{tpl.name}</span>
              <span className="template-desc">{tpl.desc}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
