import type { MapDoc, ThemePalette } from '../types'
import { getActiveSheet } from './tree'
import { computeSheetLayout } from './layout'
import { renderToSvg } from './svg'
import { renderToJpegDataUrl } from './render'
import { toMarkdown, toOpml } from './markdown'
import { bytesToBase64, jpegToPdf } from './pdf'
import { t } from './lang'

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
  return trimmed || t('脑图', 'Mind Map')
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
      filterLabel: t('Markdown 大纲', 'Markdown Outline'),
    })
  }
  if (kind === 'opml') {
    return window.api.exportFile({
      base64: textToBase64(toOpml(sheet.root, base)),
      name: base,
      ext: 'opml',
      filterLabel: t('OPML 大纲', 'OPML Outline'),
    })
  }
  const layout = computeSheetLayout(sheet, { fontFamily: sheet.fontFamily })
  if (kind === 'svg') {
    return window.api.exportFile({
      base64: textToBase64(renderToSvg(layout, palette, sheet)),
      name: base,
      ext: 'svg',
      filterLabel: t('SVG 矢量图', 'SVG Vector Image'),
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
    filterLabel: t('PDF 文档', 'PDF Document'),
  })
}
