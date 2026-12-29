import type { Lang, LangPref } from '../types'

/** 将语言偏好解析为实际语言；system 跟随系统语言（非中文环境用英文） */
export function resolveLang(pref: LangPref): Lang {
  if (pref === 'zh' || pref === 'en') return pref
  const nav = typeof navigator !== 'undefined' ? navigator.language || '' : 'zh'
  return nav.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

let currentLang: Lang = 'zh'

export function setRuntimeLang(lang: Lang) {
  currentLang = lang
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'
  }
}

export function getRuntimeLang(): Lang {
  return currentLang
}

/** 中英文案切换：英文模式返回英文，否则返回中文 */
export function t(zh: string, en: string): string {
  return currentLang === 'en' ? en : zh
}
