export interface FontOption {
  id: string
  label: string
  hint: string
  labelEn: string
  hintEn: string
  /** Canvas / SVG 使用的完整字体回退栈 */
  stack: string
}

/** 免费可用的系统字体列表（Windows / macOS 自带字体，无需额外安装或授权；缺少时自动回退同风格系统字体） */
export const FONT_OPTIONS: FontOption[] = [
  { id: 'default', label: '默认无衬线', hint: '跟随系统', labelEn: 'System Sans', hintEn: 'Follows system', stack: '"Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif' },
  { id: 'pingfang', label: '苹方', hint: 'macOS 自带', labelEn: 'PingFang', hintEn: 'macOS built-in', stack: '"PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif' },
  { id: 'yahei', label: '微软雅黑', hint: 'Windows 自带', labelEn: 'Microsoft YaHei', hintEn: 'Windows built-in', stack: '"Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif' },
  { id: 'dengxian', label: '等线', hint: 'Windows 自带', labelEn: 'DengXian', hintEn: 'Windows built-in', stack: '"DengXian", "Microsoft YaHei", sans-serif' },
  { id: 'simhei', label: '黑体', hint: 'Windows 自带', labelEn: 'SimHei', hintEn: 'Windows built-in', stack: '"SimHei", "Heiti SC", sans-serif' },
  { id: 'simsun', label: '宋体', hint: 'Windows 自带', labelEn: 'SimSun', hintEn: 'Windows built-in', stack: '"SimSun", "Songti SC", serif' },
  { id: 'kaiti', label: '楷体', hint: 'Windows 自带', labelEn: 'KaiTi', hintEn: 'Windows built-in', stack: '"KaiTi", "Kaiti SC", serif' },
  { id: 'fangsong', label: '仿宋', hint: 'Windows 自带', labelEn: 'FangSong', hintEn: 'Windows built-in', stack: '"FangSong", "STFangsong", serif' },
  { id: 'youyuan', label: '幼圆', hint: 'Windows 自带', labelEn: 'YouYuan', hintEn: 'Windows built-in', stack: '"YouYuan", "Yuanti SC", sans-serif' },
  { id: 'arial', label: 'Arial', hint: '西文字体', labelEn: 'Arial', hintEn: 'Western font', stack: 'Arial, "Microsoft YaHei", sans-serif' },
  { id: 'georgia', label: 'Georgia', hint: '西文衬线', labelEn: 'Georgia', hintEn: 'Western serif', stack: 'Georgia, "SimSun", serif' },
]

export const FONT_IDS = new Set(FONT_OPTIONS.map((f) => f.id))

export function resolveFontStack(id?: string | null): string {
  const hit = FONT_OPTIONS.find((f) => f.id === id)
  return hit ? hit.stack : FONT_OPTIONS[0].stack
}

export function fontLabel(id?: string | null, en = false): string {
  const hit = FONT_OPTIONS.find((f) => f.id === id)
  if (!hit) return en ? FONT_OPTIONS[0].labelEn : FONT_OPTIONS[0].label
  return en ? hit.labelEn : hit.label
}
