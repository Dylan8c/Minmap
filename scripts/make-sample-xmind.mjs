// 生成示例 XMind 文件：samples/demo.xmind（含两张画布、节点样式与折叠分支）
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'samples')
fs.mkdirSync(outDir, { recursive: true })

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function buildZip(entries) {
  const chunks = []
  const central = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const raw = Buffer.from(content, 'utf8')
    const comp = zlib.deflateRawSync(raw)
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(comp.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    chunks.push(local, nameBuf, comp)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt16LE(8, 10)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(comp.length, 20)
    cd.writeUInt32LE(raw.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, nameBuf)
    offset += local.length + nameBuf.length + comp.length
  }
  const centralBuf = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...chunks, centralBuf, eocd])
}

let seq = 0
const topic = (title, extra = {}) => ({ id: `t${++seq}`, class: 'topic', title, ...extra })
const attached = (children) => ({ attached: children })

const sheet1Root = topic('产品规划 2026', {
  structureClass: 'org.xmind.ui.logic.right',
  children: attached([
    topic('用户研究', {
      children: attached([
        topic('访谈 12 位用户'),
        topic('问卷 300 份'),
        topic('竞品分析', {
          branch: 'folded',
          children: attached([topic('功能对比'), topic('价格策略')]),
        }),
      ]),
    }),
    topic('功能设计', {
      style: { id: 's1', type: 'topic', properties: { 'svg:fill': '#8b5cf6', 'fo:color': '#ffffff' } },
      children: attached([topic('脑图编辑'), topic('导出 PNG'), topic('多画布')]),
    }),
    topic('上线计划', {
      children: attached([topic('内测'), topic('公测'), topic('正式发布')]),
    }),
  ]),
})

const sheet2Root = topic('项目组', {
  structureClass: 'org.xmind.ui.org-chart.down',
  children: attached([
    topic('研发', { children: attached([topic('前端'), topic('桌面端')]) }),
    topic('设计', { children: attached([topic('交互'), topic('视觉')]) }),
    topic('测试', { children: attached([topic('功能测试'), topic('自动化')]) }),
  ]),
})

const content = [
  {
    id: 'sheet-1',
    class: 'sheet',
    title: '产品规划',
    structureClass: 'org.xmind.ui.logic.right',
    rootTopic: sheet1Root,
  },
  {
    id: 'sheet-2',
    class: 'sheet',
    title: '组织架构',
    structureClass: 'org.xmind.ui.org-chart.down',
    rootTopic: sheet2Root,
  },
]

const entries = {
  'content.json': JSON.stringify(content, null, 2),
  'metadata.json': JSON.stringify({ creator: { name: 'Minmap Sample', version: '0.1.0' }, activeSheetId: 'sheet-1' }, null, 2),
  'manifest.json': JSON.stringify({ 'file-entries': { 'content.json': {}, 'metadata.json': {} } }, null, 2),
}

const outPath = path.join(outDir, 'demo.xmind')
fs.writeFileSync(outPath, buildZip(entries))
console.log('sample generated:', outPath, fs.statSync(outPath).size, 'bytes')
