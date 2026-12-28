import type { MapDoc, ThemePalette } from '../types'
import { getActiveSheet } from './tree'
import { computeLayout } from './layout'
import { renderToSvg } from './svg'
import { renderToJpegDataUrl } from './render'
import { toMarkdown, toOpml } from './markdown'
import { bytesToBase64, jpegToPdf } from './pdf'

export type ExportKind = 'svg' | 'pdf' | 'md' | 'opml'

export interface ExportResult {
  ok: boolean
  canceled?: boolean
  error?: string
}

function textToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text))
}

function baseName(name: string): string {
  const trimmed = name.replace(/\.(xmind|md|markdown|svg|pdf|opml|txt)$/i, '').trim()
  return trimmed || '脑图'
}

/** 导出当前画布为 SVG / PDF / Markdown / OPML（弹系统保存对话框） */
export async function exportDoc(
  kind: ExportKind,
  doc: MapDoc,
  palette: ThemePalette,
  name: string,
): Promise<ExportResult> {
  const sheet = getActiveSheet(doc)
  const base = baseName(name)
  if (kind === 'md') {
    return window.api.exportFile({
      base64: textToBase64(toMarkdown(sheet.root)),
      name: base,
      ext: 'md',
      filterLabel: 'Markdown 大纲',
    })
  }
  if (kind === 'opml') {
    return window.api.exportFile({
      base64: textToBase64(toOpml(sheet.root, base)),
      name: base,
      ext: 'opml',
      filterLabel: 'OPML 大纲',
    })
  }
  const layout = computeLayout(sheet.root, sheet.structure, { fontFamily: sheet.fontFamily })
  if (kind === 'svg') {
    return window.api.exportFile({
      base64: textToBase64(renderToSvg(layout, palette, sheet)),
      name: base,
      ext: 'svg',
      filterLabel: 'SVG 矢量图',
    })
  }
  const jpeg = renderToJpegDataUrl(layout, palette, sheet)
  const pxW = Math.ceil(layout.width + 96) * 2
  const pxH = Math.ceil(layout.height + 96) * 2
  const bytes = jpegToPdf(jpeg.split(',')[1] || '', pxW, pxH)
  return window.api.exportFile({
    base64: bytesToBase64(bytes),
    name: base,
    ext: 'pdf',
    filterLabel: 'PDF 文档',
  })
}
