/**
 * 把一张 JPEG 图片封装成单页 PDF（无第三方依赖）。
 * 仅写入图片 XObject 与一个内容流，生成的 PDF 1.4 可被常见阅读器/打印打开。
 */
export function jpegToPdf(jpegBase64: string, pxWidth: number, pxHeight: number): Uint8Array {
  const jpeg = base64ToBytes(jpegBase64)
  const longest = Math.max(pxWidth, pxHeight)
  // 1px ≈ 0.75pt；超长图等比缩到 1800pt（约 63cm），避免阅读器拒绝超大页面
  const scale = Math.min(0.75, 1800 / longest)
  const pageW = Math.max(1, +(pxWidth * scale).toFixed(2))
  const pageH = Math.max(1, +(pxHeight * scale).toFixed(2))

  const chunks: (string | Uint8Array)[] = []
  let size = 0
  const push = (chunk: string | Uint8Array) => {
    chunks.push(chunk)
    size += chunk.length
  }
  const offsets: number[] = []

  const content = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`

  push('%PDF-1.4\n')
  push('%\u00e2\u00e3\u00cf\u00d3\n')

  offsets[1] = size
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')

  offsets[2] = size
  push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n')

  offsets[3] = size
  push(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
      '/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
  )

  offsets[4] = size
  push(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${Math.round(pxWidth)} /Height ${Math.round(pxHeight)} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
  )
  push(jpeg)
  push('\nendstream\nendobj\n')

  offsets[5] = size
  push(`5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`)

  const xrefOffset = size
  let xref = 'xref\n0 6\n0000000000 65535 f \n'
  for (let i = 1; i <= 5; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  push(xref)
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)

  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    if (typeof chunk === 'string') {
      for (let i = 0; i < chunk.length; i++) out[at++] = chunk.charCodeAt(i) & 0xff
    } else {
      out.set(chunk, at)
      at += chunk.length
    }
  }
  return out
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64
  const bin = atob(clean)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Uint8Array → base64（分块处理，避免大文件超出调用栈） */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}
