import { THEMES, registerTheme, sanitizePalette } from './themes'
import type { ThemePalette } from '../types'

/** 主题包文件格式标识 */
const PACK_FORMAT = 'minmap-theme'
const PACK_VERSION = 1

/** 把当前主题导出为主题包 JSON（可分享给他人导入） */
export function exportThemePack(theme: string): string {
  const palette = THEMES[theme] || THEMES.classic
  return `${JSON.stringify({ format: PACK_FORMAT, version: PACK_VERSION, ...palette }, null, 2)}\n`
}

export type ImportThemeResult = { ok: true; palette: ThemePalette } | { ok: false; error: string }

/** 解析并校验主题包 JSON（注册到主题列表，写入本地存储） */
export function importThemePack(json: string): ImportThemeResult {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return { ok: false, error: '不是有效的 JSON 文件' }
  }
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '主题包内容为空或格式错误' }
  }
  const obj = raw as Record<string, unknown>
  if (obj.format !== undefined && obj.format !== PACK_FORMAT) {
    return { ok: false, error: '不是 Minmap 主题包文件' }
  }
  const palette = sanitizePalette(obj)
  if (!palette) {
    return { ok: false, error: '主题包缺少必要的颜色字段，已拒绝导入' }
  }
  registerTheme(palette, true)
  return { ok: true, palette }
}
