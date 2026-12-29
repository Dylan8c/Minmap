import { useEffect } from 'react'
import type { CSSProperties } from 'react'
import { TEMPLATES } from '../lib/templates'
import { useStore } from '../store'
import { useT } from '../lib/i18n'
import Icon from './Icons'

/** 内置模板的英文名称与说明（仅用于界面展示，不修改模板数据） */
const TEMPLATE_EN: Record<string, { name: string; desc: string }> = {
  blank: { name: 'Blank Mind Map', desc: 'Start freely from the central topic' },
  weekly: { name: 'Weekly Report', desc: "This week's progress / issues & risks / next week's plan" },
  reading: { name: 'Reading Notes', desc: 'Key ideas / quotes / action list' },
  project: { name: 'Project Breakdown', desc: 'Goals / milestones / modules / risks' },
  okr: { name: 'OKR Goals', desc: 'Objectives / key results / action items' },
  meeting: { name: 'Meeting Minutes', desc: 'Conclusions / todos / owners & dates' },
  todo: { name: 'Todo List', desc: "Organize today's and this week's tasks by priority" },
  study: { name: 'Study Plan', desc: 'Goals / materials / pace / output & review' },
  review: { name: 'Retrospective', desc: 'Goal review / actual results / causes / next steps' },
  swot: { name: 'SWOT Analysis', desc: 'Strengths / weaknesses / opportunities / threats & strategies' },
  product: { name: 'Requirement Analysis', desc: 'Background / users / solution / metrics / risks' },
  speech: { name: 'Speech Outline', desc: 'Opening / points / cases / closing & Q&A' },
  travel: { name: 'Travel Plan', desc: 'Itinerary / transport & stay / budget / packing list' },
  year: { name: 'Annual Plan', desc: 'Work / study / health / life / finance' },
}

/** 模板库：新建文档时选择结构模板（不影响当前已打开的文档） */
export default function TemplatePicker({ onClose }: { onClose: () => void }) {
  const t = useT()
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
          <h3>{t('选择模板', 'Choose a Template')}</h3>
          <button className="shortcuts-close" onClick={onClose} title={t('关闭（Esc）', 'Close (Esc)')}>
            <Icon name="close" size={14} />
          </button>
        </div>
        <p className="template-sub">{t('模板仅用于新建文档，不会修改当前已打开的脑图', 'Templates are only for new documents and will not modify the currently opened mind map')}</p>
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
              <span className="template-name">{t(tpl.name, TEMPLATE_EN[tpl.id]?.name || tpl.name)}</span>
              <span className="template-desc">{t(tpl.desc, TEMPLATE_EN[tpl.id]?.desc || tpl.desc)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
