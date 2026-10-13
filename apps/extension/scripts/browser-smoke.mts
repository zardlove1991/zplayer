// 批2 真实浏览器冒烟：把 dist/ 加载进真 Chrome，验收注入面全链路。
// 链路：假剧集页（识别命中）→ 浮条出现 → 点接管 → 覆盖层 → 候选列表（假 CMS）→
// 点候选 → 解析 → hls.js 播放本地真实流（ffmpeg 生成）→ 时长/进度断言 → 关闭还原。
// 驱动：裸 CDP over WebSocket（node 22 原生 WebSocket，零额外依赖）。
// 用法：npx tsx scripts/browser-smoke.mts（需先 pnpm build 产 dist）
import { createServer } from 'node:http'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const execFileP = promisify(execFile)
const __dirname = path.dirname(new URL(import.meta.url).pathname)
const DIST = path.resolve(__dirname, '../dist')

const failures: string[] = []
function check(name: string, cond: boolean, detail?: unknown) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail !== undefined ? ` → ${String(JSON.stringify(detail)).slice(0, 180)}` : ''}`)
  if (!cond) failures.push(name)
}

// ---------- 1. ffmpeg 生成 10s 真实 HLS 流 ----------
const tmp = mkdtempSync(path.join(os.tmpdir(), 'zp-ext-smoke-'))
try {
  await execFileP('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'testsrc=duration=10:size=640x360:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    '-hls_time', '2', '-hls_list_size', '0',
    path.join(tmp, 'index.m3u8'),
  ])
}
catch (err) {
  console.error('✗ ffmpeg 生成测试流失败：', String(err))
  process.exit(1)
}
const streamFiles = new Map<string, Buffer>()
for (const f of await readdir(tmp)) {
  streamFiles.set(`/${f}`, await readFile(path.join(tmp, f)))
}

// ---------- 2. 本地服务：假剧集页 + 假 CMS + HLS ----------
const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const send = (code: number, type: string, body: string | Buffer) => {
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
          vod_play_url: `第1集$${base}/index.m3u8`,
        }],
      }))
      return
    }
    send(200, 'application/json', JSON.stringify({ code: 1, list: [] }))
    return
  }  if (url.pathname === '/episode.html') {
    // 标题带「剧名+第N集」命中通用启发式；页面上有一个大 <video>（占位黑屏）供覆盖层定位
    send(200, 'text/html; charset=utf-8', `<!doctype html>
<html><head><meta charset="utf-8"><title>测试连续剧 第3集 - 在线观看</title></head>
<body style="margin:0">
  <div id="player" style="width:800px;height:450px;background:#000">
    <video style="width:100%;height:100%" src="" poster=""></video>
  </div>
  <p>这是页面正文，接管覆盖层应盖在上方播放器位置。</p>
</body></html>`)
    return
  }
  res.statusCode = 404
  res.end('not found')
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const port = (server.address() as { port: number }).port
const base = `http://127.0.0.1:${port}`

// 修正：流地址直接用 base（服务已 listen，闭包引用在请求期可用）

// ---------- 3. 起 Chrome（headless=new 支持扩展）+ CDP ----------
// Chrome 136+ 品牌版 Stable 移除了 --load-extension（特性开关DisableLoadExtensionCommandLineSwitch
// 也救不回），必须用 Chrome for Testing / Chromium。CFT 缓存在 ~/Library/Caches/zplayer-ext-smoke
// （首次 npx -y @puppeteer/browsers install chrome@stable --path 同目录），ZP_EXT_CHROME 可覆盖。
function pickChromeBinary(): string {
  if (process.env.ZP_EXT_CHROME) return process.env.ZP_EXT_CHROME
  const cacheDir = path.join(os.homedir(), 'Library/Caches/zplayer-ext-smoke/chrome')
  try {
    const versions = readdirSync(cacheDir).filter(v => v.startsWith('mac_')).sort()
    for (const v of versions.reverse()) {
      const candidate = path.join(cacheDir, v, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents/MacOS/Google Chrome for Testing')
      if (existsSync(candidate)) return candidate
    }
  }
  catch { /* 无缓存目录走兜底 */ }
  return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
}
const CHROME = pickChromeBinary()
const userDir = mkdtempSync(path.join(os.tmpdir(), 'zp-ext-profile-'))
const debugPort = 9333 + Math.floor(Math.random() * 100)
const chromeProc = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${userDir}`,
  `--load-extension=${DIST}`,
  '--autoplay-policy=no-user-gesture-required',
  '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })
const chromeStderr: string[] = []
chromeProc.stderr?.on('data', (d: Buffer) => {
  const line = d.toString().trim()
  if (line && !/CVDisplayLink|allocator/.test(line)) chromeStderr.push(`[chrome-stderr] ${line.slice(0, 300)}`)
})

async function cdpConnect() {
  // 等 DevTools 端口就绪
  let targets: any[] = []
  for (let i = 0; i < 40; i++) {
    try {
      const resp = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
      targets = await resp.json()
      if (targets.length) break
    }
    catch { /* 未就绪 */ }
    await new Promise(r => setTimeout(r, 250))
  }
  // 找一个可控 page target（加载扩展后会多出 sw target，过滤 type=page）
  const page = targets.find((t: any) => t.type === 'page')
  if (!page) throw new Error('CDP 无可用 page target')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'))
  })
  let seq = 0
  const pending = new Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>()
  const consoleLog: string[] = []
  ws.onmessage = (ev: MessageEvent) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)!
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message))
      else p.resolve(msg.result)
      return
    }
    // 事件：console / 异常（失败时倾倒现场排障）
    if (msg.method === 'Runtime.consoleAPICalled') {
      const args = (msg.params.args || []).map((a: any) => a.value ?? a.description ?? '').join(' ')
      consoleLog.push(`[${msg.params.type}] ${args}`)
    }
    else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails
      consoleLog.push(`[exception] ${d.text} ${d.exception?.description || ''}`)
    }
    else if (msg.method === 'Log.entryAdded') {
      const e = msg.params.entry
      consoleLog.push(`[log:${e.level}] ${e.source} ${e.text}`)
    }
  }
  const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  return { send, close: () => ws.close(), consoleLog }
}

async function evalJs(cdp: any, expr: string) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(`页面求值异常：${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description || ''}`)
  return r.result?.value
}

async function waitFor(cdp: any, expr: string, timeoutMs = 15000, label = expr) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const v = await evalJs(cdp, expr)
      if (v) return v
    }
    catch { /* 页面未就绪 */ }
    await new Promise(r => setTimeout(r, 300))
  }
  throw new Error(`等待超时：${label}`)
}

let cdp: any
try {
  if (!existsSync(path.join(DIST, 'manifest.json'))) throw new Error('dist/ 不存在，先 pnpm build')

  cdp = await cdpConnect()
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Log.enable').catch(() => { /* 某些 target 不支持 */ })

  // ---------- 0. 播种源：全新 profile 的 chrome.storage 是空的 ----------
  // 经扩展 options 页上下文直接 set（页面主世界摸不到扩展 storage）：
  // 从 /json/list 的 service_worker target 提取扩展 ID → 导航到 options 页 → set。
  let extId = ''
  for (let i = 0; i < 20 && !extId; i++) {
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
    const sw = targets.find((t: any) => t.type === 'service_worker' && String(t.url).includes('service-worker-loader'))
    if (sw) extId = String(sw.url).split('/')[2]
    else await new Promise(r => setTimeout(r, 300))
  }
  if (!extId) throw new Error('未找到扩展 service worker target（扩展没加载？）')
  check('扩展已加载（SW target 在）', true, extId)

  await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/src/options/index.html` })
  await waitFor(cdp, `!!document.querySelector('#app')`, 8000, 'options 页挂载')
  check('options 页可打开', true)
  await evalJs(cdp, `chrome.storage.local.set({ 'zplayer:sites': [{
    id: 'smoke_site_1', name: '假源一', url: '${base}/api.php', type: 't1', enabled: true,
  }] }).then(() => true)`)

  // 打开假剧集页 → content script 注入 → 识别命中 → 浮条
  await cdp.send('Page.navigate', { url: `${base}/episode.html` })
  await waitFor(cdp, `!!document.getElementById('zplayer-ext-pill-host')`, 10000, '浮条出现')
  check('浮条注入并识别命中', true)

  const pillText = await waitFor(cdp, `document.getElementById('zplayer-ext-pill-host')?.shadowRoot?.querySelector('.name')?.textContent || ''`, 5000, '浮条文案')
  check('浮条文案含剧名与集数', /测试连续剧/.test(String(pillText)) && /第\s*3\s*集/.test(String(pillText)), pillText)

  // 点「接管播放」→ 覆盖层
  await evalJs(cdp, `document.getElementById('zplayer-ext-pill-host')?.shadowRoot?.querySelector('.take')?.click()`)
  await waitFor(cdp, `!!document.getElementById('zplayer-ext-overlay-host')`, 8000, '覆盖层挂载')
  check('接管覆盖层挂载', true)

  // 候选列表（假 CMS 搜索结果）
  let hitCount: unknown
  try {
    hitCount = await waitFor(cdp, `(document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelectorAll('.zp-hit') || []).length`, 12000, '候选列表渲染')
  }
  catch (err) {
    // 现场：覆盖层状态行 + 侧栏文本 + SW 是否存活（/json/list 里的 service_worker target）
    const status = await evalJs(cdp, `document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelector('.zp-status')?.textContent || '(无)'`)
    const side = await evalJs(cdp, `document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelector('.zp-side-list')?.textContent?.slice(0, 120) || '(无)'`)
    const swTargets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
    cdp.consoleLog.push(`[overlay-status] ${status}`)
    cdp.consoleLog.push(`[overlay-side] ${side}`)
    cdp.consoleLog.push(`[sw-targets] ${swTargets.filter((t: any) => t.type === 'service_worker').map((t: any) => t.url).join(', ') || '(无 SW target!)'}`)
    throw err
  }
  check('候选列表渲染（假 CMS 命中 1 条）', Number(hitCount) === 1, hitCount)

  // 点候选 → resolve-play → hls.js 播放真实流
  await evalJs(cdp, `document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelector('.zp-hit')?.click()`)
  const videoState = await waitFor(cdp, `(() => {
    const v = document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelector('video')
    if (!v) return null
    return v.readyState >= 2 && Number.isFinite(v.duration) ? { duration: v.duration, w: v.videoWidth, h: v.videoHeight } : null
  })()`, 20000, '视频出画面（readyState≥2 + duration）')
  check('视频真实出画面（hls.js + 本地流）', Number(videoState?.duration) >= 9 && Number(videoState?.w) === 640, videoState)

  // 播放推进断言（1s 后 currentTime > 0）
  await new Promise(r => setTimeout(r, 1200))
  const t = await evalJs(cdp, `document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelector('video')?.currentTime`)
  check('播放推进（currentTime > 0）', Number(t) > 0, t)

  const statusText = await evalJs(cdp, `document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelector('.zp-status')?.textContent`)
  check('状态行含「播放中」与集数', /播放中/.test(String(statusText)) && /1\/1/.test(String(statusText)), statusText)

  // 覆盖层定位在原播放器矩形上
  const covered = await evalJs(cdp, `(() => {
    const host = document.getElementById('zplayer-ext-overlay-host')
    const player = document.getElementById('player')
    if (!host || !player) return null
    const a = host.getBoundingClientRect(); const b = player.getBoundingClientRect()
    return Math.abs(a.left - b.left) < 4 && Math.abs(a.top - b.top) < 4 && Math.abs(a.width - b.width) < 4
  })()`)
  check('覆盖层盖在原播放器矩形上', covered === true)

  // 原页面 video 被暂停
  const pageVideoPaused = await evalJs(cdp, `document.querySelector('#player video')?.paused`)
  check('原播放器已被暂停', pageVideoPaused === true)

  // 关闭 → 还原
  await evalJs(cdp, `document.getElementById('zplayer-ext-overlay-host')?.shadowRoot?.querySelector('.zp-close')?.click()`)
  await waitFor(cdp, `!document.getElementById('zplayer-ext-overlay-host')`, 5000, '覆盖层移除')
  check('关闭后覆盖层移除', true)

  cdp.close()
}
catch (err) {
  failures.push(`异常：${err instanceof Error ? err.message : String(err)}`)
  try {
    const logs = [...(cdp?.consoleLog as string[] | undefined || []), ...chromeStderr]
    if (logs.length) {
      console.log('--- 浏览器 console/Chrome stderr 现场（尾 30 条）---')
      for (const line of logs.slice(-30)) console.log(line)
    }
  }
  catch { /* 现场不可用 */ }
}
finally {
  try { chromeProc.kill('SIGKILL') }
  catch { /* 已退出 */ }
  server.close()
  try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
  catch { /* Chrome 句柄未释放干净，留给系统清理 */ }
  try { rmSync(userDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
  catch { /* 同上 */ }
}

console.log(failures.length ? `\n✗ 浏览器冒烟失败 ${failures.length} 项：${failures.join('；')}` : '\n✓ 全部浏览器冒烟断言通过')
process.exit(failures.length ? 1 : 0)
