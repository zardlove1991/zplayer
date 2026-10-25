// CDP 诊断助手（scripts 族共用 seam）：扩展加载 + zplayer SW 目标认别 + 页面导航 + evaluate。
// 封装本 session 踩过的坑：① profile 里有 Chrome 内置扩展的 thunk.js/background.js SW，
// 必须按 service-worker-loader.js 脚本名认目标（抓错扩展 = 整套假结论）；② 直接
// Target.createTarget chrome-extension:// 页会掉 chrome-error://，须 about:blank 再 navigate。
// Chrome 136+ 品牌版 Stable 禁 --load-extension：默认走 Chrome for Testing（ZP_EXT_CHROME 可覆盖）。
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_CFT_CHROME = 'D:/wlsk/.zp-ext-smoke/chrome/chrome/win64-156.0.8078.47/chrome-win64/chrome.exe'
// 本文件在 scripts/lib/ 下，dist 在 ../../dist
export const EXT_DIST = path.resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), '../../dist')

export interface CdpTarget {
  type: string
  url: string
  webSocketDebuggerUrl?: string
  targetId?: string
}

export interface CdpConn {
  opened: Promise<void>
  send(method: string, params?: Record<string, unknown>): Promise<any>
  evaluate(expression: string, awaitPromise?: boolean): Promise<any>
  close(): void
}

export function connectCdp(wsUrl: string): CdpConn {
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
  const opened = new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error('ws 连接失败')) })
  const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve) => {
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
  return { opened, send, evaluate, close: () => ws.close() }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** 扩展目标认别：唯一可信锚点是 SW 脚本名 service-worker-loader.js（内置扩展 SW 长得像） */
async function waitForZplayerSw(dbgPort: number, timeoutMs = 10000): Promise<CdpTarget> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const targets: CdpTarget[] = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json()
      const sw = targets.find(t => t.type === 'service_worker' && /service-worker-loader\.js$/.test(t.url))
      if (sw) return sw
    }
    catch { /* 调试口未就绪，重试 */ }
    await sleep(250)
  }
  throw new Error('zplayer 扩展未加载（未发现 service-worker-loader.js 目标）')
}

export interface ExtensionChromeSession {
  extId: string
  dbgPort: number
  /** 浏览器级连接（Target.createTarget / closeTarget 用） */
  browser: CdpConn
  /** 打开一个扩展页面（about:blank → navigate，绕开 chrome-error 陷阱），返回页面级连接 */
  openPage(pagePath: string, opts?: { width?: number, height?: number, deviceScaleFactor?: number, settleMs?: number }): Promise<{ conn: CdpConn, targetId: string }>
  kill(): void
}

export async function launchExtensionChrome(opts: {
  chromePath?: string
  distDir?: string
  headless?: boolean
  windowSize?: string
} = {}): Promise<ExtensionChromeSession> {
  const chromePath = opts.chromePath ?? process.env.ZP_EXT_CHROME ?? DEFAULT_CFT_CHROME
  const distDir = opts.distDir ?? EXT_DIST
  const userDir = mkdtempSync(path.join(os.tmpdir(), 'zp-cdp-'))
  const dbgPort = 9820 + Math.floor(Math.random() * 40)
  const args = [
    opts.headless === false ? '' : '--headless=new',
    `--remote-debugging-port=${dbgPort}`,
    `--user-data-dir=${userDir}`,
    `--load-extension=${distDir}`,
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--no-first-run', '--disable-gpu',
    opts.windowSize ? `--window-size=${opts.windowSize}` : '',
    'about:blank',
  ].filter(Boolean)
  const chrome = spawn(chromePath, args, { stdio: 'ignore' })

  const sw = await waitForZplayerSw(dbgPort)
  const extId = new URL(sw.url).host
  const version = await (await fetch(`http://127.0.0.1:${dbgPort}/json/version`)).json()
  const browser = connectCdp(version.webSocketDebuggerUrl)
  await browser.opened

  return {
    extId,
    dbgPort,
    browser,
    async openPage(pagePath, pageOpts = {}) {
      const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
      await sleep(500)
      const targets: CdpTarget[] = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json()
      const page = targets.find(t => t.targetId === targetId)
      if (!page?.webSocketDebuggerUrl) throw new Error('tab target 未找到')
      const conn = connectCdp(page.webSocketDebuggerUrl)
      await conn.opened
      await conn.send('Page.enable')
      if (pageOpts.deviceScaleFactor || pageOpts.width) {
        await conn.send('Emulation.setDeviceMetricsOverride', {
          width: pageOpts.width ?? 960, height: pageOpts.height ?? 1200,
          deviceScaleFactor: pageOpts.deviceScaleFactor ?? 2, mobile: false,
        })
      }
      await conn.send('Page.navigate', { url: `chrome-extension://${extId}/${pagePath}` })
      await sleep(pageOpts.settleMs ?? 2000)
      return { conn, targetId }
    },
    kill() {
      chrome.kill()
      try { rmSync(userDir, { recursive: true, force: true }) } catch { /* Windows 句柄延迟 */ }
    },
  }
}
