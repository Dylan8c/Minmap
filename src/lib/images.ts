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

/** 写入图片缓存并保证总数不超过 MAX_CACHE，避免插图/替换图片后缓存无限增长 */
function rememberImage(src: string, img: HTMLImageElement): void {
  if (cache.has(src)) cache.delete(src)
  cache.set(src, img)
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value
    if (typeof oldest !== 'string') break
    cache.delete(oldest)
  }
}

export function getImage(src: string): HTMLImageElement | null {
  if (!src) return null
  const hit = cache.get(src)
  if (hit) {
    if (hit.complete && hit.naturalWidth > 0) return hit
    return null
  }
  const img = new Image()
  img.onload = () => {
    for (const fn of listeners) fn()
  }
  img.onerror = () => {
    cache.delete(src)
  }
  img.src = src
  rememberImage(src, img)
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
      rememberImage(src, img)
      resolve(fitImageDimensions(img.naturalWidth, img.naturalHeight))
    }
    img.onerror = () => resolve({ width: 168, height: 96 })
    img.src = src
  })
}

const MIN_IMAGE_W = 48
const MIN_IMAGE_H = 36
const MAX_IMAGE_W = 360
const MAX_IMAGE_H = 320

/**
 * 在给定最大宽高内按比例适配图片尺寸：
 * 任一边被限制时按原始比例回算另一边，避免宽高分别裁剪导致比例失真。
 */
function fitImageSizeByRatio(
  ratio: number,
  startWidth: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const safeRatio = ratio > 0 && Number.isFinite(ratio) ? ratio : 168 / 96
  const limitW = Math.max(MIN_IMAGE_W, maxWidth)
  const limitH = Math.max(MIN_IMAGE_H, maxHeight)
  let width = Math.max(MIN_IMAGE_W, Math.min(limitW, startWidth))
  let height = width / safeRatio
  if (height > limitH) {
    height = limitH
    width = height * safeRatio
  }
  if (height < MIN_IMAGE_H) {
    height = MIN_IMAGE_H
    width = height * safeRatio
  }
  if (width > limitW) {
    width = limitW
    height = width / safeRatio
  }
  if (width < MIN_IMAGE_W) {
    width = MIN_IMAGE_W
    height = width / safeRatio
  }
  // 极端长宽比下约束可能互相冲突，最后再做一次边界保护
  width = Math.max(MIN_IMAGE_W, Math.min(limitW, width))
  height = Math.max(MIN_IMAGE_H, Math.min(limitH, height))
  return { width: Math.round(width), height: Math.round(height) }
}

/** 计算节点内图片展示区域的宽高（同时用于布局测量、Canvas 绘制与 SVG 导出） */
export function computeImageBoxSize(
  image: TopicImage,
  manualContentW?: number,
): { width: number; height: number } {
  const loaded = getImage(image.src)
  const fallback = fitImageDimensions(
    loaded?.naturalWidth || 0,
    loaded?.naturalHeight || 0,
  )
  const rawW =
    typeof image.width === 'number' && image.width > 0
      ? image.width
      : loaded && loaded.naturalWidth > 0
        ? fallback.width
        : 168
  const rawH =
    typeof image.height === 'number' && image.height > 0
      ? image.height
      : loaded && loaded.naturalHeight > 0
        ? fallback.height
        : 96
  const ratio = rawW > 0 && rawH > 0 ? rawW / rawH : 168 / 96

  if (manualContentW && manualContentW > 0) {
    return fitImageSizeByRatio(ratio, manualContentW, manualContentW, MAX_IMAGE_H)
  }
  return fitImageSizeByRatio(ratio, rawW, MAX_IMAGE_W, MAX_IMAGE_H)
}
