// Windows 诊断探针 v2：真 Chrome（headless=new）加载 dist/ → CDP 直连 service worker
// 目标（真同步链路的执行上下文）→ 在 SW 里测 fetch 127.0.0.1、种源、发搜索。
// v1 教训：/json/new 开 chrome-extension:// 页会停在 about:blank（chrome undefined），
// 在那种页面上测 LNA 拦截 = 测了个无权限普通页，结论不作数——SW 目标才是唯一真相。
// 用法：npx tsx scripts/win-cdp-sync-probe.mts [chromePath]
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DIST = path.resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), '../dist')
const CHROME = process.argv[2]
  || process.env.ZP_EXT_CHROME
  || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const userDir = mkdtempSync(path.join(os.tmpdir(), 'zp-sync-probe-'))
const port = 9660 + Math.floor(Math.random() * 30)

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${userDir}`,
  `--load-extension=${DIST}`,
  '--disable-features=DisableLoadExtensionCommandLineSwitch',
  '--no-first-run', '--disable-gpu',
  'about:blank',
], { stdio: 'ignore' })

interface Target { type: string, url: string, webSocketDebuggerUrl?: string, targetId?: string, id?: string }

function connect(wsUrl: string) {
  const ws = new WebSocket(wsUrl)
  const pending = new Map<number, (v: any) => void>()
  let seq = 0
  ws.onmessage = (ev: MessageEvent) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)!(msg)
      pending.delete(msg.id)
    }
  }
  const opened = new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error('ws fail')) })
  const send = (method: string, params: any = {}) => new Promise<any>((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression: string) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.result?.exceptionDetails) {
      return `THROW: ${(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).split('\n')[0]}`
    }
    return r.result?.result?.value ?? `(empty ${JSON.stringify(r.result?.result).slice(0, 100)})`
  }
  return { opened, send, evaluate, ws }
}

try {
  let targets: Target[] = []
  for (let i = 0; i < 40; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      if (targets.some(t => t.type === 'service_worker' && /service-worker-loader\.js$/.test(t.url))) break
    }
    catch { /* retry */ }
    await new Promise(r => setTimeout(r, 250))
  }
  // 我们的 SW：脚本名 service-worker-loader.js（dist manifest 的 background.service_worker）。
  // profile 里另有 Chrome 内置扩展的 thunk.js/background.js SW——抓错扩展是 v1-v3 全部假结论的根源。
  const sw = targets.find(t => t.type === 'service_worker' && /service-worker-loader\.js$/.test(t.url))
  console.log('all targets:', targets.map(t => `${t.type}:${t.url.slice(0, 80)}`).join(' | '))
  if (!sw?.url) {
    console.log('✗ 未发现 zplayer SW 目标（扩展没加载？）')
    throw new Error('no sw')
  }
  const extId = new URL(sw.url).host
  console.log('ext id:', extId)

  // 浏览器级 CDP 开真 options 页：先开 about:blank 再 Page.navigate（直接 createTarget
  // chrome-extension:// 会掉进 chrome-error://chromewebdata/，v1/v2 教训；browser-smoke 同款姿势）
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
  const browser = connect(version.webSocketDebuggerUrl)
  await browser.opened
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
  await new Promise(r => setTimeout(r, 500))
  targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const page = targets.find(t => t.targetId === targetId || t.id === targetId)
  if (!page?.webSocketDebuggerUrl) {
    console.log('✗ 空白 tab 未创建')
    throw new Error('no page')
  }
  const c = connect(page.webSocketDebuggerUrl)
  await c.opened
  await c.send('Page.enable')
  await c.send('Runtime.enable')
  const nav = await c.send('Page.navigate', { url: `chrome-extension://${extId}/src/options/index.html` })
  await new Promise(r => setTimeout(r, 1800))
  console.log('nav errorText:', JSON.stringify(nav?.result?.errorText ?? nav?.result ?? nav))
  // 页面加载失败时兜底再试一次（SW 冷启动竞态：首导航被拒，SW 就绪后第二导航常通）
  const self0 = await c.evaluate(`location.href`).catch(() => '')
  if (!String(self0).startsWith('chrome-extension')) {
    await c.send('Page.navigate', { url: `chrome-extension://${extId}/src/options/index.html` })
    await new Promise(r => setTimeout(r, 1800))
    console.log('retry nav 后 location:', await c.evaluate(`location.href`).catch(() => '?'))
  }

  console.log('--- 0. 页面上下文自检（chrome 可用性）---')
  console.log(await c.evaluate(`typeof chrome + '/' + typeof chrome?.runtime?.sendMessage + '/' + location.href`))

  console.log('--- 1. 真链路：options 页发 sync-desktop-sites 消息（用户点击路径）---')
  console.log(await c.evaluate(`new Promise(resolve => chrome.runtime.sendMessage({ type: 'sync-desktop-sites' }, (r) => resolve(JSON.stringify(r ?? chrome.runtime.lastError?.message))))`))

  console.log('--- 2. 种公开 t1 源后真链路搜索（SW 消息编排）---')
  console.log(await c.evaluate(`chrome.storage.local.set({ 'zplayer:sites': [{ id: 'diag1', name: '量子资源', url: 'https://cj.lziapi.com/api.php/provide/vod', type: 't1', enabled: true }] }).then(() => 'seeded')`))
  console.log(await c.evaluate(`new Promise(resolve => chrome.runtime.sendMessage({ type: 'search', keyword: '庆余年' }, (r) => resolve(JSON.stringify({ sourceCount: r?.sourceCount, hits: r?.hits?.length, firstHitSite: r?.hits?.[0]?.siteId, ok: r?.ok, err: r?.error }))))`))

  console.log('--- 3. 无 PNA 头的本机服务（等价 drpy 网关形态）在扩展页 fetch ---')
  const http = (await import('node:http')).createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end('{"probe":"plain"}') })
  await new Promise<void>(r => http.listen(29999, '127.0.0.1', r))
  console.log(await c.evaluate(`fetch('http://127.0.0.1:29999/').then(r => 'OK ' + r.status).catch(e => 'FAIL ' + (e && e.message))`))
  http.close()
  await browser.send('Target.closeTarget', { targetId }).catch(() => {})
}
finally {
  chrome.kill()
  try { rmSync(userDir, { recursive: true, force: true }) } catch { /* Windows 句柄延迟 */ }
}
