export interface FontOption {
  id: string
  label: string
  hint: string
  /** Canvas / SVG 使用的完整字体回退栈 */
  stack: string
}

/** 免费可用的系统字体列表（Windows / macOS 自带字体，无需额外安装或授权；缺少时自动回退同风格系统字体） */
export const FONT_OPTIONS: FontOption[] = [
  { id: 'default', label: '默认无衬线', hint: '跟随系统', stack: '"Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif' },
  { id: 'pingfang', label: '苹方', hint: 'macOS 自带', stack: '"PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif' },
  { id: 'yahei', label: '微软雅黑', hint: 'Windows 自带', stack: '"Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif' },
  { id: 'dengxian', label: '等线', hint: 'Windows 自带', stack: '"DengXian", "Microsoft YaHei", sans-serif' },
  { id: 'simhei', label: '黑体', hint: 'Windows 自带', stack: '"SimHei", "Heiti SC", sans-serif' },
  { id: 'simsun', label: '宋体', hint: 'Windows 自带', stack: '"SimSun", "Songti SC", serif' },
  { id: 'kaiti', label: '楷体', hint: 'Windows 自带', stack: '"KaiTi", "Kaiti SC", serif' },
  { id: 'fangsong', label: '仿宋', hint: 'Windows 自带', stack: '"FangSong", "STFangsong", serif' },
  { id: 'youyuan', label: '幼圆', hint: 'Windows 自带', stack: '"YouYuan", "Yuanti SC", sans-serif' },
  { id: 'arial', label: 'Arial', hint: '西文字体', stack: 'Arial, "Microsoft YaHei", sans-serif' },
  { id: 'georgia', label: 'Georgia', hint: '西文衬线', stack: 'Georgia, "SimSun", serif' },
]

export const FONT_IDS = new Set(FONT_OPTIONS.map((f) => f.id))

export function resolveFontStack(id?: string | null): string {
  const hit = FONT_OPTIONS.find((f) => f.id === id)
  return hit ? hit.stack : FONT_OPTIONS[0].stack
}

export function fontLabel(id?: string | null): string {
  const hit = FONT_OPTIONS.find((f) => f.id === id)
  return hit ? hit.label : FONT_OPTIONS[0].label
}
