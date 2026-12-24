/** 图片缓存：dataURL → HTMLImageElement，加载完成后通知画布重绘 */
const cache = new Map<string, HTMLImageElement>()
const listeners = new Set<() => void>()
const MAX_CACHE = 160

export function getImage(src: string): HTMLImageElement | null {
  if (!src) return null
  const hit = cache.get(src)
  if (hit) {
    if (hit.complete && hit.naturalWidth > 0) return hit
    return null
  }
  if (cache.size >= MAX_CACHE) {
    // 简单淘汰最早的一批，避免长时间编辑时内存持续增长
    let drop = Math.floor(MAX_CACHE / 4)
    for (const key of cache.keys()) {
      cache.delete(key)
      if (--drop <= 0) break
    }
  }
  const img = new Image()
  img.onload = () => {
    for (const fn of listeners) fn()
  }
  img.onerror = () => {
    cache.delete(src)
  }
  img.src = src
  cache.set(src, img)
  return null
}

/** 订阅图片加载完成事件，返回取消订阅函数 */
export function onImageLoaded(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
