import type { ThemeName, ThemePalette } from '../types'

export const THEMES: Record<string, ThemePalette> = {
  classic: {
    name: 'classic',
    label: '经典蓝',
    dark: false,
    canvasBg: '#f6f7fb',
    grid: '#dfe3ee',
    rootFill: '#2f6fed',
    rootText: '#ffffff',
    branchColors: ['#2f6fed', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#64748b'],
    nodeBg: '#ffffff',
    nodeText: '#1f2937',
    edge: '#b7c1d8',
    shadow: 'rgba(15, 23, 42, 0.10)',
    selection: '#f59e0b',
    toggleBg: '#ffffff',
    toggleText: '#4b5563',
  },
  business: {
    name: 'business',
    label: '商务灰',
    dark: false,
    canvasBg: '#ffffff',
    grid: '#eceef2',
    rootFill: '#1f2937',
    rootText: '#ffffff',
    branchColors: ['#2563eb', '#0ea5e9', '#0d9488', '#7c3aed', '#b45309', '#475569'],
    nodeBg: '#ffffff',
    nodeText: '#1f2937',
    edge: '#c3cbd8',
    shadow: 'rgba(15, 23, 42, 0.08)',
    selection: '#2563eb',
    toggleBg: '#ffffff',
    toggleText: '#374151',
  },
  fresh: {
    name: 'fresh',
    label: '清新绿',
    dark: false,
    canvasBg: '#f3faf6',
    grid: '#d8ecdf',
    rootFill: '#15803d',
    rootText: '#ffffff',
    branchColors: ['#16a34a', '#0891b2', '#65a30d', '#2563eb', '#e879a0', '#d97706'],
    nodeBg: '#ffffff',
    nodeText: '#1f2e26',
    edge: '#a9cfb7',
    shadow: 'rgba(21, 128, 61, 0.10)',
    selection: '#f59e0b',
    toggleBg: '#ffffff',
    toggleText: '#166534',
  },
  dark: {
    name: 'dark',
    label: '暗夜',
    dark: true,
    canvasBg: '#161922',
    grid: '#262c3c',
    rootFill: '#4c8dff',
    rootText: '#ffffff',
    branchColors: ['#4c8dff', '#f5a524', '#2dd4bf', '#f87171', '#a78bfa', '#38bdf8', '#f472b6', '#94a3b8'],
    nodeBg: '#232838',
    nodeText: '#e6e9f2',
    edge: '#454f66',
    shadow: 'rgba(0, 0, 0, 0.45)',
    selection: '#f5a524',
    toggleBg: '#232838',
    toggleText: '#c3cadb',
  },
  sunset: {
    name: 'sunset',
    label: '暖阳橙',
    dark: false,
    canvasBg: '#fff9f2',
    grid: '#f3e2d2',
    rootFill: '#ea580c',
    rootText: '#ffffff',
    branchColors: ['#f97316', '#e11d48', '#d97706', '#7c3aed', '#0d9488', '#db2777', '#2563eb', '#78716c'],
    nodeBg: '#ffffff',
    nodeText: '#3b2314',
    edge: '#e7c3a3',
    shadow: 'rgba(180, 83, 9, 0.12)',
    selection: '#f97316',
    toggleBg: '#ffffff',
    toggleText: '#9a3412',
  },
  minimal: {
    name: 'minimal',
    label: '极简黑白',
    dark: false,
    canvasBg: '#fafafa',
    grid: '#e5e5e5',
    rootFill: '#18181b',
    rootText: '#ffffff',
    branchColors: ['#18181b', '#52525b', '#3f3f46', '#71717a', '#27272a', '#a1a1aa'],
    nodeBg: '#ffffff',
    nodeText: '#18181b',
    edge: '#a1a1aa',
    shadow: 'rgba(0, 0, 0, 0.08)',
    selection: '#18181b',
    toggleBg: '#ffffff',
    toggleText: '#3f3f46',
  },
}

export const THEME_ORDER: string[] = ['classic', 'business', 'fresh', 'dark', 'sunset', 'minimal']

/** 自定义主题包本地存储键 */
const CUSTOM_KEY = 'minmap-custom-themes'

/** 允许的颜色写法：#rgb / #rrggbb / #rrggbbaa / rgb() / rgba() */
const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const RGB_RE = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/i

export function isValidColor(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const v = value.trim()
  return HEX_RE.test(v) || RGB_RE.test(v)
}

/** 校验并规范化外部导入的主题配色（不合法返回 null） */
export function sanitizePalette(raw: unknown): ThemePalette | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const label = typeof o.label === 'string' ? o.label.trim().slice(0, 24) : ''
  if (!label) return null
  const pick = (key: string) => (isValidColor(o[key]) ? String(o[key]).trim() : null)
  const canvasBg = pick('canvasBg')
  const rootFill = pick('rootFill')
  const rootText = pick('rootText')
  const nodeBg = pick('nodeBg')
  const nodeText = pick('nodeText')
  const edge = pick('edge')
  const selection = pick('selection')
  const toggleBg = pick('toggleBg')
  const toggleText = pick('toggleText')
  if (!canvasBg || !rootFill || !rootText || !nodeBg || !nodeText || !edge || !selection || !toggleBg || !toggleText) {
    return null
  }
  const branchColors = Array.isArray(o.branchColors)
    ? o.branchColors.filter(isValidColor).map((c) => String(c).trim()).slice(0, 12)
    : []
  const shadow = isValidColor(o.shadow) ? String(o.shadow).trim() : 'rgba(15, 23, 42, 0.10)'
  const grid = pick('grid') || '#e3e6ee'
  return {
    name: `custom:${label}`,
    label,
    dark: !!o.dark,
    canvasBg,
    grid,
    rootFill,
    rootText,
    branchColors: branchColors.length ? branchColors : [rootFill, '#f59e0b', '#10b981', '#ef4444'],
    nodeBg,
    nodeText,
    edge,
    shadow,
    selection,
    toggleBg,
    toggleText,
  }
}

function persistCustomThemes() {
  const list = THEME_ORDER.filter((name) => name.startsWith('custom:')).map((name) => THEMES[name])
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(list))
  } catch {
    /* localStorage 不可用时仅当前会话生效 */
  }
}

/** 注册主题（persist=true 时写入本地存储） */
export function registerTheme(palette: ThemePalette, persist = false) {
  THEMES[palette.name] = palette
  if (!THEME_ORDER.includes(palette.name)) THEME_ORDER.push(palette.name)
  if (persist) persistCustomThemes()
}

/** 删除自定义主题包 */
export function removeCustomTheme(name: string) {
  if (!name.startsWith('custom:')) return
  delete THEMES[name]
  const idx = THEME_ORDER.indexOf(name)
  if (idx >= 0) THEME_ORDER.splice(idx, 1)
  persistCustomThemes()
}

/** 启动时载入本地保存的自定义主题包 */
export function loadCustomThemes() {
  try {
    const raw = localStorage.getItem(CUSTOM_KEY)
    if (!raw) return
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return
    for (const item of arr) {
      const palette = sanitizePalette(item)
      if (palette) registerTheme(palette)
    }
  } catch {
    /* 损坏的本地数据直接忽略 */
  }
}

export function isThemeName(v: unknown): v is ThemeName {
  return typeof v === 'string' && !!THEMES[v]
}

/** 节点填充色 / 字体颜色快捷色板（样式工具栏用） */
export const COLOR_SWATCHES = [
  '#2f6fed',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#06b6d4',
  '#ec4899',
  '#64748b',
]

/** 节点图标选择（emoji） */
export const ICON_CHOICES = [
  '⭐',
  '🔥',
  '✅',
  '⚠️',
  '❗',
  '❓',
  '📌',
  '💡',
  '📝',
  '🎯',
  '🚀',
  '📊',
  '🔍',
  '📎',
  '⏰',
  '🏆',
]

export function applyTheme(theme: ThemeName) {
  const t = THEMES[theme] || THEMES.classic
  const root = document.documentElement
  const dark = t.dark
  root.dataset.theme = theme
  const vars: Record<string, string> = {
    '--bg': t.canvasBg,
    '--panel': dark ? '#1e2230' : '#ffffff',
    '--panel-2': dark ? '#262b3b' : '#f3f5f9',
    '--border': dark ? '#323a4d' : '#e3e6ee',
    '--text': dark ? '#e6e9f2' : '#1f2430',
    '--text-dim': dark ? '#8f97ab' : '#6b7280',
    '--text-faint': dark ? '#67708a' : '#9aa3b4',
    '--accent': dark ? '#4c8dff' : '#2f6fed',
    '--accent-soft': dark ? 'rgba(76,141,255,0.18)' : 'rgba(47,111,237,0.10)',
    '--danger': '#e5484d',
    '--canvas-bg': t.canvasBg,
  }
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v)
}
