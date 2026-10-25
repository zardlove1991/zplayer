// 真爱奇艺页全真冒烟（可见浏览器，非 headless——用户要亲眼看）：
// 真桌面桥（活着的 32 源）种入扩展存储 → 打开用户给的爱奇艺正片页 → 等识别浮条 →
// 真点「接管播放」→ 全程记录覆盖层状态时间线 → 候选列表/最终状态。
// 浏览器窗口结束时保持打开（用户可自行查看），进程号打印出来便于后续关闭。
//   npx tsx scripts/win-iqiyi-smoke.mts <iqiyiUrl>
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const IQIYI_URL = process.argv[2] || 'https://www.iqiyi.com/v_1dtp6psuf4k.html?cschn=8833149427614470&qyTrace=sSl6H2WF6TAy6wy5&cxid=7541662425214270'
const DIST = path.resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), '../dist')
const CHROME = process.env.ZP_EXT_CHROME
  || 'D:/wlsk/.zp-ext-smoke/chrome/chrome/win64-156.0.8078.47/chrome-win64/chrome.exe'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const userDir = mkdtempSync(path.join(os.tmpdir(), 'zp-iqiyi-'))
const dbgPort = 9760 + Math.floor(Math.random() * 20)

const chrome = spawn(CHROME, [
  // 刻意非 headless：用户要求亲眼看真页面
  `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${userDir}`,
  `--load-extension=${DIST}`, '--disable-features=DisableLoadExtensionCommandLineSwitch',
  '--no-first-run', '--window-size=1280,860', 'about:blank',
], { stdio: 'ignore' })
console.log(`Chrome 已启动（可见窗口，PID ${chrome.pid}，调试口 ${dbgPort}）`)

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

try {
  // 等 zplayer SW（按脚本名认目标）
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
  if (!sw) throw new Error('zplayer 扩展未加载')
  const extId = new URL(sw.url).host
  console.log(`扩展 id: ${extId}`)

  // 先开 options 页把真桌面桥的源种进扩展存储（= 用户点同步后的等价状态）
  const version = await (await fetch(`http://127.0.0.1:${dbgPort}/json/version`)).json()
  const browser = connect(version.webSocketDebuggerUrl)
  await browser.opened
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
  await sleep(500)
  targets = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json()
  const tabT = targets.find(t => t.targetId === targetId)
  if (!tabT?.webSocketDebuggerUrl) throw new Error('tab 未创建')
  const page = connect(tabT.webSocketDebuggerUrl)
  await page.opened
  await page.send('Page.enable')

  await page.send('Page.navigate', { url: `chrome-extension://${extId}/src/options/index.html` })
  await sleep(1500)
  const seed = await page.evaluate(`(async () => {
    const r = await fetch('http://127.0.0.1:29070/api/sites').then(x => x.json())
    await chrome.storage.local.set({ 'zplayer:desktop-sites': r.sites || [], 'zplayer:desktop-synced-at': Date.now() })
    return 'seeded ' + (r.sites || []).length
  })()`, true)
  console.log(`种源（真桌面桥 32 源）: ${seed}`)

  // 打开爱奇艺正片页
  console.log(`\n打开爱奇艺页面: ${IQIYI_URL.split('?')[0]}`)
  await page.send('Page.navigate', { url: IQIYI_URL })
  await sleep(4000)
  console.log('页面标题:', await page.evaluate(`document.title`))

  // 等浮条（真站资源重，放宽 45s）
  let pillText = ''
  for (let i = 0; i < 45; i++) {
    const t: any = await page.evaluate(`document.getElementById('zplayer-ext-pill-host')?.shadowRoot?.querySelector('.pill')?.textContent || ''`)
    if (t) { pillText = String(t).trim(); break }
    await sleep(1000)
    if (i % 10 === 9) console.log(`  等浮条 ${i + 1}s…（标题: ${await page.evaluate('document.title.slice(0,40)')}）`)
  }
  if (!pillText) {
    console.log('✗ 45s 内浮条未出现——识别未命中或页面反爬。页面标题与 URL 上面已打印。')
    process.exit(1)
  }
  console.log(`✓ 浮条出现: ${pillText.replace(/\s+/g, ' ').slice(0, 80)}`)

  // 真点「接管播放」
  await page.evaluate(`document.getElementById('zplayer-ext-pill-host')?.shadowRoot?.querySelector('.take')?.click()`)
  console.log('✓ 已点击「接管播放」，等待覆盖层自动选优（真源真网，最长 90s）…')

  // 时间线：每 3s 记录状态行与候选数
  let lastStatus = ''
  let hits = 0
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const st: any = await page.evaluate(`({
      status: document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelector('.zp-status')?.textContent || '',
      hits: document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelectorAll('.zp-hit').length || 0,
    })`)
    if (st && (st.status !== lastStatus || st.hits !== hits)) {
      lastStatus = st.status
      hits = st.hits
      console.log(`  [${new Date().toLocaleTimeString()}] ${st.status}（候选 ${st.hits}）`)
    }
    // 播放中或明确失败即止（候选列表有且状态不再是「自动寻找」）
    if (st && st.hits > 0 && !/自动寻找|第 \d+\/\d+ 源/.test(st.status)) break
    await sleep(3000)
  }

  const finalHits: any = await page.evaluate(`document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelectorAll('.zp-hit').length || 0`)
  const names: any = await page.evaluate(`[...document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelectorAll('.zp-hit-name') || []].map(n => n.textContent)`)
  console.log(`\n===== 结果 =====`)
  console.log(`最终状态: ${lastStatus}`)
  console.log(`候选数: ${finalHits}，候选: ${(names || []).join(' / ') || '（无）'}`)
  console.log(`\n浏览器窗口保留打开，看完手动关（PID ${chrome.pid}）。`)
}
catch (err) {
  console.log(`✗ 异常: ${err instanceof Error ? err.message : String(err)}`)
  console.log(`（浏览器窗口保留，PID ${chrome.pid}，可手动关闭）`)
}
