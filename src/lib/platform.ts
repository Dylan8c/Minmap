/** 平台判断与快捷键展示适配（不改变键盘事件处理，事件层已同时兼容 Ctrl / Meta） */

export const isMac =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform || ''} ${navigator.userAgent || ''}`)

/** 把 "Ctrl + Shift + E" 这类 Windows 风格快捷键文案转换为当前平台显示（macOS 显示为 ⌘⇧E） */
export function shortcutLabel(label: string): string {
  if (!isMac) return label
  return label
    .replace(/Ctrl/g, '⌘')
    .replace(/Shift/g, '⇧')
    .replace(/Alt/g, '⌥')
    .replace(/\s*\+\s*/g, '')
    .trim()
}
