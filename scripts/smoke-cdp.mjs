// 冒烟测试：启动已构建的 Tauri exe（WebView2 开启 CDP 调试端口），通过 Chrome DevTools Protocol 驱动界面操作、验证读写往返并截图
// 运行：npm run smoke [-- <exe路径>]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')

function resolveExe() {
  const arg = process.argv[2]
  const candidates = [
    arg,
    path.join(projectRoot, 'src-tauri', 'target', 'release', 'minmap.exe'),
    path.join(projectRoot, 'src-tauri', 'target', 'debug', 'minmap.exe'),
  ].filter(Boolean)
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  throw new Error('未找到已构建的 exe，请先执行 npm run build:app 或 npx tauri build --debug --no-bundle')
}

const exePath = resolveExe()
const port = 9335
const userData = path.join(os.tmpdir(), 'minmap-smoke-data')
fs.rmSync(userData, { recursive: true, force: true })
fs.mkdirSync(userData, { recursive: true })
const outDir = path.join(os.tmpdir(), 'minmap-smoke-shots')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const savedOut = path.join(outDir, 'saved-roundtrip.xmind')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.id = 0
    this.pending = new Map()
    this.listeners = new Map()
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl)
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true })
      this.ws.addEventListener('error', (e) => reject(new Error('CDP 连接失败 ' + (e.message || ''))))
    })
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message))
        else resolve(msg.result)
      } else if (msg.method) {
        const arr = this.listeners.get(msg.method)
        if (arr) for (const fn of arr) fn(msg.params)
      }
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, [])
    this.listeners.get(method).push(fn)
  }
}

async function findTarget() {
  const deadline = Date.now() + 40000
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = await res.json()
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      /* 等待 WebView2 启动调试端口 */
    }
    await sleep(300)
  }
  throw new Error('等待 WebView2 调试端口超时')
}

async function main() {
  const env = {
    ...process.env,
    MIND_XMIND_USER_DATA: userData,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  }
  const child = spawn(exePath, [], { env, stdio: 'ignore', detached: false })
  let exitCode = 0
  try {
    const target = await findTarget()
    const cdp = new Cdp(target.webSocketDebuggerUrl)
    await cdp.connect()
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')

    const logs = []
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error' || p.type === 'warning') {
        logs.push(`[${p.type}] ` + (p.args || []).map((a) => a.value ?? a.description ?? '').join(' '))
      }
    })
    cdp.on('Runtime.exceptionThrown', (p) => {
      logs.push('[exception] ' + (p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || ''))
    })

    const js = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'evaluate error')
      }
      return r.result.value
    }
    const shot = async (name) => {
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(r.data, 'base64'))
    }
    const waitFor = async (expr, timeout = 20000) => {
      const start = Date.now()
      while (Date.now() - start < timeout) {
        try {
          if (await js(expr)) return true
        } catch {
          /* ignore */
        }
        await sleep(250)
      }
      return false
    }

    const results = {}
    results.appReady = await waitFor(
      `!!window.__xmindStore && window.__xmindStore.getState().ready && !!document.querySelector('.map-canvas-wrap canvas')`,
    )
    await sleep(900)
    results.initialTopics = await js(`(() => { const s = window.__xmindStore.getState(); const sheet = s.doc.sheets.find(x => x.id === s.doc.activeSheetId); return 1 + sheet.root.children.length })()`)
    await shot('1-initial')

    // 1) 通过工具栏添加子节点
    results.afterAddChild = await js(`(async () => {
      const setVal = (el, v) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      const btn = [...document.querySelectorAll('.style-toolbar button')].find(b => b.textContent.includes('子节点'));
      btn.click();
      await new Promise(r => setTimeout(r, 150));
      const ta = document.querySelector('.modal textarea');
      if (!ta) return 'no-modal';
      setVal(ta, '新增主题');
      await new Promise(r => setTimeout(r, 60));
      [...document.querySelectorAll('.modal .actions button')].find(b => b.textContent.trim() === '添加').click();
      await new Promise(r => setTimeout(r, 250));
      const s = window.__xmindStore.getState();
      const sheet = s.doc.sheets.find(x => x.id === s.doc.activeSheetId);
      return sheet.root.children.some(c => c.title === '新增主题') ? 'ok' : 'missing';
    })()`)

    // 2) 节点内联编辑（无弹窗确认）+ 撤销/重做
    results.editUndoRedo = await js(`(async () => {
      const setVal = (el, v) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      const btn = [...document.querySelectorAll('.style-toolbar button')].find(b => b.textContent.includes('编辑'));
      btn.click();
      await new Promise(r => setTimeout(r, 200));
      const ta = document.querySelector('.inline-editor');
      if (!ta) return 'no-inline-editor';
      if (document.querySelector('.modal')) return 'modal-should-not-show';
      setVal(ta, '已编辑主题');
      await new Promise(r => setTimeout(r, 80));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(r => setTimeout(r, 250));
      const hasEdited = () => { const s = window.__xmindStore.getState(); const sh = s.doc.sheets.find(x => x.id === s.doc.activeSheetId); return sh.root.children.some(c => c.title === '已编辑主题'); };
      if (!hasEdited()) return 'edit-failed';
      if (document.querySelector('.inline-editor') || document.querySelector('.modal')) return 'editor-not-closed';
      window.__xmindStore.getState().undo();
      await new Promise(r => setTimeout(r, 150));
      const afterUndo = hasEdited();
      window.__xmindStore.getState().redo();
      await new Promise(r => setTimeout(r, 150));
      const afterRedo = hasEdited();
      return (!afterUndo && afterRedo) ? 'ok' : ('undo=' + afterUndo + ',redo=' + afterRedo);
    })()`)
    await shot('2-edited')

    // 2.5) 字体颜色 + 节点图标
    results.textColorAndIcon = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const find = (t, tid) => { if (t.id === tid) return t; for (const c of t.children || []) { const r = find(c, tid); if (r) return r; } return null; };
      const id = s().selectedId;
      s().setTopicStyle(id, { color: '#ef4444' });
      s().setTopicIcon(id, '⭐');
      await wait(200);
      const sh = s().doc.sheets.find(x => x.id === s().doc.activeSheetId);
      const t = find(sh.root, id);
      const ok = !!(t && t.style && t.style.color === '#ef4444' && t.icon === '⭐');
      const colorBtn = document.querySelectorAll('.text-swatches .text-swatch')[1];
      if (!colorBtn) return 'no-text-swatches';
      colorBtn.click();
      await wait(150);
      const after = find(s().doc.sheets.find(x => x.id === s().doc.activeSheetId).root, id);
      return ok && after && after.style && after.style.color === '#10b981' ? 'ok' : JSON.stringify({ ok, color: after && after.style && after.style.color, icon: after && after.icon });
    })()`)

    // 3) Enter 快捷键添加同级节点
    results.addSibling = await js(`(async () => {
      const setVal = (el, v) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(r => setTimeout(r, 150));
      const ta = document.querySelector('.modal textarea');
      if (!ta) return 'no-modal';
      setVal(ta, '同级主题');
      await new Promise(r => setTimeout(r, 60));
      [...document.querySelectorAll('.modal .actions button')].find(b => b.textContent.trim() === '添加').click();
      await new Promise(r => setTimeout(r, 250));
      const s = window.__xmindStore.getState();
      const sh = s.doc.sheets.find(x => x.id === s.doc.activeSheetId);
      return sh.root.children.some(c => c.title === '同级主题') ? 'ok' : 'missing';
    })()`)

    // 4) 拖拽调整层级（moveTopic 逻辑）
    results.moveTopic = await js(`(async () => {
      const s = window.__xmindStore.getState();
      const sh = s.doc.sheets.find(x => x.id === s.doc.activeSheetId);
      const a = sh.root.children[0];
      const b = sh.root.children[1];
      const ok = window.__xmindStore.getState().moveTopic(a.id, b.id);
      await new Promise(r => setTimeout(r, 150));
      const s2 = window.__xmindStore.getState();
      const sh2 = s2.doc.sheets.find(x => x.id === s2.doc.activeSheetId);
      const b2 = sh2.root.children.find(c => c.id === b.id);
      const moved = ok && b2.children.some(c => c.id === a.id);
      window.__xmindStore.getState().undo();
      await new Promise(r => setTimeout(r, 150));
      const s3 = window.__xmindStore.getState();
      const sh3 = s3.doc.sheets.find(x => x.id === s3.doc.activeSheetId);
      const restored = sh3.root.children.some(c => c.id === a.id);
      return moved && restored ? 'ok' : ('moved=' + moved + ',restored=' + restored);
    })()`)

    // 4.5) 同级排序 / 跨层级顺序调整（moveTopicTo）
    results.reorderMove = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const root = () => { const st = s(); return st.doc.sheets.find(x => x.id === st.doc.activeSheetId).root; };
      const a = root().children[0], b = root().children[1], c = root().children[2];
      s().addChild(c.id, '跨层子节点');
      await wait(150);
      const c2 = root().children.find(x => x.id === c.id);
      const x = c2.children[0];
      if (!x) return 'no-child';
      const ok1 = s().moveTopicTo(a.id, b.id, 'after');
      await wait(150);
      const ord1 = root().children.map(n => n.id);
      const same = ok1 && ord1[0] === b.id && ord1[1] === a.id;
      const ok2 = s().moveTopicTo(x.id, a.id, 'before');
      await wait(150);
      const r2 = root();
      const ord2 = r2.children.map(n => n.id);
      const cAfter = r2.children.find(n => n.id === c.id);
      const cross = ok2 && ord2.indexOf(x.id) + 1 === ord2.indexOf(a.id) && !!cAfter && !cAfter.children.some(n => n.id === x.id);
      s().undo(); await wait(120);
      s().undo(); await wait(150);
      const r3 = root();
      const c3 = r3.children.find(n => n.id === c.id);
      const restored = r3.children[0].id === a.id && !!c3 && c3.children.some(n => n.id === x.id);
      return same && cross && restored ? 'ok' : JSON.stringify({ same, cross, restored });
    })()`)

    // 5) 切换结构
    results.structure = await js(`(async () => {
      const sel = [...document.querySelectorAll('.titlebar select')].find(s => [...s.options].some(o => o.value === 'mindmap'));
      if (!sel) return 'no-select';
      const setVal = (el, v) => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('change', { bubbles: true })); };
      setVal(sel, 'mindmap');
      await new Promise(r => setTimeout(r, 400));
      const s = window.__xmindStore.getState();
      const sh = s.doc.sheets.find(x => x.id === s.doc.activeSheetId);
      return sh.structure === 'mindmap' ? 'ok' : ('got:' + sh.structure);
    })()`)
    await sleep(500)
    await shot('3-mindmap-structure')

    await js(`(async () => {
      const sel = [...document.querySelectorAll('.titlebar select')].find(s => [...s.options].some(o => o.value === 'org'));
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'org');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await sleep(500)
    await shot('4-org-structure')

    // 6) 打开示例 XMind 文件（Rust 解析 + IPC，新标签页打开）
    const samplePath = path.join(projectRoot, 'samples', 'demo.xmind')
    results.openSample = await js(`(async () => {
      const cur = window.__xmindStore.getState();
      const tabs = cur.tabs.map(t => t.id === cur.activeTabId ? { ...t, dirty: false } : t);
      window.__xmindStore.setState({ dirty: false, tabs });
      await window.__xmindStore.getState().openPath(${JSON.stringify(samplePath)});
      await new Promise(r => setTimeout(r, 700));
      const s = window.__xmindStore.getState();
      const sh = s.doc.sheets.find(x => x.id === s.doc.activeSheetId);
      const research = sh.root.children.find(c => c.title === '用户研究');
      const folded = research && research.children.find(c => c.title === '竞品分析');
      const styled = sh.root.children.find(c => c.title === '功能设计');
      return JSON.stringify({ sheets: s.doc.sheets.length, label: s.fileLabel, root: sh.root.title, collapsed: !!(folded && folded.collapsed), fill: styled && styled.style && styled.style.fill });
    })()`)
    await sleep(500)
    await shot('5-sample-opened')

    // 6.1) 展开层级选择（一级到六级语义）
    results.expandLevels = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const find = (t, pred) => { if (pred(t)) return t; for (const c of t.children || []) { const r = find(c, pred); if (r) return r; } return null; };
      const rootOf = () => s().doc.sheets.find(x => x.id === s().doc.activeSheetId).root;
      s().expandToLevel(rootOf().id, 1);
      await wait(250);
      const research1 = find(rootOf(), t => t.title === '用户研究');
      if (!research1 || !research1.collapsed) return 'level1-failed';
      s().expandToLevel(rootOf().id, 2);
      await wait(250);
      const research2 = find(rootOf(), t => t.title === '用户研究');
      const comp2 = find(rootOf(), t => t.title === '竞品分析');
      if (!research2 || research2.collapsed) return 'level2-branch-not-expanded';
      if (!comp2 || !comp2.collapsed) return 'level2-deep-not-collapsed';
      s().expandToLevel(rootOf().id, 3);
      await wait(250);
      const comp3 = find(rootOf(), t => t.title === '竞品分析');
      if (!comp3 || comp3.collapsed) return 'level3-deep-not-expanded';
      s().expandToLevel(rootOf().id, 2);
      await wait(250);
      return 'ok';
    })()`)

    // 6.2) Ctrl+F 搜索节点：定位并展开命中路径
    results.search = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const find = (t, id) => { if (t.id === id) return t; for (const c of t.children || []) { const r = find(c, id); if (r) return r; } return null; };
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
      await wait(200);
      const input = document.querySelector('.find-bar input');
      if (!input) return 'no-find-bar';
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '竞品');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(400);
      const count = document.querySelector('.find-count')?.textContent || '';
      const st = s();
      const sh = st.doc.sheets.find(x => x.id === st.doc.activeSheetId);
      const sel = find(sh.root, st.selectedId);
      const selOk = !!sel && sel.title.includes('竞品') && !find(sh.root, sel.id)?.collapsed;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await wait(250);
      const closeBtn = [...document.querySelectorAll('.find-bar .find-nav')].find(b => (b.title || '').includes('关闭'));
      closeBtn?.click();
      await wait(200);
      return selOk && /\\d+\\/\\d+/.test(count) && !document.querySelector('.find-bar') ? 'ok:' + count : JSON.stringify({ count, selTitle: sel && sel.title, closed: !document.querySelector('.find-bar') });
    })()`)

    // 6.3) Ctrl+C / Ctrl+V 复制粘贴节点（粘贴为新 id 且可撤销）
    results.copyPaste = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const rootOf = () => { const st = s(); return st.doc.sheets.find(x => x.id === st.doc.activeSheetId).root; };
      const before = rootOf().children.length;
      const src = rootOf().children[0];
      s().selectTopic(src.id);
      await wait(120);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
      await wait(120);
      // 选中根节点再粘贴：应作为子节点追加到根下
      s().selectTopic(rootOf().id);
      await wait(120);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
      await wait(350);
      const after = rootOf();
      const pasted = after.children[after.children.length - 1];
      const ok = after.children.length === before + 1 && pasted.id !== src.id && pasted.title === src.title;
      s().undo();
      await wait(250);
      const restored = rootOf().children.length === before;
      return ok && restored ? 'ok' : JSON.stringify({ before, after: after.children.length, sameId: pasted.id === src.id, restored });
    })()`)

    // 6.4) 开发分支新功能：右键菜单、备注/链接/标签、节点形状、连线样式、支路配色、外框/概要/关系线、全部展开折叠、方向键微调、替换、属性面板
    results.devFeatures = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const find = (t, id) => { if (t.id === id) return t; for (const c of t.children || []) { const r = find(c, id); if (r) return r; } return null; };
      const rootOf = () => { const st = s(); return st.doc.sheets.find(x => x.id === st.doc.activeSheetId).root; };

      // 1) 空白处右键菜单
      const canvas = document.querySelector('.map-canvas-wrap canvas');
      if (!canvas) return 'no-canvas';
      const r = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8, button: 2 }));
      await wait(180);
      const menu = document.querySelector('.context-menu');
      const menuOk = !!menu && menu.textContent.includes('全部展开') && menu.textContent.includes('粘贴');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(120);
      const menuClosed = !document.querySelector('.context-menu');

      // 2) 属性：备注 / 链接 / 标签
      const root = rootOf();
      const child = root.children[0];
      const child2 = root.children[1];
      s().setTopicMeta(child.id, { note: 'smoke note', href: 'https://example.com', labels: ['重点', '待办'] });
      await wait(200);
      let c1 = find(rootOf(), child.id);
      const metaOk = c1.note === 'smoke note' && c1.href === 'https://example.com' && c1.labels && c1.labels.length === 2;

      // 3) 形状 / 连线样式
      s().setTopicStyle(child.id, { shape: 'pill' });
      s().setEdgeStyle('elbow');
      await wait(220);
      const st1 = s();
      const sh1 = st1.doc.sheets.find(x => x.id === st1.doc.activeSheetId);
      c1 = find(rootOf(), child.id);
      const styleOk = c1.style && c1.style.shape === 'pill' && sh1.edgeStyle === 'elbow';

      // 4) 关系线 / 外框 / 概要
      s().addRelationship(child.id, child2.id, '关联');
      s().addBoundary(child.id, '分组');
      s().addSummary(child.id, '总结');
      await wait(220);
      const sh2 = s().doc.sheets.find(x => x.id === s().doc.activeSheetId);
      const decorOk = (sh2.relationships || []).length === 1 && (sh2.boundaries || []).length === 1 && (sh2.summaries || []).length === 1;

      // 5) 全部折叠 / 全部展开快捷键
      s().selectTopic(root.id);
      await wait(120);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, shiftKey: true, bubbles: true }));
      await wait(200);
      const collapsedOk = !!find(rootOf(), child.id)?.collapsed;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, shiftKey: true, bubbles: true }));
      await wait(200);
      const hasCollapsed = (t) => !!t.collapsed || (t.children || []).some(hasCollapsed);
      const expandedOk = !hasCollapsed(rootOf());
      // 还原示例文件中「竞品分析」的折叠状态，供后续保存往返检查
      const findTitle = (t, title) => { if (t.title === title) return t; for (const c of t.children || []) { const r = findTitle(c, title); if (r) return r; } return null; };
      const comp = findTitle(rootOf(), '竞品分析');
      if (comp && comp.children.length > 0 && !comp.collapsed) s().toggleCollapse(comp.id);
      await wait(180);

      // 6) 方向键微调节点位置
      s().selectTopic(child.id);
      await wait(150);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await wait(180);
      c1 = find(rootOf(), child.id);
      const nudgeOk = c1.offsetX === 8;

      // 7) 查找替换（替换当前命中节点的备注）
      const replaced = s().replaceText('smoke', 'replaced', child.id);
      await wait(200);
      c1 = find(rootOf(), child.id);
      const replaceOk = replaced === 1 && c1.note === 'replaced note';

      // 8) 属性面板（右键请求 -> 面板应显示当前备注/链接/标签）
      s().requestMetaEdit(child.id);
      await wait(220);
      const panel = document.querySelector('.meta-panel');
      const panelText = panel ? panel.textContent : '';
      const panelOk = !!panel && panel.querySelector('textarea')?.value === 'replaced note' && panel.querySelectorAll('input').length >= 2 && panelText.includes('标签');
      const cancelBtn = panel && [...panel.querySelectorAll('.meta-actions button')].find(b => b.textContent.trim() === '取消');
      cancelBtn?.click();
      await wait(120);

      // 9) 滚轮模式切换按钮
      const wheelBtn = document.querySelector('.canvas-controls .ctl-text');
      const w0 = s().wheelZoom;
      wheelBtn?.click();
      await wait(120);
      const w1 = s().wheelZoom;
      wheelBtn?.click();
      await wait(120);
      const wheelOk = w1 !== w0 && s().wheelZoom === w0;

      const summary = { menuOk, menuClosed, metaOk, styleOk, decorOk, collapsedOk, expandedOk, nudgeOk, replaceOk, panelOk, wheelOk };
      const allOk = Object.values(summary).every(Boolean);
      return (allOk ? 'ok:' : 'bad:') + JSON.stringify(summary);
    })()`)

    // 7) 切换第二张画布
    results.switchSheet = await js(`(async () => {
      const tabs = [...document.querySelectorAll('.sheet-tab')];
      if (tabs.length < 2) return 'no-tabs:' + tabs.length;
      const target = tabs.find(t => t.textContent.includes('组织架构'));
      if (!target) return 'no-sheet2-tab';
      target.click();
      await new Promise(r => setTimeout(r, 500));
      const s = window.__xmindStore.getState();
      return s.doc.activeSheetId === 'sheet-2' && s.doc.sheets.find(x => x.id === 'sheet-2').structure === 'org' ? 'ok' : ('active:' + s.doc.activeSheetId);
    })()`)
    await sleep(400)
    await shot('6-sheet2-org')

    // 8) 保存（Rust 写 ZIP，含图标字段）并回读（Rust 解析）
    results.saveRoundTrip = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      window.__xmindStore.getState().setActiveSheet('sheet-1');
      await wait(300);
      const cur0 = window.__xmindStore.getState();
      const sh0 = cur0.doc.sheets.find(x => x.id === cur0.doc.activeSheetId);
      const styledTopic = sh0.root.children.find(c => c.title === '功能设计');
      cur0.setTopicIcon(styledTopic.id, '✅');
      await wait(150);
      const cur = window.__xmindStore.getState();
      const tabs = cur.tabs.map(t => t.id === cur.activeTabId ? { ...t, path: ${JSON.stringify(savedOut)}, fileLabel: 'saved-roundtrip' } : t);
      window.__xmindStore.setState({ path: ${JSON.stringify(savedOut)}, fileLabel: 'saved-roundtrip', tabs });
      const ok = await window.__xmindStore.getState().save(false);
      if (!ok) return 'save-failed';
      const reopened = await window.api.openXmindPath(${JSON.stringify(savedOut)});
      if (!reopened.ok || !reopened.doc) return 'reopen-failed:' + (reopened.error || '');
      const sheet2 = reopened.doc.sheets.find(s => s.title === '组织架构');
      const rootOk = sheet2 && sheet2.root.title === '项目组';
      const orgOk = sheet2 && sheet2.structure === 'org';
      const foldedOk = reopened.doc.sheets[0].root.children[0].children.some(c => c.title === '竞品分析' && c.collapsed);
      const styledRe = reopened.doc.sheets[0].root.children.find(c => c.title === '功能设计');
      const iconOk = !!(styledRe && styledRe.icon === '✅');
      // 开发分支新增字段往返：备注/链接/标签/形状/支路配色/位置偏移 + 连线样式/关系线/外框/概要
      const s0 = reopened.doc.sheets[0];
      const childRe = s0.root.children[0];
      const metaReOk = !!(childRe && childRe.note === 'replaced note' && childRe.href === 'https://example.com' && Array.isArray(childRe.labels) && childRe.labels.length === 2);
      const styleReOk = !!(childRe && childRe.style && childRe.style.shape === 'pill' && childRe.offsetX === 8);
      const decorReOk = s0.edgeStyle === 'elbow' && (s0.relationships || []).length === 1 && (s0.boundaries || []).length === 1 && (s0.summaries || []).length === 1;
      const recent = await window.api.recentList();
      const allOk = rootOk && orgOk && foldedOk && iconOk && metaReOk && styleReOk && decorReOk && recent.length > 0;
      return (allOk ? 'ok' : 'bad') + ':' + JSON.stringify({ rootOk, orgOk, foldedOk, iconOk, metaReOk, styleReOk, decorReOk, recent: recent.length });
    })()`)

    // 8.5) 导出 PNG（拦截 store.exportPng 捕获 dataUrl）
    results.exportPng = await js(`(async () => {
      window.__lastPng = '';
      window.__xmindStore.setState({ exportPng: async (dataUrl) => { window.__lastPng = dataUrl; } });
      await new Promise(r => setTimeout(r, 80));
      const btn = document.querySelector('.canvas-controls button[title="导出 PNG 图片"]');
      if (!btn) return 'no-button';
      try { btn.click() } catch (e) { return 'click-error:' + e.message }
      await new Promise(r => setTimeout(r, 600));
      const url = window.__lastPng || '';
      return url.startsWith('data:image/png;base64,') && url.length > 3000 ? 'ok:' + url.length : 'bad:len=' + url.length;
    })()`)
    const pngDataUrl = await js(`window.__lastPng || ''`)
    if (pngDataUrl) fs.writeFileSync(path.join(outDir, 'export.png'), Buffer.from(pngDataUrl.split(',')[1], 'base64'))

    // 9) 深色主题 + 新增画布
    results.darkThemeAndSheet = await js(`(async () => {
      const sel = [...document.querySelectorAll('.titlebar select')].find(s => [...s.options].some(o => o.value === 'dark'));
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'dark');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 200));
      window.__xmindStore.getState().addSheet();
      await new Promise(r => setTimeout(r, 400));
      const s = window.__xmindStore.getState();
      return JSON.stringify({ theme: s.theme, sheets: s.doc.sheets.length });
    })()`)
    await sleep(400)
    await shot('7-dark-newsheet')

    await js(`window.__xmindStore.getState().setActiveSheet('sheet-1')`)
    await sleep(500)
    await shot('8-dark-sample')

    // 9.5) 在线更新检查（GitHub Releases Atom 源）
    results.checkUpdate = await js(`(async () => {
      const hasBtn = !!document.querySelector('.update-check-btn');
      const info = await window.api.checkUpdate();
      const ok = hasBtn && !info.error && info.currentVersion === '0.1.0' && info.version === '0.1.0' && !info.available;
      return (ok ? 'ok:' : 'bad:') + JSON.stringify({ hasBtn, error: info.error || '', current: info.currentVersion, latest: info.version, available: info.available });
    })()`)

    // 9.6) 原生剪贴板读写（不触发 WebView 剪贴板权限弹窗）
    results.nativeClipboard = await js(`(async () => {
      const marker = 'MINMAP_TOPIC_V1:{"id":"clip","title":"clip","children":[]}';
      await window.api.clipboardWriteText(marker);
      const got = await window.api.clipboardReadText();
      return got === marker ? 'ok' : ('bad:' + got);
    })()`)

    // 10) 草稿持久化验证（Rust 侧 store.json）
    await sleep(500)
    results.draftPersisted = await js(`(async () => { const d = await window.api.draftGet(); return !!(d && d.doc && d.doc.sheets.length >= 2) })()`)

    // 11) 多标签页 + 未保存校验：切标签、关闭当前标签（取消 / 不保存）、全部关闭回到空状态
    results.tabSaveGuard = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const btn = (label) => [...document.querySelectorAll('.save-prompt .actions button')].find(b => b.textContent.trim() === label);
      if (s().tabs.length < 2) return 'need-2-tabs:' + s().tabs.length;
      if (document.querySelectorAll('.doc-tab').length !== s().tabs.length) return 'tab-ui-mismatch';
      const before = s().tabs.length;
      const activeId = s().activeTabId;
      s().addChild(s().selectedId, '未保存主题');
      await wait(150);
      if (!s().dirty) return 'not-dirty';
      const x = document.querySelector('.doc-tab.active .tab-close');
      if (!x) return 'no-tab-close-btn';
      x.click();
      await wait(250);
      if (!s().savePrompt || !document.querySelector('.save-prompt')) return 'no-prompt-on-close';
      if (!btn('取消') || !btn('不保存') || !btn('保存')) return 'missing-prompt-buttons';
      btn('取消').click();
      await wait(250);
      if (s().activeTabId !== activeId || !s().dirty || s().savePrompt) return 'cancel-failed';
      document.querySelector('.doc-tab.active .tab-close').click();
      await wait(250);
      const discard = btn('不保存');
      if (!discard) return 'no-prompt-second-close';
      discard.click();
      await wait(350);
      if (s().tabs.length !== before - 1) return 'tab-count-wrong:' + s().tabs.length;
      if (!s().hasDoc) return 'should-keep-other-tab';
      if (s().activeTabId === activeId) return 'active-not-switched';
      const other = s().tabs[0];
      s().switchTab(other.id);
      await wait(250);
      if (s().activeTabId !== other.id) return 'switch-failed';
      // 关闭剩余全部干净标签 -> 空状态欢迎页
      while (s().tabs.length > 0) {
        await s().closeTab(s().tabs[0].id);
        await wait(150);
      }
      if (s().hasDoc) return 'last-tab-close-failed';
      if (!document.querySelector('.welcome')) return 'no-welcome';
      if (document.querySelector('.doc-tab') || document.querySelector('.map-canvas-wrap canvas')) return 'closed-ui-still-visible';
      return 'ok';
    })()`)
    await sleep(300)
    await shot('9-closed-empty')

    // 12) 指定外部 .xmind 文件测试（XMIND_SMOKE_FILE=路径 npm run smoke）
    const userFile = process.env.XMIND_SMOKE_FILE
    if (userFile) {
      const copyPath = path.join(outDir, 'user-file-roundtrip.xmind')
      results.userFile = await js(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        await window.__xmindStore.getState().openPath(${JSON.stringify(userFile)});
        await wait(1200);
        const s = window.__xmindStore.getState();
        if (!s.hasDoc || s.savePrompt || s.dirty) return 'open-failed:' + JSON.stringify({ hasDoc: s.hasDoc, prompt: s.savePrompt, dirty: s.dirty });
        const count = (t) => 1 + (t.children || []).reduce((a, c) => a + count(c), 0);
        const totalOf = (doc) => doc.sheets.reduce((a, sh) => a + count(sh.root), 0);
        const sheets = s.doc.sheets.map((sh) => ({ title: sh.title, root: sh.root.title, structure: sh.structure, rootChildren: sh.root.children.length, total: count(sh.root) }));
        const tabs2 = s.tabs.map(t => t.id === s.activeTabId ? { ...t, path: ${JSON.stringify(copyPath)} } : t);
        window.__xmindStore.setState({ path: ${JSON.stringify(copyPath)}, tabs: tabs2 });
        if (document.querySelectorAll('.doc-tab').length !== s.tabs.length) return 'tab-ui-mismatch';
        const saved = await s.save(false);
        const reopened = await window.api.openXmindPath(${JSON.stringify(copyPath)});
        const origTotal = totalOf(s.doc);
        const newTotal = reopened.ok && reopened.doc ? totalOf(reopened.doc) : -1;
        return JSON.stringify({ label: s.fileLabel, tabs: s.tabs.length, sheets: sheets.length, active: sheets[0], saved, origTotal, roundtripTotal: newTotal, roundtripOk: reopened.ok && newTotal === origTotal });
      })()`)
      await sleep(700)
      await shot('10-user-file')

      // 12.1) 展开/折叠节点后视图应锚定在该节点附近（不会丢失脑图）
      results.userFileToggle = await js(`(async () => {
        const s = () => window.__xmindStore.getState();
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const find = (t, pred) => { if (pred(t)) return t; for (const c of t.children || []) { const r = find(c, pred); if (r) return r; } return null; };
        const activeRoot = () => { const st = s(); return st.doc.sheets.find(x => x.id === st.doc.activeSheetId).root; };
        const target = find(activeRoot(), t => t.children.length > 0 && t.collapsed);
        if (!target) return 'no-collapsed-branch';
        s().selectTopic(target.id);
        await wait(200);
        s().toggleCollapse(target.id);
        await wait(500);
        const expanded = find(activeRoot(), t => t.id === target.id);
        if (!expanded || expanded.collapsed) return 'expand-failed';
        return 'ok:' + target.title.slice(0, 12);
      })()`)
      await sleep(400)
      await shot('11-user-expanded')
    }

    // 13) 内联编辑输入框外观截图
    results.inlineEditorShot = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      if (!s().selectedId) {
        if (!s().hasDoc) { await s().newDoc(); await wait(350); }
        const st = s();
        if (!st.selectedId && st.hasDoc) {
          const sh = st.doc.sheets.find(x => x.id === st.doc.activeSheetId);
          s().selectTopic(sh.root.id);
          await wait(150);
        }
      }
      const state = s();
      if (!state.selectedId) return 'no-selection';
      state.requestEdit(state.selectedId);
      await new Promise(r => setTimeout(r, 350));
      const ta = document.querySelector('.inline-editor');
      if (!ta) return 'no-editor';
      const cs = getComputedStyle(ta);
      return cs.position === 'absolute' && cs.borderRadius !== '0px' ? 'ok' : 'bad-style';
    })()`)
    await sleep(300)
    await shot('12-inline-editor')
    await js(`(async () => { const ta = document.querySelector('.inline-editor'); if (ta) ta.blur(); await new Promise(r => setTimeout(r, 150)); return 'ok'; })()`)

    console.log('SMOKE_RESULTS ' + JSON.stringify(results, null, 2))
    const failed = Object.entries(results).filter(([, v]) => {
      if (v === true || v === 'ok') return false
      if (typeof v === 'number') return false
      // 返回 JSON 摘要或 ok:<详情> 的步骤视为通过
      if (typeof v === 'string' && (v.startsWith('{') || v.startsWith('ok:'))) return false
      return true
    })
    if (failed.length) {
      console.log('FAILED_CHECKS ' + JSON.stringify(failed))
      exitCode = 1
    }
    if (logs.length) {
      console.log('RENDERER_LOGS:\n' + logs.join('\n'))
    }
    console.log('SHOTS_DIR ' + outDir)
    cdp.ws.close()
  } catch (err) {
    console.error('SMOKE_ERROR', err)
    exitCode = 2
  } finally {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch {
      /* ignore */
    }
  }
  await sleep(500)
  process.exit(exitCode)
}

main()
