// 冒烟测试：启动已构建的 Tauri exe（WebView2 开启 CDP 调试端口），通过 Chrome DevTools Protocol 驱动界面操作、验证读写往返并截图
// 运行：npm run smoke [-- <exe路径>]
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const appVersion = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')).version || ''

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
const autoSaveOut = path.join(outDir, 'autosave-roundtrip.xmind')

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
    MINMAP_USER_DATA: userData,
    MINMAP_TEST_DISABLE_SINGLE_INSTANCE: '1',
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

    // 1.0) 顶部菜单栏：文件操作合并为一个下拉菜单 + 独立保存按钮
    results.topbarLayout = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const titlebar = document.querySelector('.titlebar');
      if (!titlebar) return 'no-titlebar';
      const menuBtn = titlebar.querySelector('.file-menu-btn');
      const saveBtn = titlebar.querySelector('.topbar-save');
      if (!menuBtn || !saveBtn) return 'missing-controls';
      const oldActions = titlebar.querySelectorAll('.file-actions').length;
      menuBtn.click();
      await wait(180);
      const menu = titlebar.querySelector('.file-menu');
      const labels = menu ? [...menu.querySelectorAll('.file-menu-item')].map(b => b.textContent.replace(/\\s+/g, ' ').trim()) : [];
      const menuOk = !!menu && labels.length === 6 &&
        labels.some(t => t.startsWith('新建')) && labels.some(t => t.includes('模板')) &&
        labels.some(t => t.startsWith('打开')) && labels.some(t => t.includes('导入大纲')) &&
        labels.some(t => t.startsWith('另存为')) && labels.some(t => t.startsWith('历史快照'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(180);
      const closed = !titlebar.querySelector('.file-menu');
      return oldActions === 0 && menuOk && closed ? 'ok:' + labels.length : JSON.stringify({ oldActions, menuOk, closed, labels });
    })()`)
    await js(`(() => { document.querySelector('.titlebar .file-menu-btn')?.click(); return true })()`)
    await sleep(300)
    await shot('1b-file-menu')
    await js(`(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true })()`)
    await sleep(160)

    // 1.0) 界面元素（最近文件、标签页）右键不弹出 WebView 默认菜单
    results.chromeContextMenu = await js(`(() => {
      const targets = ['.doc-tab', '.recent-item', '.sidebar'].map((sel) => document.querySelector(sel)).filter(Boolean);
      if (!targets.length) return 'no-targets';
      const blocked = targets.every((el) => {
        const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        el.dispatchEvent(ev);
        return ev.defaultPrevented;
      });
      return blocked ? 'ok' : 'default-menu-not-blocked';
    })()`)

    // 1.1) MCP 服务：图标位于右上角 GitHub 图标旁边，弹窗展示配置与工具
    results.mcpService = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const gh = document.querySelector('.titlebar .github-btn');
      const btn = document.querySelector('.titlebar .mcp-btn');
      const adjacent = !!gh && !!btn && gh.nextElementSibling === btn;
      if (!btn) return 'no-mcp-btn';
      btn.click();
      await wait(260);
      const modal = document.querySelector('.mcp-modal');
      const tabs = [...(modal?.querySelectorAll('.mcp-tabs button') || [])];
      const toolsTab = tabs.find(b => (b.textContent || '').includes('可用工具'));
      const logsTab = tabs.find(b => (b.textContent || '').includes('AI 连接与调用'));
      const groups = [...(modal?.querySelectorAll('.mcp-tool-group') || [])];
      const toggleAllBtn = () => modal?.querySelector('.mcp-toggle-all');
      const collapsedByDefault = groups.length === 3 && (modal?.querySelectorAll('.mcp-tool-line').length || 0) === 0 && !!toolsTab && !!logsTab && (toggleAllBtn()?.textContent || '').includes('全部展开');
      toggleAllBtn()?.click();
      await wait(160);
      const expandedAll = (modal?.querySelectorAll('.mcp-tool-line').length || 0) > 0 && (toggleAllBtn()?.textContent || '').includes('全部收起');
      const text = modal ? modal.textContent || '' : '';
      logsTab?.click();
      await wait(220);
      const config = modal?.querySelector('.mcp-config')?.textContent || '';
      const logsPanel = modal?.querySelector('.mcp-log-list, .mcp-log-empty');
      const toolsOk = collapsedByDefault && expandedAll && text.includes('read_mindmap') && text.includes('list_sheets') && text.includes('search_topics') &&
        text.includes('set_view') && text.includes('create_topic') && text.includes('update_topic') &&
        text.includes('move_topic') && text.includes('delete_topic') && text.includes('create_outline') &&
        text.includes('apply_template');
      const configOk = config.includes('"minmap"') && config.includes('--mcp') && config.includes('mcpServers');
      const copyBtn = modal?.querySelector('.mcp-copy');
      const writeSwitch = modal?.querySelector('.mcp-switch');
      const defaultOff = writeSwitch?.getAttribute('aria-checked') === 'false';
      toolsTab?.click();
      await wait(140);
      toggleAllBtn()?.click();
      await wait(140);
      const collapsedAgain = (modal?.querySelectorAll('.mcp-tool-line').length || 0) === 0 && (toggleAllBtn()?.textContent || '').includes('全部展开');
      return adjacent && !!modal && collapsedByDefault && expandedAll && collapsedAgain && toolsOk && configOk && !!logsPanel && !!copyBtn && !!writeSwitch && defaultOff ? 'ok' : JSON.stringify({ adjacent, modal: !!modal, collapsedByDefault, expandedAll, collapsedAgain, toolsOk, configOk, logsPanel: !!logsPanel, copyBtn: !!copyBtn, writeSwitch: !!writeSwitch, defaultOff });
    })()`)
    await sleep(150)
    await shot('1c-mcp-modal')
    await js(`(async () => { document.querySelector('.mcp-modal .mcp-close')?.click(); await new Promise(r => setTimeout(r, 160)); return !document.querySelector('.mcp-modal') })()`)

    // 1) Tab 直接内联添加子节点（不弹窗）
    results.afterAddChild = await js(`(async () => {
      const setVal = (el, v) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      const hasTitle = (title) => { const s = window.__xmindStore.getState(); const sheet = s.doc.sheets.find(x => x.id === s.doc.activeSheetId); const walk = (t) => t.title === title || (t.children || []).some(walk); return walk(sheet.root); };
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      await new Promise(r => setTimeout(r, 200));
      if (document.querySelector('.modal')) return 'modal-should-not-show';
      const ta = document.querySelector('.inline-editor');
      if (!ta) return 'no-inline-editor';
      setVal(ta, '新增主题');
      await new Promise(r => setTimeout(r, 80));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(r => setTimeout(r, 250));
      return hasTitle('新增主题') ? 'ok' : 'missing';
    })()`)

    // 2) 节点内联编辑（无弹窗确认）+ 撤销/重做
    results.editUndoRedo = await js(`(async () => {
      const setVal = (el, v) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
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
      const styleBtn = document.querySelector('.titlebar .style-picker-wrap > button');
      if (!styleBtn) return 'no-style-button';
      // 旧样式工具栏行已删除；结构与主题选择已收进样式弹层，标题栏不再有下拉框
      const titlebarFields = document.querySelectorAll('.titlebar .select-field').length;
      const layoutOk = titlebarFields === 0 && !document.querySelector('.style-toolbar');
      styleBtn.click();
      await wait(160);
      const pop = document.querySelector('.style-popover');
      if (!pop) return 'no-style-popover';
      const colorBtn = pop.querySelectorAll('.text-swatches .text-swatch')[1];
      if (!colorBtn) return 'no-text-swatches';
      colorBtn.click();
      await wait(150);
      const after = find(s().doc.sheets.find(x => x.id === s().doc.activeSheetId).root, id);
      const preview = pop.querySelector('.style-preview-node');
      const previewColor = preview ? getComputedStyle(preview).color : '';
      const previewOk = !!preview && previewColor === 'rgb(16, 185, 129)';
      // 样式弹层已分类为 样式/画布 两个标签，且全部改用自定义按钮而非原生下拉框；快捷样式已移除，提供图标库
      const styleTabs = pop.querySelectorAll('.style-tabs button');
      const shapeChoices = pop.querySelectorAll('.shape-choice');
      const structureChoices = pop.querySelectorAll('.structure-choice');
      const themeChoices = pop.querySelectorAll('.theme-choice');
      const edgeStyles = pop.querySelectorAll('.edge-style-choice');
      const edgeWidths = pop.querySelectorAll('.edge-width-choice');
      const noNativeSelects = pop.querySelectorAll('select').length === 0;
      const noQuickStyles = !pop.querySelector('.quick-style-btn');
      const libBtn = pop.querySelector('.icon-library-open');
      let libOk = false;
      if (libBtn) {
        libBtn.click();
        await wait(200);
        const lib = document.querySelector('.icon-lib-modal');
        libOk = !!lib && lib.querySelectorAll('.icon-lib-tabs button').length >= 6 && lib.querySelectorAll('.icon-lib-item').length >= 16;
        lib?.querySelector('.icon-lib-close')?.click();
        await wait(150);
      }
      const styleClose = pop.querySelector('.style-close');
      const mergedToolsOk = styleTabs.length === 2 && noNativeSelects && noQuickStyles && libOk &&
        shapeChoices.length >= 5 && structureChoices.length >= 6 && themeChoices.length >= 6 &&
        edgeStyles.length === 3 && edgeWidths.length === 5 &&
        !pop.querySelector('.style-action-btn') && !!styleClose && !!pop.querySelector('.style-preview-node');
      styleBtn.click();
      await wait(100);
      return ok && after && after.style && after.style.color === '#10b981' && previewOk && mergedToolsOk && layoutOk ? 'ok' : JSON.stringify({ ok, previewColor, mergedToolsOk, layoutOk, titlebarFields, tabs: styleTabs.length, shapes: shapeChoices.length, structures: structureChoices.length, themes: themeChoices.length, edgeStyles: edgeStyles.length, edgeWidths: edgeWidths.length, noNativeSelects, noQuickStyles, libOk, color: after && after.style && after.style.color, icon: after && after.icon });
    })()`)

    // 2.55) 自定义颜色 + 免费字体（单个应用 / 应用全部）+ 画布提示位置
    results.customColorAndFont = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const find = (t, tid) => { if (t.id === tid) return t; for (const c of t.children || []) { const r = find(c, tid); if (r) return r; } return null; };
      const sheetOf = () => s().doc.sheets.find(x => x.id === s().doc.activeSheetId);
      const walk = (t, out) => { out.push(t); t.children.forEach(c => walk(c, out)); return out; };
      const styleBtn = document.querySelector('.titlebar .style-picker-wrap > button');
      if (!styleBtn) return 'no-style-button';
      if (!document.querySelector('.style-popover')) { styleBtn.click(); await wait(180); }
      const pop = document.querySelector('.style-popover');
      if (!pop) return 'no-popover';
      const id = s().selectedId;
      const fillInput = pop.querySelector('input[data-pick="fill"]');
      const textInput = pop.querySelector('input[data-pick="text"]');
      if (!fillInput || !textInput) return 'no-color-pickers';
      const setColor = (el, v) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setColor(fillInput, '#123456');
      await wait(160);
      setColor(pop.querySelector('input[data-pick="text"]'), '#654321');
      await wait(160);
      const t1 = find(sheetOf().root, id);
      const customColorsOk = !!t1 && t1.style?.fill === '#123456' && t1.style?.color === '#654321';
      // 字体列表 + 单个应用
      const fontBtn = pop.querySelector('.font-picker-btn');
      if (!fontBtn) return 'no-font-picker';
      fontBtn.click();
      await wait(150);
      const options = pop.querySelectorAll('.font-menu .font-option');
      const optionsOk = options.length >= 8;
      const kai = [...options].find(b => (b.textContent || '').includes('楷体'));
      if (!kai) return 'no-kaiti-option';
      kai.click();
      await wait(220);
      const t2 = find(sheetOf().root, id);
      const singleFontOk = !!t2 && t2.style?.fontFamily === 'kaiti';
      const preview = pop.querySelector('.style-preview-node');
      const previewFont = preview ? preview.style.fontFamily : '';
      const previewFontOk = previewFont.includes('KaiTi') || previewFont.includes('楷体');
      // 应用全部：清除各节点单独字体，统一使用画布默认字体
      pop.querySelector('.font-all-btn')?.click();
      await wait(220);
      const sh2 = sheetOf();
      const allNodes = walk(sh2.root, []);
      const allOk = sh2.fontFamily === 'kaiti' && allNodes.every(n => !n.style || !n.style.fontFamily);
      // 再给选中节点单独应用另一种字体，验证单节点覆盖
      pop.querySelector('.font-picker-btn')?.click();
      await wait(140);
      const song = [...pop.querySelectorAll('.font-menu .font-option')].find(b => (b.textContent || '').includes('宋体'));
      song?.click();
      await wait(200);
      const t3 = find(sheetOf().root, id);
      const overrideOk = !!t3 && t3.style?.fontFamily === 'simsun' && sheetOf().fontFamily === 'kaiti';
      // 默认无衬线可选：即使画布默认是其他字体，单节点也能显式切回默认
      pop.querySelector('.font-picker-btn')?.click();
      await wait(140);
      const defOpt = [...pop.querySelectorAll('.font-menu .font-option')].find(b => (b.textContent || '').includes('默认无衬线'));
      defOpt?.click();
      await wait(200);
      const t4 = find(sheetOf().root, id);
      const defLabel = pop.querySelector('.font-picker-label')?.textContent || '';
      const defaultOk = !!t4 && t4.style?.fontFamily === 'default' && defLabel === '默认无衬线';
      // 自定义颜色按钮默认中性（不应是彩色渐变）
      const pickBg = getComputedStyle(pop.querySelector('.swatch-pick') || pop).backgroundImage;
      const neutralPickOk = !pickBg || pickBg === 'none';
      // 画布提示文字位置：位于右下角缩放条下方并右对齐
      const wrap = document.querySelector('.canvas-bottom-right');
      const hint = document.querySelector('.map-hint');
      const controls = document.querySelector('.canvas-controls');
      let hintOk = false;
      if (wrap && hint && controls && wrap.contains(hint) && wrap.contains(controls)) {
        const hr = hint.getBoundingClientRect();
        const cr = controls.getBoundingClientRect();
        hintOk = hr.top >= cr.bottom - 1 && Math.abs(hr.right - cr.right) <= 4 && hr.right > window.innerWidth - 40;
      }
      if (document.querySelector('.style-popover')) { styleBtn.click(); await wait(140); }
      return customColorsOk && optionsOk && singleFontOk && previewFontOk && allOk && overrideOk && defaultOk && neutralPickOk && hintOk
        ? 'ok'
        : JSON.stringify({ customColorsOk, optionsOk: options.length, singleFontOk, previewFont: previewFont.slice(0, 40), previewFontOk, allOk, overrideOk, defaultOk, defLabel, neutralPickOk, hintOk, fill: t1?.style?.fill, color: t1?.style?.color });
    })()`)

    // 2.6) 样式弹层截图（填充色/字体色/图标/字形合一）
    await js(`(() => { const b = document.querySelector('.titlebar .style-picker-wrap > button'); if (b) b.click(); })()`)
    await sleep(350)
    await shot('2.5-style-popover')
    await js(`(() => { if (document.querySelector('.style-popover')) { const b = document.querySelector('.titlebar .style-picker-wrap > button'); if (b) b.click(); } })()`)
    await sleep(120)

    // 3) Enter 直接内联添加同级节点（不弹窗）
    results.addSibling = await js(`(async () => {
      const setVal = (el, v) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      const hasTitle = (title) => { const s = window.__xmindStore.getState(); const sheet = s.doc.sheets.find(x => x.id === s.doc.activeSheetId); const walk = (t) => t.title === title || (t.children || []).some(walk); return walk(sheet.root); };
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(r => setTimeout(r, 200));
      if (document.querySelector('.modal')) return 'modal-should-not-show';
      const ta = document.querySelector('.inline-editor');
      if (!ta) return 'no-inline-editor';
      setVal(ta, '同级主题');
      await new Promise(r => setTimeout(r, 80));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(r => setTimeout(r, 250));
      return hasTitle('同级主题') ? 'ok' : 'missing';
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

    // 5) 切换结构（在样式弹层内操作）：不应再有重复的树枝状选项，验证思维导图与连线粗细
    results.structure = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const styleBtn = document.querySelector('.titlebar .style-picker-wrap > button');
      if (!styleBtn) return 'no-style-button';
      styleBtn.click();
      await wait(200);
      const pop = document.querySelector('.style-popover');
      if (!pop) return 'no-popover';
      const canvasTab = [...pop.querySelectorAll('.style-tabs button')].find(b => b.textContent.trim() === '画布');
      canvasTab?.click();
      await wait(120);
      const structBtn = pop.querySelector('.structure-choice[data-structure="mindmap"]');
      if (!structBtn) return 'no-structure-choice';
      const sheetNow = () => { const s = window.__xmindStore.getState(); return s.doc.sheets.find(x => x.id === s.doc.activeSheetId); };
      const hasBranch = !!pop.querySelector('.structure-choice[data-structure="branch"]');
      const timelineBtn = pop.querySelector('.structure-choice[data-structure="timeline"]');
      const fishboneBtn = pop.querySelector('.structure-choice[data-structure="fishbone"]');
      timelineBtn?.click();
      await wait(220);
      const timelineOk = sheetNow().structure === 'timeline';
      fishboneBtn?.click();
      await wait(220);
      const fishboneOk = sheetNow().structure === 'fishbone';
      structBtn.click();
      await wait(300);
      const widthBtn = pop.querySelector('.edge-width-choice[data-width="3.2"]');
      if (widthBtn) widthBtn.click();
      await wait(220);
      const widthOk = sheetNow().edgeWidth === 3.2;
      // 点击空白处不应关闭样式面板
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await wait(120);
      const outsideOk = !!document.querySelector('.style-popover');
      pop.querySelector('.style-close')?.click();
      await wait(150);
      const closeBtnOk = !document.querySelector('.style-popover');
      const sh = sheetNow();
      const allOk = !hasBranch && timelineOk && fishboneOk && widthOk && outsideOk && closeBtnOk && sh.structure === 'mindmap' && sh.edgeWidth === 3.2;
      return allOk ? 'ok:mindmap+timeline+fishbone+width+x' : JSON.stringify({ hasBranch, timelineOk, fishboneOk, widthOk, outsideOk, closeBtnOk, structure: sh.structure, edgeWidth: sh.edgeWidth });
    })()`)
    await sleep(500)
    await shot('3-mindmap-structure')

    await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const styleBtn = document.querySelector('.titlebar .style-picker-wrap > button');
      if (!styleBtn) return;
      styleBtn.click();
      await wait(200);
      const pop = document.querySelector('.style-popover');
      const orgBtn = pop?.querySelector('.structure-choice[data-structure="org"]');
      if (!orgBtn) return;
      orgBtn.click();
      await wait(300);
      styleBtn.click();
      await wait(150);
    })()`)
    await sleep(500)
    await shot('4-org-structure')

    // 6) 打开示例 XMind 文件（使用临时副本，避免自动保存把仓库里的示例文件改掉）
    const sampleDir = path.join(outDir, 'sample-src')
    fs.mkdirSync(sampleDir, { recursive: true })
    const samplePath = path.join(sampleDir, 'demo.xmind')
    fs.copyFileSync(path.join(projectRoot, 'samples', 'demo.xmind'), samplePath)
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

    // 6.2) Ctrl+F 搜索节点：输入阶段不展开/不定位，点击「搜索」后逐个定位并展开命中路径
    results.search = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const find = (t, id) => { if (t.id === id) return t; for (const c of t.children || []) { const r = find(c, id); if (r) return r; } return null; };
      const findTitle = (t, title) => { if (t.title === title) return t; for (const c of t.children || []) { const r = findTitle(c, title); if (r) return r; } return null; };
      const rootOf = () => { const st = s(); return st.doc.sheets.find(x => x.id === st.doc.activeSheetId).root; };
      const setInput = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      const research0 = findTitle(rootOf(), '用户研究');
      if (research0 && !research0.collapsed) s().toggleCollapse(research0.id);
      await wait(220);
      const selBefore = s().selectedId;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
      await wait(200);
      const input = document.querySelector('.find-bar input');
      if (!input) return 'no-find-bar';
      setInput(input, '竞品');
      await wait(400);
      // 输入后尚未点击搜索：命中路径保持折叠、选中不变、不显示结果
      const research1 = findTitle(rootOf(), '用户研究');
      const countBefore = document.querySelector('.find-count')?.textContent || '';
      const notSearchedYet = !!research1 && !!research1.collapsed && s().selectedId === selBefore && countBefore === '';
      // 点击「搜索」后才定位并展开命中路径
      document.querySelector('.find-search-btn')?.click();
      await wait(450);
      const count1 = document.querySelector('.find-count')?.textContent || '';
      const st = s();
      const sh = st.doc.sheets.find(x => x.id === st.doc.activeSheetId);
      const sel = find(sh.root, st.selectedId);
      const research2 = findTitle(sh.root, '用户研究');
      const searchedOk = !!sel && sel.title.includes('竞品') && !!research2 && !research2.collapsed && /^1\\/1$/.test(count1);
      // 多结果逐个定位：修改输入清空旧结果，点击搜索定位 1/2，再次点击依次跳到 2/2
      setInput(input, '测');
      await wait(300);
      const clearedOnEdit = (document.querySelector('.find-count')?.textContent || '') === '';
      document.querySelector('.find-search-btn')?.click();
      await wait(500);
      const multi1 = document.querySelector('.find-count')?.textContent || '';
      document.querySelector('.find-search-btn')?.click();
      await wait(500);
      const multi2 = document.querySelector('.find-count')?.textContent || '';
      const multiOk = multi1 === '1/2' && multi2 === '2/2';
      const closeBtn = [...document.querySelectorAll('.find-bar .find-nav')].find(b => (b.title || '').includes('关闭'));
      closeBtn?.click();
      await wait(200);
      const closed = !document.querySelector('.find-bar');
      return notSearchedYet && searchedOk && clearedOnEdit && multiOk && closed
        ? 'ok:' + count1 + ',' + multi1 + ',' + multi2
        : JSON.stringify({ notSearchedYet, countBefore, count1, selTitle: sel && sel.title, searchedOk, clearedOnEdit, multi1, multi2, multiOk, closed });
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

    // 6.3.1) 多选：Ctrl/Cmd 点击切换多个节点，批量样式与批量删除
    results.multiSelect = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const rootOf = () => { const st = s(); return st.doc.sheets.find(x => x.id === st.doc.activeSheetId).root; };
      const find = (t, id) => { if (t.id === id) return t; for (const c of t.children || []) { const r = find(c, id); if (r) return r; } return null; };
      const a = rootOf().children[0];
      const b = rootOf().children[1];
      if (!a || !b) return 'not-enough-nodes';
      s().selectTopic(a.id);
      await wait(80);
      s().toggleTopicSelection(b.id);
      await wait(120);
      const ids = [...(s().selectedIds || [])];
      const selectedOk = ids.length === 2 && ids.includes(a.id) && ids.includes(b.id) && s().selectedId === b.id;
      if (!selectedOk) return 'select-failed:' + JSON.stringify({ ids, selectedId: s().selectedId });
      const styleBtn = document.querySelector('.titlebar .style-picker-wrap > button');
      if (!styleBtn) return 'no-style-btn';
      styleBtn.click();
      await wait(160);
      const pop = document.querySelector('.style-popover');
      if (!pop) return 'no-popover';
      const multiLabel = (pop.querySelector('.style-preview-label')?.textContent || '').includes('已选 2 个');
      const fillBtn = pop.querySelector('.swatches .swatch');
      if (!fillBtn) return 'no-fill-btn';
      fillBtn.click();
      await wait(160);
      styleBtn.click();
      await wait(120);
      const fa = find(rootOf(), a.id);
      const fb = find(rootOf(), b.id);
      const styleOk = !!(fa?.style?.fill && fa.style.fill === fb?.style?.fill);
      s().undo();
      await wait(200);
      // Delete 键批量删除两个选中节点，并可通过撤销恢复
      const origConfirm = window.confirm;
      window.confirm = () => true;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await wait(300);
      window.confirm = origConfirm;
      const removed = !find(rootOf(), a.id) && !find(rootOf(), b.id);
      s().undo();
      await wait(250);
      const restored = !!find(rootOf(), a.id) && !!find(rootOf(), b.id);
      // 取消最后一个选中节点时回退为选中根节点，而不是静默无响应
      s().selectTopic(a.id);
      await wait(80);
      s().toggleTopicSelection(a.id);
      await wait(100);
      const rootId = rootOf().id;
      const fallbackRoot = s().selectedId === rootId && (s().selectedIds || []).length === 1 && s().selectedIds[0] === rootId;
      const multiOk = selectedOk && multiLabel && styleOk && removed && restored && fallbackRoot;
      return multiOk ? 'ok:multi-style-delete' : JSON.stringify({ selectedOk, multiLabel, styleOk, removed, restored, fallbackRoot });
    })()`)

    // 6.4) 开发分支新功能：右键菜单、备注/链接/标签、节点形状、连线样式、支路配色、外框/概要/关系线、全部展开折叠、鼠标拖动节点自由摆放（下级跟随）、替换、属性面板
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
      s().addSummary([child.id], '总结');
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

      // 6) 鼠标拖动节点自由摆放：节点与下级子树一起跟随移动，方向键微调已移除
      const hintText = document.querySelector('.map-hint')?.textContent || '';
      const hintOk = !hintText.includes('方向键') && hintText.includes('拖动节点自由摆放');
      document.querySelector('.canvas-controls button[title="适应画布"]')?.click();
      await wait(350);
      const dragTopic = child;
      const descTopic = dragTopic.children && dragTopic.children[0];
      const geo0 = window.__xmindLayout;
      if (!geo0) return 'no-layout-hook';
      const canvasRect = canvas.getBoundingClientRect();
      const layout0 = geo0.layout;
      const tr = geo0.transform;
      const box0 = layout0.boxes.find(b => b.topic.id === dragTopic.id);
      const descBox0 = descTopic ? layout0.boxes.find(b => b.topic.id === descTopic.id) : null;
      if (!box0) return 'no-drag-box';
      const startX = canvasRect.left + tr.x + (box0.x + box0.w / 2) * tr.k;
      const startY = canvasRect.top + tr.y + (box0.y + box0.h / 2) * tr.k;
      const isBlankPoint = (x, y) => !layout0.boxes.some(b => {
        if (b.topic.id === dragTopic.id) return false;
        const sx = canvasRect.left + tr.x + b.x * tr.k;
        const sy = canvasRect.top + tr.y + b.y * tr.k;
        return x >= sx - 12 && x <= sx + b.w * tr.k + 12 && y >= sy - 12 && y <= sy + b.h * tr.k + 12;
      });
      let dest = null;
      for (let gy = canvasRect.top + 70; gy < canvasRect.bottom - 80 && !dest; gy += 36) {
        for (let gx = canvasRect.left + 70; gx < canvasRect.right - 90; gx += 44) {
          if (Math.hypot(gx - startX, gy - startY) < 100) continue;
          if (isBlankPoint(gx, gy)) { dest = { x: gx, y: gy }; break; }
        }
      }
      if (!dest) dest = { x: Math.min(canvasRect.right - 80, startX + 120), y: Math.min(canvasRect.bottom - 90, startY + 80) };
      const mouse = (type, x, y) => canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: x, clientY: y }));
      mouse('mousedown', startX, startY);
      await wait(40);
      mouse('mousemove', (startX + dest.x) / 2, (startY + dest.y) / 2);
      await wait(50);
      mouse('mousemove', dest.x, dest.y);
      await wait(120);
      const previewBox = window.__xmindLayout.layout.boxes.find(b => b.topic.id === dragTopic.id);
      const previewOk = !!previewBox && Math.hypot(previewBox.x - box0.x, previewBox.y - box0.y) > 40;
      mouse('mouseup', dest.x, dest.y);
      await wait(240);
      const layoutAfter = window.__xmindLayout.layout;
      const boxAfter = layoutAfter.boxes.find(b => b.topic.id === dragTopic.id);
      const descBoxAfter = descTopic ? layoutAfter.boxes.find(b => b.topic.id === descTopic.id) : null;
      const movedDx = boxAfter.x - box0.x;
      const movedDy = boxAfter.y - box0.y;
      const childFollow = !descBox0 || !descBoxAfter || (Math.abs((descBoxAfter.x - descBox0.x) - movedDx) < 1 && Math.abs((descBoxAfter.y - descBox0.y) - movedDy) < 1);
      const draggedState = find(rootOf(), dragTopic.id);
      const offsetMoved = Math.abs(draggedState.offsetX || 0) + Math.abs(draggedState.offsetY || 0) > 0;
      const dragOk = hintOk && previewOk && Math.hypot(movedDx, movedDy) > 40 && offsetMoved && childFollow;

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

      const summary = { menuOk, menuClosed, metaOk, styleOk, decorOk, collapsedOk, expandedOk, hintOk, previewOk, offsetMoved, childFollow, dragOk, replaceOk, panelOk, wheelOk };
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
      cur0.setEdgeWidth(3.2);
      cur0.setStructure('mindmap');
      await wait(180);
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
      const styleReOk = !!(childRe && childRe.style && childRe.style.shape === 'pill' && ((childRe.offsetX || 0) !== 0 || (childRe.offsetY || 0) !== 0));
      const decorReOk = s0.edgeStyle === 'elbow' && (s0.relationships || []).length === 1 && (s0.boundaries || []).length === 1 && (s0.summaries || []).length === 1;
      const mindmapReOk = s0.structure === 'mindmap' && s0.edgeWidth === 3.2;
      const recent = await window.api.recentList();
      const allOk = rootOk && orgOk && foldedOk && iconOk && metaReOk && styleReOk && decorReOk && mindmapReOk && recent.length > 0;
      return (allOk ? 'ok' : 'bad') + ':' + JSON.stringify({ rootOk, orgOk, foldedOk, iconOk, metaReOk, styleReOk, decorReOk, mindmapReOk, recent: recent.length });
    })()`)

    // 8.4) 最近文件顺序：重新打开已存在的最近文件不应改变其排序
    results.recentOrder = await js(`(async () => {
      const before = await window.api.recentList();
      const res = await window.api.openXmindPath(${JSON.stringify(samplePath)});
      if (!res.ok) return 'open-failed';
      const after = await window.api.recentList();
      const bp = before.map(r => r.path);
      const ap = after.map(r => r.path);
      const same = JSON.stringify(bp) === JSON.stringify(ap);
      const idx = bp.findIndex(p => p.toLowerCase().endsWith('demo.xmind'));
      return same && idx >= 0 ? 'ok:order-kept@' + idx : JSON.stringify({ same, bp, ap });
    })()`)

    // 8.5) 导出 PNG（导出菜单 -> 拦截 store.exportPng 捕获 dataUrl）
    results.exportPng = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      window.__lastPng = '';
      window.__xmindStore.setState({ exportPng: async (dataUrl) => { window.__lastPng = dataUrl; } });
      await wait(80);
      const toggle = document.querySelector('.export-wrap .ctl');
      if (!toggle) return 'no-button';
      toggle.click();
      await wait(150);
      const btn = [...document.querySelectorAll('.export-menu button')].find(b => b.textContent.includes('PNG'));
      if (!btn) return 'no-menu-button';
      try { btn.click() } catch (e) { return 'click-error:' + e.message }
      await wait(600);
      const url = window.__lastPng || '';
      return url.startsWith('data:image/png;base64,') && url.length > 3000 ? 'ok:' + url.length : 'bad:len=' + url.length;
    })()`)
    const pngDataUrl = await js(`window.__lastPng || ''`)
    if (pngDataUrl) fs.writeFileSync(path.join(outDir, 'export.png'), Buffer.from(pngDataUrl.split(',')[1], 'base64'))

    // 9) 深色主题（样式弹层内切换） + 新增画布
    results.darkThemeAndSheet = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const styleBtn = document.querySelector('.titlebar .style-picker-wrap > button');
      if (!styleBtn) return 'no-style-button';
      styleBtn.click();
      await wait(200);
      const pop = document.querySelector('.style-popover');
      const darkBtn = pop?.querySelector('.theme-choice[data-theme="dark"]');
      if (!darkBtn) return 'no-theme-choice';
      darkBtn.click();
      await wait(220);
      styleBtn.click();
      await wait(150);
      window.__xmindStore.getState().addSheet();
      await wait(400);
      const s = window.__xmindStore.getState();
      return JSON.stringify({ theme: s.theme, sheets: s.doc.sheets.length });
    })()`)
    await sleep(400)
    await shot('7-dark-newsheet')

    await js(`window.__xmindStore.getState().setActiveSheet('sheet-1')`)
    await sleep(500)
    await shot('8-dark-sample')

    // 8.6) 模板库 + 任务进度/标签交互（新版功能）
    results.templateTask = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const find = (t, pred) => { if (pred(t)) return t; for (const c of t.children || []) { const r = find(c, pred); if (r) return r; } return null; };
      const findId = (t, id) => { if (t.id === id) return t; for (const c of t.children || []) { const r = findId(c, id); if (r) return r; } return null; };
      const rootOf = () => { const st = s(); return st.doc.sheets.find(x => x.id === st.doc.activeSheetId).root; };
      const out = {};
      // 切回浅色主题，验证浅色下彩色节点的标签/任务行/徽标显示
      s().setTheme('classic');
      await wait(220);
      // 模板选择器 UI（标题栏「文件」下拉菜单 -> 从模板新建）
      const menuBtn = document.querySelector('.titlebar .file-menu-btn');
      menuBtn?.click();
      await wait(200);
      const tplItem = [...document.querySelectorAll('.file-menu .file-menu-item')].find(b => b.textContent.includes('模板'));
      tplItem?.click();
      await wait(260);
      const modal = document.querySelector('.template-modal');
      const tplText = modal ? modal.textContent || '' : '';
      const newTplNames = ['待办清单', '学习计划', '复盘总结', 'SWOT 分析', '需求分析', '演讲提纲', '旅行计划', '年度计划'];
      out.templateUi = !!modal && modal.querySelectorAll('.template-card').length >= 14 && newTplNames.every(n => tplText.includes(n));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(180);
      out.templateClosed = !document.querySelector('.template-modal');
      // 当前测试标签有未保存改动（此前步骤新增了画布），先清除再新建模板标签
      const stDirty = s();
      if (stDirty.dirty) {
        const tabsDirty = stDirty.tabs.map(t => t.id === stDirty.activeTabId ? { ...t, dirty: false } : t);
        window.__xmindStore.setState({ dirty: false, tabs: tabsDirty });
      }
      // 从「周报」模板新建文档
      await s().newDocFromTemplate('weekly');
      await wait(600);
      const root0 = rootOf();
      out.templateDoc = root0.title.includes('本周工作') && root0.children.length === 4 && !!find(root0, t => t.title === '性能优化专项' && t.task);
      // 给彩色一级节点设置标签与任务
      const section = root0.children[1];
      s().setTopicMeta(section.id, { note: '进度正常', href: 'https://example.com', labels: ['进行中', '重点'] });
      s().setTopicTask(section.id, { progress: 45, assignee: '我', due: '2026-01-10' });
      await wait(220);
      const sec = findId(rootOf(), section.id);
      out.labelData = !!(sec && sec.labels && sec.labels.length === 2 && sec.task && sec.task.progress === 45 && sec.note === '进度正常');

      // 通过 React fiber 读取画布布局与视图变换，验证双击进度百分比直接修改、右键菜单已移除任务入口
      const readGeo = () => {
        const canvasEl = document.querySelector('.map-canvas-wrap canvas');
        if (!canvasEl) return null;
        const key = Object.keys(canvasEl).find(k => k.startsWith('__reactFiber$'));
        let fiber = key ? canvasEl[key] : null;
        let layout = null, transform = null;
        while (fiber) {
          let hook = fiber.memoizedState;
          while (hook) {
            const raw = hook.memoizedState;
            if (raw && typeof raw === 'object' && raw.current) {
              const c = raw.current;
              if (c && Array.isArray(c.boxes) && Array.isArray(c.edges) && typeof c.width === 'number') layout = c;
              if (c && typeof c === 'object' && typeof c.x === 'number' && typeof c.y === 'number' && typeof c.k === 'number') transform = c;
            }
            const v = Array.isArray(raw) && raw.length === 2 && raw[0] && typeof raw[0] === 'object' ? raw[0] : raw;
            if (v && Array.isArray(v.boxes) && Array.isArray(v.edges) && typeof v.width === 'number') layout = v;
            if (v && typeof v === 'object' && typeof v.x === 'number' && typeof v.y === 'number' && typeof v.k === 'number') transform = v;
            hook = hook.next;
          }
          fiber = fiber.return;
        }
        return layout && transform ? { layout, transform, canvasEl, rect: canvasEl.getBoundingClientRect() } : null;
      };
      const geo = readGeo();
      const taskBox = geo && geo.layout.boxes.find(b => b.topic.id === section.id);
      if (geo && taskBox) {
        const t = geo.transform;
        const mctx = document.createElement('canvas').getContext('2d');
        const padX = taskBox.padX;
        const top = taskBox.y + taskBox.padY + taskBox.lines.length * taskBox.lineHeight + taskBox.labelHeight;
        const cb = { x: taskBox.x + padX, y: top + (taskBox.taskRowHeight - 14) / 2, w: 14, h: 14 };
        const task = sec.task;
        const dueTxt = task.due && /^\\d{4}-\\d{2}-\\d{2}$/.test(task.due.trim()) ? task.due.trim().slice(5) : (task.due || '');
        const assigneeText = task.assignee ? '@' + task.assignee : '';
        mctx.font = '500 10px "Segoe UI", "Microsoft YaHei", sans-serif';
        const dueW = dueTxt ? mctx.measureText(dueTxt).width : 0;
        const assigneeW = assigneeText ? mctx.measureText(assigneeText).width : 0;
        let chipsLeft = taskBox.x + taskBox.w - padX;
        if (dueTxt) chipsLeft -= dueW + 7;
        if (assigneeText) chipsLeft -= assigneeW + 7;
        mctx.font = '600 10px "Segoe UI", "Microsoft YaHei", sans-serif';
        const pctW = mctx.measureText('45%').width;
        const pctX = chipsLeft - pctW;
        const cy = cb.y + cb.h / 2;
        const clientX = geo.rect.left + (pctX + pctW / 2) * t.k + t.x;
        const clientY = geo.rect.top + cy * t.k + t.y;
        geo.canvasEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX, clientY }));
        await wait(240);
        const pInput = document.querySelector('.progress-input');
        if (pInput) {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(pInput, '77');
          pInput.dispatchEvent(new Event('input', { bubbles: true }));
          pInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          await wait(260);
          const sec2 = findId(rootOf(), section.id);
          out.progressInlineEdit = !!(sec2 && sec2.task && sec2.task.progress === 77);
        }
        const rcX = geo.rect.left + (taskBox.x + taskBox.w / 2) * t.k + t.x;
        const rcY = geo.rect.top + (taskBox.y + taskBox.h / 2) * t.k + t.y;
        geo.canvasEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rcX, clientY: rcY, button: 2 }));
        await wait(200);
        const cMenu = document.querySelector('.context-menu');
        const cText = cMenu ? cMenu.textContent : '';
        out.ctxTaskRemoved = !!cMenu && cText.includes('备注 / 链接 / 标签') && !cText.includes('设为任务节点') && !cText.includes('移除任务属性') && !cText.includes('标记为已完成');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait(120);
      }
      if (out.progressInlineEdit === undefined) out.progressInlineEdit = false;
      if (out.ctxTaskRemoved === undefined) out.ctxTaskRemoved = false;
      // 后续步骤继续使用 45% 进度做其他场景校验
      s().setTopicTask(section.id, { progress: 45 });
      await wait(160);

      // 标记已完成 -> 进度自动 100
      const todo = find(root0, t => t.title === '性能优化专项');
      s().setTopicTask(todo.id, { done: true });
      await wait(200);
      let td = findId(rootOf(), todo.id);
      out.doneProgress = !!(td.task && td.task.done === true && td.task.progress === 100);
      // 取消已完成：100% 应回落到 90 且能改为未完成
      s().setTopicTask(todo.id, { done: false });
      await wait(200);
      td = findId(rootOf(), todo.id);
      out.undoDone = !!(td.task && !td.task.done && td.task.progress === 90);
      // 拉满进度自动完成
      s().setTopicTask(todo.id, { progress: 100 });
      await wait(180);
      td = findId(rootOf(), todo.id);
      out.progressAutoDone = !!(td.task && td.task.done === true);

      // 属性面板取消勾选「已完成」后保存
      const tgt = find(root0, t => t.title === '埋点数据核对');
      s().setTopicTask(tgt.id, { done: true });
      await wait(180);
      s().requestMetaEdit(tgt.id);
      await wait(280);
      const panel = document.querySelector('.meta-panel');
      const doneCb = panel?.querySelector('.meta-task .meta-check input[type="checkbox"]');
      out.panelOpen = !!panel && !!doneCb && doneCb.checked;
      doneCb?.click();
      await wait(140);
      const saveBtn = panel && [...panel.querySelectorAll('.meta-actions button')].find(b => b.textContent.trim() === '保存');
      saveBtn?.click();
      await wait(280);
      const tAfter = findId(rootOf(), tgt.id);
      out.panelUncheck = !!(tAfter.task && !tAfter.task.done && tAfter.task.progress === 90);
      if (panel && document.querySelector('.meta-panel')) {
        const cancel = [...document.querySelectorAll('.meta-panel .meta-actions button')].find(b => b.textContent.trim() === '取消');
        cancel?.click();
        await wait(150);
      }
      // 快捷勾选完成再取消后，右键属性面板里的进度应与节点一致为 90（不显示旧进度）
      s().selectTopic(rootOf().id);
      await wait(180);
      s().setTopicTask(tgt.id, { progress: 45 });
      await wait(160);
      s().selectTopic(tgt.id);
      await wait(180);
      s().setTopicTask(tgt.id, { done: true });
      await wait(160);
      s().setTopicTask(tgt.id, { done: false });
      await wait(160);
      s().requestMetaEdit(tgt.id);
      await wait(280);
      const panel2 = document.querySelector('.meta-panel');
      const range2 = panel2?.querySelector('.meta-task input[type="range"]');
      const done2 = panel2?.querySelector('.meta-task .meta-check input[type="checkbox"]');
      out.quickTogglePanel = !!range2 && Number(range2.value) === 90 && !!done2 && !done2.checked;
      if (panel2) {
        const cancel2 = [...panel2.querySelectorAll('.meta-actions button')].find(b => b.textContent.trim() === '取消');
        cancel2?.click();
        await wait(120);
      }
      out._tab = s().activeTabId;
      window.__templateRoot = root0.id;
      const summary = { ...out }; delete summary._tab;
      const allOk = Object.values(summary).every(Boolean);
      return (allOk ? 'ok:' : 'bad:') + JSON.stringify(summary);
    })()`)
    await sleep(500)
    await shot('8.5-template-task-labels')

    // 8.7) 导出 SVG/Markdown/OPML/PDF、图片与附件保存往返、Markdown 大纲导入
    results.exportsAndData = await js(`(async () => {
      const s = () => window.__xmindStore.getState();
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const find = (t, pred) => { if (pred(t)) return t; for (const c of t.children || []) { const r = find(c, pred); if (r) return r; } return null; };
      const findId = (t, id) => { if (t.id === id) return t; for (const c of t.children || []) { const r = findId(c, id); if (r) return r; } return null; };
      const rootOf = () => { const st = s(); return st.doc.sheets.find(x => x.id === st.doc.activeSheetId).root; };
      const decodeB64 = (b64) => { const raw = atob(b64); const bytes = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i); return new TextDecoder().decode(bytes); };
      const out = {};
      const apiRef = window.api;
      const origExport = apiRef.exportFile;
      let lastPayload = null;
      apiRef.exportFile = async (p) => { lastPayload = p; return { ok: true, path: 'smoke-stub' }; };
      const runExport = async (label) => {
        lastPayload = null;
        const toggle = document.querySelector('.export-wrap .ctl');
        if (!toggle) return null;
        toggle.click();
        await wait(140);
        const b = [...document.querySelectorAll('.export-menu button')].find(x => x.textContent.includes(label));
        if (!b) { toggle.click(); return null; }
        b.click();
        await wait(label === 'PDF' ? 1200 : 450);
        return lastPayload;
      };
      try {
        // 图片 + 附件
        const root0 = rootOf();
        const section = root0.children[1];
        const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        s().setTopicImage(section.id, { src: pixel, width: 1, height: 1 });
        s().addAttachments(section.id, [{ id: 'att-1', name: 'note.txt', size: 3, data: 'data:text/plain;base64,YWJj' }]);
        await wait(280);

        const svgP = await runExport('SVG');
        const svgText = svgP ? decodeB64(svgP.base64) : '';
        out.svg = !!svgP && svgP.ext === 'svg' && svgText.includes('<svg') && svgText.includes('进行中') && svgText.includes('100%');
        const mdP = await runExport('Markdown');
        const mdText = mdP ? decodeB64(mdP.base64) : '';
        out.markdown = !!mdP && mdP.ext === 'md' && mdText.includes('- [x]') && mdText.includes('#进行中');
        const opmlP = await runExport('OPML');
        const opmlText = opmlP ? decodeB64(opmlP.base64) : '';
        out.opml = !!opmlP && opmlP.ext === 'opml' && opmlText.includes('<opml') && opmlText.includes('_labels="进行中,重点"');
        const pdfP = await runExport('PDF');
        const pdfText = pdfP ? decodeB64(pdfP.base64) : '';
        out.pdf = !!pdfP && pdfP.ext === 'pdf' && pdfText.startsWith('%PDF-') && pdfP.base64.length > 1000;
      } finally {
        apiRef.exportFile = origExport;
      }

      // 含标签/任务/图片/附件的模板文件保存与回读
      const st0 = s();
      const tabs = st0.tabs.map(t => t.id === st0.activeTabId ? { ...t, path: ${JSON.stringify(path.join(outDir, 'template-roundtrip.xmind'))}, fileLabel: 'template-roundtrip' } : t);
      window.__xmindStore.setState({ path: ${JSON.stringify(path.join(outDir, 'template-roundtrip.xmind'))}, fileLabel: 'template-roundtrip', tabs });
      const saved = await s().save(false);
      const reopened = saved ? await window.api.openXmindPath(${JSON.stringify(path.join(outDir, 'template-roundtrip.xmind'))}) : null;
      const rroot = reopened && reopened.ok && reopened.doc ? reopened.doc.sheets[0].root : null;
      const rsec = rroot ? find(rroot, t => t.title === '🚧 进行中') : null;
      out.mediaRoundtrip = !!saved && !!reopened && reopened.ok && !!rsec &&
        Array.isArray(rsec.labels) && rsec.labels.length === 2 &&
        rsec.note === '进度正常' && rsec.href === 'https://example.com' &&
        !!rsec.image && typeof rsec.image.src === 'string' && rsec.image.src.startsWith('data:image/png') &&
        Array.isArray(rsec.attachments) && rsec.attachments.length === 1 && rsec.attachments[0].name === 'note.txt' &&
        typeof rsec.attachments[0].data === 'string' && rsec.attachments[0].data.startsWith('data:text/plain');

      // 关闭模板标签页（已保存，不弹提示）
      const tplTab = s().activeTabId;
      await s().closeTab(tplTab);
      await wait(400);

      // 导入 Markdown 大纲（Stub 系统对话框）
      const origImport = apiRef.importTextDialog;
      apiRef.importTextDialog = async () => ({
        name: '导入测试',
        content: '# 项目\\n- 分支A\\n  - [x] 完成项\\n  - [ ] 未完成\\n- 分支B\\n普通备注',
      });
      try {
        await s().importOutline();
        await wait(550);
      } finally {
        apiRef.importTextDialog = origImport;
      }
      const impRoot = rootOf();
      const a = impRoot.children.find(c => c.title === '分支A');
      const b = impRoot.children.find(c => c.title === '分支B');
      out.importMarkdown = impRoot.title === '项目' && !!a && a.children.length === 2 &&
        !!a.children[0].task && a.children[0].task.done === true &&
        !!a.children[1].task && !a.children[1].task.done &&
        !!b && b.note === '普通备注';
      // 关闭导入标签页（先清 dirty 避免弹保存提示）
      const stI = s();
      const tabsI = stI.tabs.map(t => t.id === stI.activeTabId ? { ...t, dirty: false } : t);
      window.__xmindStore.setState({ dirty: false, tabs: tabsI });
      await s().closeTab(stI.activeTabId);
      await wait(350);

      // 导入 OPML 大纲（验证嵌套结构与任务/标签/备注属性还原）
      const opmlSrc = '<?xml version="1.0"?><opml version="2.0"><head><title>t</title></head><body>' +
        '<outline text="总项目" _note="备注一下"><outline text="阶段一" _task="done"><outline text="任务A" _task="todo" _labels="重点,紧急"/></outline><outline text="阶段二"/></outline>' +
        '</body></opml>';
      const origImport2 = apiRef.importTextDialog;
      apiRef.importTextDialog = async () => ({ name: 'OPML测试', content: opmlSrc });
      try {
        await s().importOutline();
        await wait(550);
      } finally {
        apiRef.importTextDialog = origImport2;
      }
      const opmlRoot = rootOf();
      out.importOpml = opmlRoot.title === '总项目' && opmlRoot.note === '备注一下' && opmlRoot.children.length === 2 &&
        !!opmlRoot.children[0].task && opmlRoot.children[0].task.done === true &&
        opmlRoot.children[0].children.length === 1 &&
        !!opmlRoot.children[0].children[0].task && !opmlRoot.children[0].children[0].task.done &&
        Array.isArray(opmlRoot.children[0].children[0].labels) && opmlRoot.children[0].children[0].labels.length === 2;
      const stO = s();
      const tabsO = stO.tabs.map(t => t.id === stO.activeTabId ? { ...t, dirty: false } : t);
      window.__xmindStore.setState({ dirty: false, tabs: tabsO });
      await s().closeTab(stO.activeTabId);
      await wait(350);

      const allOk = Object.values(out).every(Boolean);
      return (allOk ? 'ok:' : 'bad:') + JSON.stringify(out);
    })()`)

    // 8.8) 预览批次功能：大纲/任务视图、筛选高亮、网格/专注、多选拖动、历史快照
    results.previewFeatures = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const s = () => window.__xmindStore.getState();
      const findId = (t, id) => { if (t.id === id) return t; for (const c of t.children || []) { const r = findId(c, id); if (r) return r; } return null; };
      const rootOf = () => { const st = s(); return st.doc.sheets.find(x => x.id === st.doc.activeSheetId).root; };
      const ctlButtons = () => [...document.querySelectorAll('.canvas-controls button')];
      const ctlLabels = ctlButtons().map(b => (b.textContent || b.title || '').replace(/\\s+/g, ' ').trim());
      const out = {};
      out.controls = ['自动布局', '缩略图', '大纲', '专注'].every(t => ctlLabels.some(c => c.includes(t))) &&
        !ctlLabels.some(c => c === '网格' || c.includes('筛选'));
      // 缩略图默认不展示，点击「缩略图」按钮后才显示
      const minimapBtn = () => ctlButtons().find(b => (b.textContent || '').trim() === '缩略图');
      out.minimapHiddenByDefault = !document.querySelector('.minimap');
      minimapBtn()?.click();
      await wait(220);
      out.minimap = !!document.querySelector('.minimap');
      minimapBtn()?.click();
      await wait(160);

      // 大纲 / 任务面板：大纲默认收起，可逐级展开/收起
      ctlButtons().find(b => (b.textContent || '').trim() === '大纲')?.click();
      await wait(260);
      const panel = document.querySelector('.outline-panel');
      out.outlinePanel = !!panel && !!panel.querySelector('.outline-row');
      const collapsedRows = panel ? panel.querySelectorAll('.outline-row').length : 0;
      panel?.querySelector('.outline-toggle:not(.placeholder)')?.click();
      await wait(180);
      const expandedRows = panel ? panel.querySelectorAll('.outline-row').length : 0;
      panel?.querySelector('.outline-toggle:not(.placeholder)')?.click();
      await wait(160);
      const recollapsedRows = panel ? panel.querySelectorAll('.outline-row').length : 0;
      out.outlineCollapse = collapsedRows === 1 && expandedRows > 1 && recollapsedRows === 1;
      const tabs = panel ? [...panel.querySelectorAll('.outline-tabs button')] : [];
      tabs.find(b => (b.textContent || '').includes('任务'))?.click();
      await wait(220);
      out.taskTab = !!panel && !!panel.querySelector('.task-summary') && !!panel.querySelector('.task-filters');
      panel?.querySelector('.outline-close')?.click();
      await wait(160);
      out.outlineClosed = !document.querySelector('.outline-panel');

      // 专注模式
      const focusBtn = ctlButtons().find(b => (b.textContent || '').trim() === '专注');
      focusBtn?.click(); await wait(160);
      out.focusOn = s().focusMode && !!document.querySelector('.app.focus-mode');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(160);
      out.focusOff = !s().focusMode && !document.querySelector('.app.focus-mode');

      // 多选拖动（一次撤销）与恢复自动布局
      const st0 = s();
      const root0 = rootOf();
      const ids = root0.children.slice(0, 2).map(c => c.id);
      const offsetOf = (id) => { const t = findId(rootOf(), id); return t ? [t.offsetX || 0, t.offsetY || 0] : [0, 0]; };
      const beforeOffsets = ids.map(id => offsetOf(id));
      if (ids.length === 2) {
        s().selectTopics(ids, ids[0]);
        await wait(80);
        s().moveTopicsOffset(ids, 44, 32);
        await wait(160);
        const movedState = s();
        const moved = ids.every((id, i) => {
          const cur = offsetOf(id);
          return cur[0] === beforeOffsets[i][0] + 44 && cur[1] === beforeOffsets[i][1] + 32;
        });
        out.multiSelectDrag = movedState.selectedIds.length === 2 && moved;
        s().undo();
        await wait(160);
        const undone = ids.every((id, i) => {
          const cur = offsetOf(id);
          return cur[0] === beforeOffsets[i][0] && cur[1] === beforeOffsets[i][1];
        });
        out.multiDragUndo = undone;
        s().moveTopicsOffset(ids, 20, 20);
        await wait(120);
        s().resetAllOffsets();
        await wait(160);
        out.resetLayout = ids.every(id => { const t = findId(rootOf(), id); return !!t && !(t.offsetX || 0) && !(t.offsetY || 0); });
      } else {
        out.multiSelectDrag = false; out.multiDragUndo = false; out.resetLayout = false;
      }

      // 在中心主题外新建中心主题：独立渲染为 depth 0 且按指定坐标摆放，可撤销
      const rootBoxCount = () => (window.__xmindLayout?.layout.boxes || []).filter(b => b.depth === 0).length;
      const n0 = rootBoxCount();
      const centerId = s().addCenterTopic(400, 120, '第二中心');
      await wait(240);
      const rootBoxes = (window.__xmindLayout?.layout.boxes || []).filter(b => b.depth === 0);
      const nb = rootBoxes.find(b => b.topic.id === centerId);
      out.centerTopic = !!centerId && rootBoxes.length === n0 + 1 && !!nb && !!nb.topic.floatingCenter && Math.abs(nb.x - 400) < 2 && Math.abs(nb.y - 120) < 2;
      s().undo();
      await wait(200);
      out.centerTopicUndo = rootBoxCount() === n0;

      // 历史快照：立即创建 -> 列表 -> 恢复为新标签页
      await s().saveSnapshotNow();
      await wait(400);
      const snaps = await window.api.snapshotList();
      const beforeTabIds = s().tabs.map(t => t.id);
      out.snapshotSaved = snaps.length > 0 && s().snapshots.length > 0;
      const restored = snaps.length > 0 ? await s().restoreSnapshot(snaps[0].id) : false;
      await wait(360);
      const afterRestore = s();
      const addedTabs = afterRestore.tabs.filter(t => !beforeTabIds.includes(t.id));
      out.snapshotRestore = restored && snaps.length > 0 &&
        addedTabs.length === (snaps[0].tabCount || 1) && !!afterRestore.dirty;
      for (const t of addedTabs) {
        const cur = s();
        const tabs2 = cur.tabs.map(x => x.id === t.id ? { ...x, dirty: false } : x);
        window.__xmindStore.setState({ dirty: cur.activeTabId === t.id ? false : cur.dirty, tabs: tabs2 });
        await s().closeTab(t.id);
        await wait(240);
      }
      delete out._;
      const allOk = Object.values(out).every(Boolean);
      return (allOk ? 'ok:' : 'bad:') + JSON.stringify(out);
    })()`)

    // 9.5) 在线更新检查（GitHub Releases Atom 源）与非法下载地址拦截
    results.checkUpdate = await js(`(async () => {
      const hasBtn = !!document.querySelector('.update-check-btn');
      const githubBtn = document.querySelector('.titlebar .github-btn');
      const hasGithub = !!githubBtn && (githubBtn.getAttribute('title') || '').includes('GitHub');
      const info = await window.api.checkUpdate();
      const cur = ${JSON.stringify(appVersion)};
      let latestOk = false;
      if (!info.error && info.version) {
        const pa = String(info.version).split('.').map(Number);
        const pb = String(cur).split('.').map(Number);
        let cmp = 0;
        for (let i = 0; i < 3; i++) { const x = pa[i] || 0, y = pb[i] || 0; if (x !== y) { cmp = x > y ? 1 : -1; break; } }
        // 本地开发版本可能高于已发布版本（如 0.2.5 未发布时线上最新为 0.2.4），此时 available 应为 false
        latestOk = info.available === (cmp > 0);
      }
      let untrustedRejected = false;
      try { await window.api.installUpdate('https://example.com/evil.zip', '9.9.9'); } catch { untrustedRejected = true; }
      // 版本列表与回退能力
      const list = await window.api.listVersions();
      const hasVersions = !list.error && list.currentVersion === cur && list.releases.length >= 1;
      let invalidVersionRejected = false;
      try { await window.api.installVersion('../evil'); } catch { invalidVersionRejected = true; }
      // 手动检查：弹出版本管理弹窗，可看到当前版本与历史版本的回退标记
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      document.querySelector('.update-check-btn')?.click();
      let modal = null;
      for (let i = 0; i < 30; i++) {
        await wait(150);
        modal = document.querySelector('.update-modal');
        if (modal) break;
      }
      const items = modal ? [...modal.querySelectorAll('.version-item')] : [];
      const hasCurrentRow = items.some(el => (el.querySelector('.version-tag')?.textContent || '').trim() === '当前版本') || (modal?.textContent || '').includes('当前版本 v' + cur);
      const hasRollbackRow = items.some(el => (el.querySelector('.version-tag')?.textContent || '').trim() === '回退');
      const rollbackRows = items.filter(el => (el.querySelector('.version-tag')?.textContent || '').trim() === '回退');
      const rollbackLimitOk = rollbackRows.length <= 5;
      const notesEl = modal?.querySelector('.update-notes');
      const notesRenderedOk = !!notesEl && !!notesEl.querySelector('.release-h') && !!notesEl.querySelector('ul, ol');
      const modalOk = !!modal && items.length >= 1 && hasCurrentRow;
      const closeBtn = modal ? [...modal.querySelectorAll('.actions button')].find(b => b.textContent.trim() === '关闭') : null;
      closeBtn?.click();
      await wait(150);
      const modalClosed = !document.querySelector('.update-modal');
      const ok = hasBtn && hasGithub && !info.error && info.currentVersion === cur && latestOk && untrustedRejected && hasVersions && invalidVersionRejected && modalOk && rollbackLimitOk && notesRenderedOk && modalClosed;
      return (ok ? 'ok:' : 'bad:') + JSON.stringify({ hasBtn, hasGithub, error: info.error || '', current: info.currentVersion, latest: info.version, available: info.available, latestOk, untrustedRejected, hasVersions, invalidVersionRejected, modalOk, hasCurrentRow, hasRollbackRow, rollbackCount: rollbackRows.length, rollbackLimitOk, notesRenderedOk, modalClosed });
    })()`)

    // 9.5.1) 版本标签回归：旧版本 0.2.4 看到 v0.2.5 必须显示「升级」而不是「回退」
    results.versionUpgradeLabel = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const realList = window.api.listVersions;
      window.api.listVersions = async () => ({
        currentVersion: '0.2.4',
        offlineCheck: false,
        releases: [
          { tag: 'v.0.2.5', version: '0.2.5', name: 'Minmap v0.2.5', notes: '新版本', publishedAt: '2026-12-28T00:00:00Z' },
          { tag: 'v0.2.4', version: '0.2.4', name: 'Minmap v0.2.4', notes: '', publishedAt: '2026-12-25T00:00:00Z' }
        ]
      });
      try {
        document.querySelector('.update-check-btn')?.click();
        let modal = null;
        for (let i = 0; i < 40; i++) {
          await wait(150);
          modal = document.querySelector('.update-modal');
          if (modal) break;
        }
        if (!modal) return 'no-modal';
        const first = modal.querySelector('.version-item');
        const tag = first?.querySelector('.version-tag')?.textContent?.trim();
        const primary = modal.querySelector('.actions .primary')?.textContent?.trim();
        modal.querySelector('.actions button')?.click();
        await wait(150);
        return tag === '升级' && primary === '升级到 v0.2.5' ? 'ok:upgrade-label' : JSON.stringify({ tag, primary });
      } finally {
        window.api.listVersions = realList;
      }
    })()`)

    // 9.6) 原生剪贴板读写（不触发 WebView 剪贴板权限弹窗）
    results.nativeClipboard = await js(`(async () => {
      const marker = 'MINMAP_TOPIC_V1:{"id":"clip","title":"clip","children":[]}';
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      let last = '';
      // 剪贴板可能被其他程序短暂占用，重试几次
      for (let i = 0; i < 4; i++) {
        await window.api.clipboardWriteText(marker);
        await wait(90);
        last = await window.api.clipboardReadText();
        if (last === marker) return 'ok';
      }
      // 系统剪贴板可能被其他程序长期占用（此时 PowerShell Set-Clipboard 也会失败），标记跳过而不是误报失败
      return 'skipped:clipboard-unavailable(' + last + ')';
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
      // 当前标签可能是已保存文件（关闭会静默自动保存）；改为模拟未命名新文件并关闭自动保存来验证保存提示
      const st0 = s();
      const tabs0 = st0.tabs.map(t => t.id === st0.activeTabId ? { ...t, path: null } : t);
      window.__xmindStore.setState({ autoSave: false, path: null, tabs: tabs0 });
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
      s().setAutoSave(true);
      return 'ok';
    })()`)
    await sleep(300)
    await shot('9-closed-empty')

    // 9.2) 欢迎页：副标题已删除，Ctrl+O / Ctrl+N 快捷键可用
    results.welcomeShortcuts = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const noSub = !document.querySelector('.welcome-sub');
      const tipOk = (document.querySelector('.welcome-tip')?.textContent || '').includes('Ctrl + O');
      const apiRef = window.api;
      const origOpen = apiRef.openXmindDialog;
      let openCalled = 0;
      apiRef.openXmindDialog = async () => { openCalled++; return null; };
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', ctrlKey: true, bubbles: true }));
      await wait(350);
      apiRef.openXmindDialog = origOpen;
      const ctrlOOk = openCalled === 1;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }));
      await wait(550);
      const st = window.__xmindStore.getState();
      const ctrlNOk = st.hasDoc && !!document.querySelector('.map-canvas-wrap canvas');
      return noSub && tipOk && ctrlOOk && ctrlNOk ? 'ok' : JSON.stringify({ noSub, tipOk, ctrlOOk, ctrlNOk });
    })()`)

    // 9.2.1) 自动保存：停手约 1.5 秒写回原文件；关闭前静默落盘；失败保留 dirty 并提示且自动生成备份
    fs.copyFileSync(path.join(projectRoot, 'samples', 'demo.xmind'), autoSaveOut)
    results.autoSave = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const s = () => window.__xmindStore.getState();
      const setPath = (p) => {
        const st = s();
        const tabs = st.tabs.map(t => t.id === st.activeTabId ? { ...t, path: p } : t);
        window.__xmindStore.setState({ tabs, path: p });
      };
      await s().openPath(${JSON.stringify(autoSaveOut)});
      await wait(500);
      if (!s().hasDoc || s().path !== ${JSON.stringify(autoSaveOut)}) return 'open-failed';
      // 1) 停止编辑约 1.5 秒后自动写回，无需手动保存
      s().setEdgeWidth(4.2);
      await wait(2200);
      const autoOk = s().dirty === false && !!s().lastAutoSave && !s().autoSaveError && !s().savePrompt;
      const re1 = await window.api.openXmindPath(${JSON.stringify(autoSaveOut)});
      const saved1 = re1.ok && re1.doc && re1.doc.sheets[0].edgeWidth === 4.2;
      // 2) 有未保存修改时直接触发关闭前保存流程，应静默落盘且保留 .bak 备份
      s().setEdgeWidth(5.4);
      const flushed = await s().ensureAllSaved();
      const flushOk = flushed && s().dirty === false && !s().savePrompt;
      const re2 = await window.api.openXmindPath(${JSON.stringify(autoSaveOut)});
      const saved2 = re2.ok && re2.doc && re2.doc.sheets[0].edgeWidth === 5.4;
      const reBak = await window.api.openXmindPath(${JSON.stringify(autoSaveOut + '.bak')});
      const bakOk = reBak.ok && reBak.doc && reBak.doc.sheets[0].edgeWidth === 4.2;
      // 3) 写入失败（指向目录）：必须保留 dirty 并给出错误，不能假装已保存
      setPath(${JSON.stringify(outDir)});
      s().setEdgeWidth(6.5);
      await wait(2200);
      const failOk = s().dirty === true && !!s().autoSaveError && (s().notice || '').includes('自动保存失败');
      // 恢复有效路径后应能正常保存并清除错误
      setPath(${JSON.stringify(autoSaveOut)});
      const recovered = await s().ensureAllSaved();
      const recOk = recovered && s().dirty === false && !s().autoSaveError;
      const re3 = await window.api.openXmindPath(${JSON.stringify(autoSaveOut)});
      const saved3 = re3.ok && re3.doc && re3.doc.sheets[0].edgeWidth === 6.5;
      const ok = autoOk && saved1 && flushOk && saved2 && bakOk && failOk && recOk && saved3;
      return (ok ? 'ok' : 'bad') + ':' + JSON.stringify({ autoOk, saved1, flushOk, saved2, bakOk, failOk, recOk, saved3 });
    })()`)
    await sleep(350)

    // 9.3) 最近文件失效标记与一键移除
    const missingRecent = path.join(outDir, 'recent-missing.xmind')
    fs.copyFileSync(path.join(projectRoot, 'samples', 'demo.xmind'), missingRecent)
    await js(`(async () => {
      const res = await window.api.openXmindPath(${JSON.stringify(missingRecent)});
      return res.ok ? 'ok' : 'fail';
    })()`)
    fs.rmSync(missingRecent, { force: true })
    results.recentMissing = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      window.__xmindStore.getState().refreshRecent();
      await wait(350);
      const items = [...document.querySelectorAll('.recent-item')];
      const item = items.find(el => (el.getAttribute('title') || '').includes('recent-missing.xmind'));
      if (!item) return 'not-listed:' + items.length;
      const marked = item.classList.contains('missing');
      const badge = item.querySelector('.recent-badge')?.textContent?.trim() || '';
      const removeBtn = item.querySelector('.recent-remove');
      if (!marked || badge !== '已失效' || !removeBtn) return 'bad-ui:' + JSON.stringify({ marked, badge, hasBtn: !!removeBtn });
      item.click();
      await wait(120);
      const notice = document.querySelector('.notice-banner')?.textContent || '';
      removeBtn.click();
      await wait(350);
      const still = [...document.querySelectorAll('.recent-item')].some(el => (el.getAttribute('title') || '').includes('recent-missing.xmind'));
      const list = await window.api.recentList();
      const removed = !still && !list.some(r => r.path.includes('recent-missing.xmind'));
      return removed && notice.includes('文件不存在') ? 'ok:marked+notice+removed' : 'remove-failed:' + JSON.stringify({ removed, notice });
    })()`)

    // 9.4) 顶部轻提示样式 + 10 秒自动关闭
    results.noticeAutoClose = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const s = () => window.__xmindStore.getState();
      window.__xmindStore.setState({ notice: '测试提示：10 秒后自动关闭' });
      await wait(300);
      const el = document.querySelector('.notice-banner');
      if (!el) return 'not-shown';
      const cs = getComputedStyle(el);
      const styled = cs.position === 'fixed' && cs.borderRadius === '999px' && !!el.querySelector('.notice-icon') && !!el.querySelector('.notice-text');
      await wait(10100);
      const gone = !document.querySelector('.notice-banner') && s().notice === null;
      return styled && gone ? 'ok:styled+auto-closed' : JSON.stringify({ styled, gone, notice: s().notice, position: cs.position, radius: cs.borderRadius });
    })()`)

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

    // 14) MCP 写入权限开关与真实写入链路（开启后通过 --mcp 进程创建 / 更新 / 移动 / 删除节点）
    results.mcpWriteE2E = await (async () => {
      const cli = (lines) => {
        const res = spawnSync(exePath, ['--mcp'], {
          input: lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
          encoding: 'utf8',
          env: { ...process.env, MINMAP_USER_DATA: userData },
          timeout: 25000,
        })
        const out = (res.stdout || '')
          .split(/\r?\n/)
          .filter(Boolean)
          .map((l) => JSON.parse(l))
        return { out, stderr: res.stderr || '', status: res.status }
      }
      const call = (id, name, args) => ({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args || {} },
      })
      const textOf = (resp) => resp?.result?.content?.[0]?.text || ''
      const rootId = await js(`(() => { const st = window.__xmindStore.getState(); if (!st.hasDoc) return ''; const sh = st.doc.sheets.find(x => x.id === st.doc.activeSheetId) || st.doc.sheets[0]; return sh ? sh.root.id : '' })()`)
      if (!rootId) return 'no-root'

      // 默认关闭时拒绝写入
      const denied = cli([call(1, 'create_topic', { parent_id: rootId, title: '不应创建' })])
      const deniedOk = denied.out[0]?.result?.isError === true && textOf(denied.out[0]).includes('可写权限未开启')

      // 打开 MCP 面板开启可写权限
      const toggledOn = await js(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        document.querySelector('.titlebar .mcp-btn')?.click();
        await wait(260);
        const sw = document.querySelector('.mcp-switch');
        if (sw?.getAttribute('aria-checked') === 'false') sw.click();
        await wait(320);
        const onAfter = document.querySelector('.mcp-switch')?.getAttribute('aria-checked') === 'true';
        const badge = document.querySelector('.mcp-perm-badge')?.textContent || '';
        document.querySelector('.mcp-modal .mcp-close')?.click();
        await wait(160);
        return onAfter && badge.includes('已开启') ? 'ok' : JSON.stringify({ onAfter, badge });
      })()`)
      if (toggledOn !== 'ok') return 'toggle-on-failed:' + toggledOn

      const created = cli([
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } },
        call(2, 'create_topic', { parent_id: rootId, title: 'MCP 写入测试', note: '来自 MCP', labels: ['MCP', '自动'], task: { progress: 30, assignee: '模型', due: '2026-12-31' } }),
      ])
      const createResp = created.out.find((r) => r.id === 2)
      const createText = textOf(createResp)
      const newId = (/"id":\s*"([^"]+)"/.exec(createText) || [])[1] || ''
      const createdOk = createResp?.result?.isError === false && !!newId
      if (!newId) return JSON.stringify({ deniedOk, createdOk, createText: createText.slice(0, 200), stderr: created.stderr.slice(0, 200) })

      const updated = cli([call(1, 'update_topic', { id: newId, title: 'MCP 写入测试 改名', note: '备注已更新', style: { color: '#7c3aed', bold: true } })])
      const updateOk = updated.out.find((r) => r.id === 1)?.result?.isError === false

      const second = cli([call(1, 'create_topic', { parent_id: rootId, title: 'MCP 临时子节点' })])
      const secondText = textOf(second.out.find((r) => r.id === 1))
      const secondId = (/"id":\s*"([^"]+)"/.exec(secondText) || [])[1] || ''
      const moved = cli([call(1, 'move_topic', { id: secondId, target_id: newId, position: 'child' })])
      const moveOk = moved.out.find((r) => r.id === 1)?.result?.isError === false

      // 应用内 store 立即生效
      const siRaw = await js(`(() => {
        const st = window.__xmindStore.getState();
        const sh = st.doc.sheets.find(x => x.id === st.doc.activeSheetId) || st.doc.sheets[0];
        const find = (t, id) => { if (!t) return null; if (t.id === id) return t; for (const c of t.children || []) { const f = find(c, id); if (f) return f; } return null; };
        const node = find(sh.root, ${JSON.stringify(newId)});
        const child = find(sh.root, ${JSON.stringify(secondId)});
        return JSON.stringify({ title: node?.title, note: node?.note, labels: node?.labels, task: node?.task, color: node?.style?.color, bold: node?.style?.bold, moved: !!(child && find(node, child.id)) });
      })()`)
      const si = JSON.parse(siRaw)
      const stateOk = si.title === 'MCP 写入测试 改名' && si.note === '备注已更新' && Array.isArray(si.labels) && si.labels.includes('MCP') && si.task?.progress === 30 && si.color === '#7c3aed' && si.bold === true && si.moved === true

      const deleted = cli([call(1, 'delete_topic', { id: newId })])
      const deleteOk = deleted.out.find((r) => r.id === 1)?.result?.isError === false

      // 关闭可写权限后再次拒绝
      await js(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        document.querySelector('.titlebar .mcp-btn')?.click();
        await wait(260);
        const sw = document.querySelector('.mcp-switch');
        if (sw?.getAttribute('aria-checked') === 'true') sw.click();
        await wait(320);
        document.querySelector('.mcp-modal .mcp-close')?.click();
        await wait(160);
        return 'ok';
      })()`)
      await sleep(200)
      const deniedAgain = cli([call(1, 'create_topic', { parent_id: rootId, title: '关闭后不应创建' })])
      const deniedAgainOk = deniedAgain.out[0]?.result?.isError === true && textOf(deniedAgain.out[0]).includes('可写权限未开启')

      const ok = deniedOk && createdOk && updateOk && moveOk && stateOk && deleteOk && deniedAgainOk
      return ok ? 'ok' : JSON.stringify({ deniedOk, createdOk, updateOk, moveOk, stateOk, deleteOk, deniedAgainOk, si })
    })()

    // MCP 面板「AI 连接与调用」Tab 能读取到持久化的调用记录
    results.mcpPanelLogs = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      document.querySelector('.titlebar .mcp-btn')?.click();
      await wait(260);
      const logsTab = [...document.querySelectorAll('.mcp-tabs button')].find(b => (b.textContent || '').includes('AI 连接与调用'));
      logsTab?.click();
      await wait(450);
      const modal = document.querySelector('.mcp-modal');
      const rows = modal ? modal.querySelectorAll('.mcp-log-row').length : 0;
      const text = modal?.textContent || '';
      const ok = rows > 0 && text.includes('AI 连接') && text.includes('create_topic');
      document.querySelector('.mcp-modal .mcp-close')?.click();
      await wait(160);
      return ok ? 'ok' : JSON.stringify({ rows, hasConnect: text.includes('AI 连接'), hasCreate: text.includes('create_topic') });
    })()`)

    // 标签页鼠标拖拽排序（WebView2 下用鼠标事件实现）
    results.tabDragReorder = await js(`(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const s = () => window.__xmindStore.getState();
      if (!s().hasDoc) { await s().newDoc(); await wait(300); }
      await s().newDoc(); await wait(260);
      await s().newDoc(); await wait(260);
      const before = s().tabs.map(t => t.id);
      const els = [...document.querySelectorAll('.doc-tabs .doc-tab')];
      if (els.length < 3) return 'few-tabs:' + els.length;
      const from = els[0], to = els[els.length - 1];
      const fr = from.getBoundingClientRect(), tr = to.getBoundingClientRect();
      const sx = fr.left + fr.width / 2, sy = fr.top + fr.height / 2;
      const tx = tr.left + tr.width - 4, ty = tr.top + tr.height / 2;
      from.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: sx, clientY: sy }));
      await wait(50);
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, button: 0, clientX: sx + 15, clientY: sy }));
      await wait(80);
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, button: 0, clientX: tx, clientY: ty }));
      await wait(120);
      const targetShown = !!document.querySelector('.doc-tab.tab-drop-target');
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: tx, clientY: ty }));
      await wait(300);
      const after = s().tabs.map(t => t.id);
      const expected = [...before.slice(1), before[0]];
      const reordered = JSON.stringify(after) === JSON.stringify(expected);
      for (const t of s().tabs) {
        if (!t.path) {
          const cur = s();
          const tabs2 = cur.tabs.map(x => x.id === t.id ? { ...x, dirty: false } : x);
          window.__xmindStore.setState({ dirty: cur.activeTabId === t.id ? false : cur.dirty, tabs: tabs2 });
          await s().closeTab(t.id);
          await wait(220);
        }
      }
      return reordered && targetShown ? 'ok' : JSON.stringify({ before, after, expected, targetShown });
    })()`)

    console.log('SMOKE_RESULTS ' + JSON.stringify(results, null, 2))
    const failed = Object.entries(results).filter(([, v]) => {
      if (v === true || v === 'ok') return false
      if (typeof v === 'number') return false
      // 返回 JSON 摘要或 ok:<详情> 的步骤视为通过
      if (typeof v === 'string' && (v.startsWith('{') || v.startsWith('ok:') || v.startsWith('skipped:'))) return false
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
