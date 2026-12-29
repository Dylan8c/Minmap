import type { ThemeName, ThemePalette } from '../types'

export const THEMES: Record<string, ThemePalette> = {
  classic: {
    name: 'classic',
    label: '经典蓝',
    labelEn: 'Classic Blue',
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
    labelEn: 'Business Gray',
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
    labelEn: 'Fresh Green',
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
    labelEn: 'Midnight',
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
    labelEn: 'Sunset Orange',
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
    labelEn: 'Minimal Mono',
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

/** 节点图标库（按场景分类的 emoji） */
export interface IconCategory {
  id: string
  label: string
  icons: string[]
}

export const ICON_CATEGORIES: IconCategory[] = [
  {
    id: 'common',
    label: '常用',
    icons: ['⭐', '🔥', '✅', '⚠️', '❗', '❓', '📌', '💡', '📝', '🎯', '🚀', '📊', '🔍', '📎', '⏰', '🏆'],
  },
  {
    id: 'work',
    label: '工作',
    icons: [
      '💼', '📋', '📅', '📆', '🗂️', '📁', '📂', '📈', '📉', '📑', '📄', '📃', '🧾', '✏️', '🖊️', '📐',
      '📏', '🧮', '💻', '🖥️', '⌨️', '🖨️', '📞', '📧', '📨', '👥', '🤝', '💬', '🗨️', '🗣️', '🔔', '📣',
    ],
  },
  {
    id: 'mark',
    label: '标记',
    icons: ['✅', '❌', '⭕', '🚫', '⚡', '⭐', '🌟', '✨', '💯', '🔴', '🟠', '🟡', '🟢', '🔵', '🟣', '⚫', '⚪', '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤'],
  },
  {
    id: 'study',
    label: '学习',
    icons: ['📚', '📖', '✍️', '🎓', '🧠', '🔬', '🔭', '🧪', '🧩', '📓', '📒', '📕', '📗', '📘', '📙', '🖇️', '📍', '🔖', '🗒️', '🧐', '🤓', '💭'],
  },
  {
    id: 'life',
    label: '生活',
    icons: ['🏠', '🏡', '🏢', '🏖️', '✈️', '🚗', '🚌', '🚇', '🧳', '🎒', '🍎', '🍕', '☕', '🍵', '🎵', '🎬', '🎮', '📷', '🎨', '🎁', '🎉', '🎂', '🛒', '🛏️'],
  },
  {
    id: 'nature',
    label: '自然',
    icons: ['🌱', '🌿', '🍀', '🌳', '🌲', '🌸', '🌼', '🌻', '🌞', '🌙', '☁️', '🌈', '❄️', '💧', '🌊', '⛰️', '🏔️', '🌍', '🔥', '🍃', '🌵', '🌴'],
  },
  {
    id: 'symbol',
    label: '符号',
    icons: ['➡️', '⬅️', '⬆️', '⬇️', '↗️', '↘️', '🔄', '🔁', '➕', '➖', '✖️', '➗', '✔️', '☑️', '🔘', '🔲', '🔳', '⏳', '⌛', '⏱️', '🔒', '🔓', '🔑', '🔗'],
  },
  {
    id: 'mood',
    label: '表情',
    icons: ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🙂', '😉', '😊', '😍', '🤔', '😎', '🥳', '😭', '😡', '👍', '👎', '👏', '🙌', '🙏', '💪', '👀', '🤯'],
  },
  {
    id: 'health',
    label: '健康',
    icons: ['🏃', '🚴', '🧘', '💪', '❤️', '🩺', '💊', '🥗', '🍎', '💧', '😴', '🛌', '☀️', '🧴', '🦷', '👟'],
  },
]

/** 常用图标快捷选择 */
export const ICON_CHOICES = ICON_CATEGORIES[0].icons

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
