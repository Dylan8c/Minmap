import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { useT } from '../lib/i18n'
import Icon from './Icons'

const MONTHS_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
const WEEKDAYS = {
  zh: ['一', '二', '三', '四', '五', '六', '日'],
  en: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'],
}
const POP_W = 252
const POP_H = 316

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function parseYmd(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d
}

interface Props {
  value: string
  onChange: (value: string) => void
}

/** 自定义日期选择器：与界面风格一致的日历弹层，支持中英文与清除/今天快捷操作 */
export default function DatePicker({ value, onChange }: Props) {
  const t = useT()
  const lang = useStore((s) => s.lang)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(() => {
    const d = parseYmd(value) || new Date()
    return { y: d.getFullYear(), m: d.getMonth() }
  })
  const [pos, setPos] = useState({ left: 0, top: 0 })
  const rootRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (rootRef.current?.contains(target) || popRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    const onClose = () => setOpen(false)
    document.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onClose)
    window.addEventListener('scroll', onClose, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('scroll', onClose, true)
    }
  }, [open])

  const todayYmd = toYmd(new Date())

  const cells = useMemo(() => {
    const first = new Date(view.y, view.m, 1)
    const offset = (first.getDay() + 6) % 7
    const start = new Date(view.y, view.m, 1 - offset)
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)
      return { ymd: toYmd(d), day: d.getDate(), other: d.getMonth() !== view.m }
    })
  }, [view])

  const toggleOpen = () => {
    if (open) {
      setOpen(false)
      return
    }
    const d = parseYmd(value) || new Date()
    setView({ y: d.getFullYear(), m: d.getMonth() })
    const r = btnRef.current?.getBoundingClientRect()
    if (r) {
      const left = Math.min(Math.max(8, r.left), window.innerWidth - POP_W - 8)
      let top = r.bottom + 6
      if (top + POP_H > window.innerHeight - 8) top = Math.max(8, r.top - POP_H - 6)
      setPos({ left, top })
    }
    setOpen(true)
  }

  const shiftMonth = (delta: number) => {
    setView((v) => {
      const d = new Date(v.y, v.m + delta, 1)
      return { y: d.getFullYear(), m: d.getMonth() }
    })
  }

  const pick = (next: string) => {
    onChange(next)
    setOpen(false)
  }

  const title = lang === 'en' ? `${MONTHS_EN[view.m]} ${view.y}` : `${view.y}年${view.m + 1}月`
  const weekdays = WEEKDAYS[lang]

  return (
    <div className="date-picker" ref={rootRef}>
      <button
        ref={btnRef}
        type="button"
        className={`date-picker-btn${value ? '' : ' empty'}${open ? ' open' : ''}`}
        onClick={toggleOpen}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={value || 'YYYY-MM-DD'}
      >
        <span className="date-picker-value">{value || 'YYYY-MM-DD'}</span>
        <Icon name="calendar" size={14} />
      </button>
      {open && (
        <div
          className="date-picker-pop"
          ref={popRef}
          role="dialog"
          aria-label={t('选择日期', 'Select date')}
          style={{ left: pos.left, top: pos.top }}
        >
          <div className="date-picker-head">
            <span className="date-picker-title">{title}</span>
            <div className="date-picker-nav">
              <button
                type="button"
                onClick={() => shiftMonth(-1)}
                title={t('上个月', 'Previous month')}
                aria-label={t('上个月', 'Previous month')}
              >
                <Icon name="chevronLeft" size={14} />
              </button>
              <button
                type="button"
                onClick={() => shiftMonth(1)}
                title={t('下个月', 'Next month')}
                aria-label={t('下个月', 'Next month')}
              >
                <Icon name="chevronRight" size={14} />
              </button>
            </div>
          </div>
          <div className="date-picker-grid">
            {weekdays.map((w) => (
              <span key={w} className="date-picker-week">
                {w}
              </span>
            ))}
            {cells.map((c) => (
              <button
                key={c.ymd}
                type="button"
                className={`date-picker-day${c.other ? ' other' : ''}${c.ymd === todayYmd ? ' today' : ''}${
                  c.ymd === value ? ' selected' : ''
                }`}
                onClick={() => pick(c.ymd)}
                title={c.ymd}
                aria-label={c.ymd}
              >
                {c.day}
              </button>
            ))}
          </div>
          <div className="date-picker-foot">
            <button type="button" onClick={() => pick('')} disabled={!value}>
              {t('清除', 'Clear')}
            </button>
            <button type="button" onClick={() => pick(todayYmd)}>
              {t('今天', 'Today')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
