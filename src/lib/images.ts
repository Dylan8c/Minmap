import type { TopicImage } from '../types'

/** 图片缓存：dataURL → HTMLImageElement，加载完成后通知画布重绘 */
const cache = new Map<string, HTMLImageElement>()
const listeners = new Set<() => void>()
const MAX_CACHE = 160

/** 支持的图片文件扩展名 */
export const IMAGE_FILE_RE = /\.(png|jpe?g|gif|webp)$/i

export function isImageFilePath(path: string): boolean {
  return IMAGE_FILE_RE.test(path.trim())
}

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

/** 按比例缩放到默认节点展示范围（最大 220×160，最小 48×36） */
export function fitImageDimensions(
  naturalWidth: number,
  naturalHeight: number,
  maxW = 220,
  maxH = 160,
): { width: number; height: number } {
  if (!naturalWidth || !naturalHeight || naturalWidth <= 0 || naturalHeight <= 0) {
    return { width: 168, height: 96 }
  }
  const scale = Math.min(1, maxW / naturalWidth, maxH / naturalHeight)
  let w = Math.round(naturalWidth * scale)
  let h = Math.round(naturalHeight * scale)
  if (w < 48) {
    w = 48
    h = Math.max(36, Math.min(maxH, Math.round((w * naturalHeight) / naturalWidth)))
  }
  if (h < 36) {
    h = 36
    w = Math.max(48, Math.min(maxW, Math.round((h * naturalWidth) / naturalHeight)))
  }
  return { width: w, height: h }
}

/** 加载图片并获取适合在节点内展示的默认宽高 */
export function loadImageMeta(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      cache.set(src, img)
      resolve(fitImageDimensions(img.naturalWidth, img.naturalHeight))
    }
    img.onerror = () => resolve({ width: 168, height: 96 })
    img.src = src
  })
}

/** 计算节点内图片展示区域的宽高（同时用于布局测量、Canvas 绘制与 SVG 导出） */
export function computeImageBoxSize(
  image: TopicImage,
  manualContentW?: number,
): { width: number; height: number } {
  const loaded = getImage(image.src)
  const rawW =
    typeof image.width === 'number' && image.width > 0
      ? image.width
      : loaded && loaded.naturalWidth > 0
        ? fitImageDimensions(loaded.naturalWidth, loaded.naturalHeight).width
        : 168
  const rawH =
    typeof image.height === 'number' && image.height > 0
      ? image.height
      : loaded && loaded.naturalHeight > 0
        ? fitImageDimensions(loaded.naturalWidth, loaded.naturalHeight).height
        : 96
  const ratio = rawW > 0 && rawH > 0 ? rawW / rawH : 168 / 96

  if (manualContentW && manualContentW > 0) {
    const w = Math.max(48, Math.round(manualContentW))
    const h = Math.max(36, Math.min(360, Math.round(w / ratio)))
    return { width: w, height: h }
  }
  const w = Math.max(48, Math.min(360, Math.round(rawW)))
  const h = Math.max(36, Math.min(320, Math.round(rawH)))
  return { width: w, height: h }
}
