// 一次性诊断：正式版 Chrome 对 --load-extension 的支持（SW 注册时间线）。
// CFT 秒起 SW；正式版若静默 no-op（136+ 移除该开关，feature 开关救不回）则全程无 zplayer SW。
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CHROME = process.argv[2] || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const userDir = mkdtempSync(path.join(os.tmpdir(), 'zp-stable-diag-'))
const port = 9780 + Math.floor(Math.random() * 10)
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`,
  '--load-extension=D:/wlsk/zplayer/apps/extension/dist',
  '--disable-features=DisableLoadExtensionCommandLineSwitch',
  '--no-first-run', '--disable-gpu', 'about:blank',
], { stdio: 'ignore' })

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
let loaded = false
for (let i = 0; i < 16; i++) {
  try {
    const targets: any[] = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const sws = targets.filter(t => t.type === 'service_worker').map(t => t.url)
    if (i % 4 === 0) console.log(`${i * 2}s:`, sws.length ? sws.join(' | ') : '(无 SW)')
    if (sws.some(u => u.includes('service-worker-loader'))) {
      console.log(`✓ zplayer SW 已加载 @ ~${i * 2}s`)
      loaded = true
      break
    }
  }
  catch { /* 调试口未就绪 */ }
  await sleep(2000)
}
if (!loaded) console.log('✗ 32s 内无 zplayer SW（正式版可能忽略 --load-extension）')
chrome.kill()
await sleep(300)
try { rmSync(userDir, { recursive: true, force: true }) } catch { /* 句柄延迟 */ }
