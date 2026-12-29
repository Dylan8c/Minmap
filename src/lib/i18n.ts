import { useStore } from '../store'
import { t } from './lang'

export { t, getRuntimeLang, resolveLang, setRuntimeLang } from './lang'

/** 订阅界面语言变化，返回中英文案切换函数；语言切换时组件自动重渲染 */
export function useT(): (zh: string, en: string) => string {
  useStore((s) => s.lang)
  return t
}
