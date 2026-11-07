// E2E 诊断脚本（非测试）：起假 CMS → 起真 Electron → 种源 → detail/search 直连，
// 打印 CMS 请求、渲染层 fetch 视角响应、[ipc-fetch] 传输日志与页面卡片状态。
// 用法：node scripts/debug-search.mjs [detail|search]
import { _electron } from 'playwright'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeCmsServer, FAKE_KEYWORD } from '../lib/fake-cms-server.mjs'

const e2eDir = path.dirname(fileURLToPath(import.meta.url))
const desktopDir = path.resolve(e2eDir, '..', '..', 'desktop')
const require = createRequire(path.join(desktopDir, 'package.json'))
const electronPath = require('electron')

const cms = await startFakeCmsServer()
console.log('[debug] cms:', cms.base)
const server = cms.server
let cmsReqs = []
server.on('request', (req) => { cmsReqs.push(req.url) })

const userDataDir = mkdtempSync(path.join(tmpdir(), 'zp-e2e-dbg-'))
const app = await _electron.launch({
  args: ['.', `--user-data-dir=${userDataDir}`],
  executablePath: electronPath,
  cwd: desktopDir,
})
let win = null
for (let i = 0; i < 100; i++) {
  win = app.windows().find(w => w.url().includes('index.html'))
  if (win) break
  await app.waitForEvent('window', { timeout: 10_000 }).catch(() => {})
}
win.on('console', (msg) => {
  const t = msg.text()
  if (t.includes('ipc-fetch') || msg.type() === 'error') console.log(`[${msg.type()}]`, t.slice(0, 260))
})
await win.waitForFunction(
  () => Boolean(document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia._s.has('site')),
  null,
  { timeout: 30_000 },
)
console.log('[debug] app mounted')

await win.evaluate((base) => {
  const app = document.querySelector('#app').__vue_app__
  app.config.globalProperties.$pinia._s.get('site').importSites([
    { id: 'fake1', name: 'Fake CMS', url: `${base}/vod`, type: 't1', enabled: true },
  ])
}, cms.base)
console.log('[debug] seeded')
await new Promise(r => setTimeout(r, 1000))

const target = process.argv[2] || 'detail'
// 包装 window.fetch：记录应用自己发的 /vod 请求与响应体前 200 字
await win.evaluate(() => {
  const orig = window.fetch.bind(window)
  window.fetchLog = []
  window.fetch = (...args) => {
    const url = String(args[0])
    return orig(...args).then(async (r) => {
      if (url.includes('/vod')) {
        const clone = r.clone()
        window.fetchLog.push({ url: url.slice(0, 120), status: r.status, body: (await clone.text()).slice(0, 200) })
      }
      return r
    })
  }
})

if (target === 'detail') {
  await win.evaluate((id) => { location.hash = `#/detail/${id}?site=fake1` }, 'fake_vod_1')
}
else {
  await win.evaluate((kw) => { location.hash = `#/search?q=${encodeURIComponent(kw)}` }, FAKE_KEYWORD)
}
console.log('[debug] navigating to', target)

await new Promise(r => setTimeout(r, 12_000))
console.log('[debug] CMS 请求:', cmsReqs)
console.log('[debug] fetchLog:', await win.evaluate(() => window.fetchLog || []))
console.log('[debug] renderer fetch:', await win.evaluate(async (base) => {
  try {
    const r = await fetch(`${base}/vod?ac=detail&ids=fake_vod_1`)
    const t = await r.text()
    return { status: r.status, ct: r.headers.get('content-type'), body: t.slice(0, 200) }
  }
  catch (e) { return { err: String(e) } }
}, cms.base))
console.log('[debug] hash:', await win.evaluate(() => location.hash))
console.log('[debug] cards:', await win.evaluate((kw) => ({
  poster: document.querySelectorAll('.poster-card').length,
  cross: document.querySelectorAll('.cross-card-wrap').length,
  episodes: [...document.querySelectorAll('button, .ep-btn, [class*=ep]')].map(e => e.textContent.trim()).filter(t => t.includes('第1集')).length,
  bodyText: document.body.textContent.slice(0, 300),
}), FAKE_KEYWORD))

await app.close()
rmSync(userDataDir, { recursive: true, force: true })
await cms.close()
process.exit(0)
