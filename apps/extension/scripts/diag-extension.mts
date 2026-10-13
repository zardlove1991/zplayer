// 一次性诊断：看 Chrome 眼中扩展的真实状态（enabled/错误/content script 注册）
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DIST = path.resolve(new URL('.', import.meta.url).pathname, '../dist')
const userDir = mkdtempSync(path.join(os.tmpdir(), 'zp-diag-'))
const port = 9550 + Math.floor(Math.random() * 50)
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${userDir}`,
  `--load-extension=${DIST}`,
  // Chrome 136+ 品牌版 Stable 移除了 --load-extension；该行为挂在特性开关后，关掉恢复旧行为
  '--disable-features=DisableLoadExtensionCommandLineSwitch',
  '--no-first-run', '--disable-gpu',
  'about:blank',
], { stdio: 'ignore' })

try {
  let targets: any[] = []
  for (let i = 0; i < 40; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      if (targets.length) break
    }
    catch { /* retry */ }
    await new Promise(r => setTimeout(r, 250))
  }
  console.log('targets:', targets.map((t: any) => `${t.type}:${t.url?.slice(0, 60)}`))

  const page = targets.find((t: any) => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error('ws fail')) })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (ev: MessageEvent) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
  const send = (method: string, params: any = {}) => new Promise<any>((res) => {
    const id = ++seq
    pending.set(id, res)
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evalJs = async (expr: string) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) return `EXC: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description?.slice(0, 200)}`
    return r.result?.value
  }

  await send('Page.enable')
  await send('Page.navigate', { url: 'chrome://extensions-internals' })
  await new Promise(r => setTimeout(r, 1500))
  const json: string = await evalJs('document.body.innerText')
  const data = JSON.parse(json)
  for (const ext of data.extensions || []) {
    console.log('--- 扩展:', ext.id, ext.state)
    console.log('  errors:', JSON.stringify((ext.runtimeErrors || []).concat(ext.manifestErrors || []).slice(0, 5)))
    const cs = ext.contentScripts || []
    console.log('  contentScripts:', JSON.stringify(cs.map((c: any) => ({ matches: c.matches, runAt: c.runAt }))))
  }
  ws.close()
}
catch (err) {
  console.error('诊断失败：', String(err))
}
finally {
  chrome.kill('SIGKILL')
  await new Promise(r => setTimeout(r, 300))
  try { rmSync(userDir, { recursive: true, force: true, maxRetries: 3 }) }
  catch { /* leave */ }
}
