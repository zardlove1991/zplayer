// Windows 全旅程冒烟（真 Chrome for Testing + 真 dist + 真实 UI 点击，非 sendMessage 模拟）：
//   旅程一：options 页真点「⟳ 同步桌面源」→ 等 ✓ summary / 桌面层表格渲染（连窗口内任一活桥）
//   旅程二：清空扩展存储 → 种假 CMS t1 源（本进程内假服务）→ 开假剧集页 → 真点浮条「接管播放」
//           → 等覆盖层候选列表出条目（用户卡住的「没资源」环节，端到端）
// 断言只吃真实 UI 状态（computed DOM + storage），跑法：
//   npx tsx scripts/win-journey-smoke.mts [chromePath]
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DIST = path.resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), '../dist')
const CHROME = process.argv[2]
  || process.env.ZP_EXT_CHROME
  || 'D:/wlsk/.zp-ext-smoke/chrome/chrome/win64-156.0.8078.47/chrome-win64/chrome.exe'

const failures: string[] = []
function check(name: string, cond: boolean, detail?: unknown) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail !== undefined ? ` → ${String(detail).slice(0, 140)}` : ''}`)
  if (!cond) failures.push(name)
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

// ---------- 假服务：CMS（测试连续剧） + 假剧集页 + 假 m3u8/ts ----------
const streamFiles = new Map<string, string>([
  ['/ep1/index.m3u8', '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg0.ts\n#EXT-X-ENDLIST'],
  ['/ep2/index.m3u8', '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg0.ts\n#EXT-X-ENDLIST'],
  ['/ep1/seg0.ts', 'GTS-fake-payload'],
  ['/ep2/seg0.ts', 'GTS-fake-payload'],
])
const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const send = (code: number, type: string, body: string) => {
    res.statusCode = code
    res.setHeader('content-type', type)
    res.end(body)
  }
  if (streamFiles.has(url.pathname)) {
    send(200, url.pathname.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t', streamFiles.get(url.pathname)!)
    return
  }
  if (url.pathname === '/api.php') {
    const ac = url.searchParams.get('ac')
    const wd = url.searchParams.get('wd') || ''
    const ids = url.searchParams.get('ids') || ''
    if (ac === 'videolist' && wd) {
      send(200, 'application/json', JSON.stringify(wd.includes('测试')
        ? { code: 1, list: [{ vod_id: 101, vod_name: '测试连续剧', vod_pic: '', vod_remarks: '更新至10集' }] }
        : { code: 1, list: [] }))
      return
    }
    if (ac === 'detail' && ids === '101') {
      send(200, 'application/json', JSON.stringify({
        code: 1,
        list: [{
          vod_id: 101,
          vod_name: '测试连续剧',
          vod_play_from: 'ffzy',
          vod_play_url: `第1集$${base}/ep1/index.m3u8#第2集$${base}/ep2/index.m3u8`,
        }],
      }))
      return
    }
    send(200, 'application/json', JSON.stringify({ code: 1, list: [] }))
    return
  }
  if (url.pathname === '/episode.html') {
    send(200, 'text/html; charset=utf-8', `<!doctype html>
<html><head><meta charset="utf-8"><title>测试连续剧 第3集 - 在线观看</title></head>
<body style="margin:0">
  <div id="player" style="width:800px;height:450px;background:#000">
    <video style="width:100%;height:100%" src="" poster=""></video>
  </div>
  <p>页面正文</p>
</body></html>`)
    return
  }
  res.statusCode = 404
  res.end('not found')
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const { port: fakePort } = server.address() as { port: number }
const base = `http://127.0.0.1:${fakePort}`
console.log(`假服务: ${base}（CMS + 剧集页 + 流）`)

// ---------- 桥：窗口内没活桥才起自己的（fixture 1 源指向假 CMS） ----------
let ownBridge: { stop: () => void, url: string } | null = null
{
  const { probeDesktopBridge } = await import('../src/shared/desktop-sync')
  const found = await probeDesktopBridge()
  if (found) {
    console.log(`旅程一使用窗口内活桥: ${found}（用户桌面端在跑）`)
  }
  else {
    console.log('窗口内无活桥 → 起自己的 fixture 桥')
    // @ts-expect-error 桌面端纯 JS 服务无类型声明
    const { ensureExtBridgeService, setExtBridgeSites, stopExtBridgeService } = await import('../../desktop/electron/extension-bridge-service.js')
    setExtBridgeSites([{ id: 'fixture1', name: '假CMS源', url: `${base}/api.php`, type: 't1', enabled: true }])
    const r: any = await ensureExtBridgeService()
    ownBridge = { stop: stopExtBridgeService, url: r.url }
    console.log(`fixture 桥: ${r.url}`)
  }
}

// ---------- Chrome + CDP ----------
const userDir = mkdtempSync(path.join(os.tmpdir(), 'zp-journey-'))
const dbgPort = 9740 + Math.floor(Math.random() * 20)
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${userDir}`,
  `--load-extension=${DIST}`, '--disable-features=DisableLoadExtensionCommandLineSwitch',
  '--no-first-run', '--disable-gpu', 'about:blank',
], { stdio: 'ignore' })

interface Target { type: string, url: string, webSocketDebuggerUrl?: string, targetId?: string }

function connect(wsUrl: string) {
  const ws = new WebSocket(wsUrl)
  const pending = new Map<number, (v: any) => void>()
  let seq = 0
  ws.onmessage = (ev: MessageEvent) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg); pending.delete(msg.id) }
  }
  const opened = new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error('ws fail')) })
  const send = (method: string, params: any = {}) => new Promise<any>((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression: string, awaitPromise = false) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })
    if (r.result?.exceptionDetails) {
      return `THROW: ${(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).split('\n')[0]}`
    }
    return r.result?.result?.value
  }
  return { opened, send, evaluate, ws }
}

async function pollUntil(page: ReturnType<typeof connect>, expr: string, timeoutMs: number, interval = 500): Promise<any> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const v: any = await page.evaluate(expr)
    if (v && v !== 'false' && v !== '0') return v
    await sleep(interval)
  }
  return null
}

try {
  // 等 zplayer 的 SW（按脚本名认目标——profile 里有内置扩展 SW，v1-v3 假结论的根源）
  let targets: Target[] = []
  for (let i = 0; i < 40; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json()
      if (targets.some(t => t.type === 'service_worker' && /service-worker-loader\.js$/.test(t.url))) break
    }
    catch { /* retry */ }
    await sleep(250)
  }
  const sw = targets.find(t => t.type === 'service_worker' && /service-worker-loader\.js$/.test(t.url))
  if (!sw) throw new Error('zplayer SW 未加载')
  const extId = new URL(sw.url).host
  console.log(`扩展 id: ${extId}`)

  const version = await (await fetch(`http://127.0.0.1:${dbgPort}/json/version`)).json()
  const browser = connect(version.webSocketDebuggerUrl)
  await browser.opened
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
  await sleep(500)
  targets = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json()
  const pageT = targets.find(t => t.targetId === targetId)
  if (!pageT?.webSocketDebuggerUrl) throw new Error('tab 未创建')
  const page = connect(pageT.webSocketDebuggerUrl)
  await page.opened
  await page.send('Page.enable')

  // ================= 旅程一：options 页真点「同步桌面源」按钮 =================
  const nav1 = await page.send('Page.navigate', { url: `chrome-extension://${extId}/src/options/index.html` })
  await sleep(2000)
  const ctx1: any = await page.evaluate(`location.href`)
  check('旅程一：options 页打开', String(ctx1).includes('options/index.html'), `${ctx1} ${nav1?.result?.errorText ? `(nav: ${nav1.result.errorText})` : ''}`)

  // Naive 化后的选择器：主按钮 = 同步卡（首个 .mod）里的 primary 型 n-button；
  // 反馈 = n-alert；桌面层条目 = data-table 行
  const clickRet: any = await page.evaluate(`(() => { const b = document.querySelector('.mod .n-button--primary-type'); if (!b) return 'NO-BUTTON'; b.click(); return 'CLICKED:' + b.textContent })()`)
  console.log(`  同步按钮点击: ${clickRet}`)
  // 等 summary 落定（✓/✗ 开头），「探测中…」是进行态不算
  const summary: any = await pollUntil(page, `(() => { const t = document.querySelector('.mod .n-alert')?.textContent || ''; return /^[✓✗]/.test(t) ? t : '' })()`, 20000)
  check('旅程一：同步 summary 落定为 ✓（真实 UI 反馈）', typeof summary === 'string' && summary.includes('✓'), summary)
  const deskRows: any = await pollUntil(page, `document.querySelectorAll('.n-data-table .n-data-table-tr').length`, 5000)
  check('旅程一：桌面层表格渲染出条目', Number(deskRows) > 0, deskRows)

  // ================= 旅程二：假剧集页 → 真点浮条接管 → 候选出条目 =================
  // 清空存储只留 fixture 源（旅程一同步进来的桌面层也清掉——本旅程吃本地层 fixture）
  await page.evaluate(`chrome.storage.local.set({
    'zplayer:sites': [{ id: 'fixture1', name: '假CMS源', url: '${base}/api.php', type: 't1', enabled: true }],
    'zplayer:desktop-sites': [],
  }).then(() => 'seeded')`, true)

  const nav2 = await page.send('Page.navigate', { url: `${base}/episode.html` })
  await sleep(2000)
  check('旅程二：假剧集页打开', !nav2?.result?.errorText, nav2?.result?.errorText)

  const pill: any = await pollUntil(page, `!!document.getElementById('zplayer-ext-pill-host')`, 10000)
  check('旅程二：识别命中 → 浮条出现', pill === true)

  // 真点浮条「接管播放」（open shadow root 从页面主世界驱动）
  await page.evaluate(`document.getElementById('zplayer-ext-pill-host')?.shadowRoot?.querySelector('.take')?.click()`)
  const overlay: any = await pollUntil(page, `!!document.getElementById('zplayer-ext-overlay-host')`, 8000)
  check('旅程二：点击接管 → 覆盖层挂载', overlay === true)

  const hits: any = await pollUntil(page, `document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelectorAll('.zp-hit').length`, 25000)
  check('旅程二：换源候选列表出条目（用户卡住的环节）', Number(hits) > 0, hits)
  const status: any = await page.evaluate(`document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelector('.zp-status')?.textContent`)
  console.log(`  覆盖层状态行: ${status}`)
  const hitName: any = await page.evaluate(`document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelector('.zp-hit-name')?.textContent`)
  if (hits > 0) check('旅程二：候选名正确（测试连续剧）', hitName === '测试连续剧', hitName)

  // 覆盖层样式自审截图（浮条 + 覆盖层同帧）
  const { writeFileSync } = await import('node:fs')
  const shotPath = path.resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), '../.zp-overlay-shot.png')
  const shot: any = await page.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(shotPath, Buffer.from(shot.result.data, 'base64'))

  // ================= 旅程三：popup 搜索结果会话级持久化 =================
  // popup 每次打开都是新实例——搜索结果存 chrome.storage.session，关闭重开应原样恢复
  const openNewPage = async (url: string) => {
    const { targetId: tid } = await browser.send('Target.createTarget', { url })
    await sleep(600)
    const ts: Target[] = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json()
    const t = ts.find(x => x.targetId === tid)
    if (!t?.webSocketDebuggerUrl) throw new Error('popup tab 未创建')
    const c = connect(t.webSocketDebuggerUrl)
    await c.opened
    await c.send('Page.enable')
    return { conn: c, targetId: tid }
  }

  const popup1 = await openNewPage(`chrome-extension://${extId}/src/popup/index.html`)
  await sleep(1200)
  // Naive NInput 是事件驱动：DOM 设值 + 冒泡 input 事件 → v-model 更新
  await popup1.conn.evaluate(`(() => {
    const i = document.querySelector('.searchbar input')
    if (!i) return 'NO-INPUT'
    i.value = '测试连续剧'
    i.dispatchEvent(new Event('input', { bubbles: true }))
    return 'SET'
  })()`)
  await popup1.conn.evaluate(`document.querySelector('.searchbar .n-button--primary-type')?.click()`)
  const p1Hits: any = await pollUntil(popup1.conn, `document.querySelectorAll('.results li').length`, 15000)
  check('旅程三：popup 搜索出结果', Number(p1Hits) > 0, p1Hits)
  await browser.send('Target.closeTarget', { targetId: popup1.targetId })
  await sleep(600)

  const popup2 = await openNewPage(`chrome-extension://${extId}/src/popup/index.html`)
  await sleep(1200)
  const dump2: any = await popup2.conn.evaluate(`chrome.storage.session.get(null).then(v => JSON.stringify(v).slice(0, 200)).catch(e => 'ERR ' + e.message)`, true)
  console.log(`  popup2 session dump: ${dump2}`)
  const p2Hits: any = await popup2.conn.evaluate(`document.querySelectorAll('.results li').length`)
  const p2Kw: any = await popup2.conn.evaluate(`document.querySelector('.searchbar input')?.value`)
  check('旅程三：重开 popup 搜索结果恢复（会话持久化）', Number(p2Hits) > 0 && p2Kw === '测试连续剧', `${p2Hits} 行 / 关键词 "${p2Kw}"`)
  await browser.send('Target.closeTarget', { targetId: popup2.targetId }).catch(() => {})

  console.log(`  覆盖层截图: ${shotPath}`)

  await browser.send('Target.closeTarget', { targetId }).catch(() => {})
}
catch (err) {
  console.log(`✗ 冒烟异常: ${err instanceof Error ? err.message : String(err)}`)
  failures.push('exception')
}
finally {
  chrome.kill()
  await sleep(300)
  try { rmSync(userDir, { recursive: true, force: true }) } catch { /* 句柄延迟 */ }
  ownBridge?.stop()
  server.close()
}

console.log(failures.length ? `\n✗ 全旅程冒烟失败 ${failures.length} 项：${failures.join('、')}` : '\n✓ 全旅程冒烟通过（UI 点击 → 同步 → 接管 → 候选，端到端）')
process.exit(failures.length ? 1 : 0)
