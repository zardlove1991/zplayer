// desktop 黄金路径 E2E：真 Electron 壳 + 本地假 CMS 种源。
// 加源 → 详情 → 播放 → currentTime 推进 → 进度落 history。
// 断言纪律：只断媒体行为与 store 落盘，不做像素/快照断言。
import { test, expect, _electron, type Page } from '@playwright/test'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeCmsServer, FAKE_VIDEO_ID } from '../lib/fake-cms-server.mjs'

const e2eDir = path.dirname(fileURLToPath(import.meta.url))
const desktopDir = path.resolve(e2eDir, '..', '..', 'desktop')
const require = createRequire(path.join(desktopDir, 'package.json'))
const electronPath = require('electron') as unknown as string

let cms: Awaited<ReturnType<typeof startFakeCmsServer>>
let electronApp: Awaited<ReturnType<typeof _electron.launch>>
let win: Page
let userDataDir = ''
let consoleErrors: string[] = []

async function launchApp() {
  userDataDir = mkdtempSync(path.join(tmpdir(), 'zplayer-e2e-'))
  electronApp = await _electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    executablePath: electronPath,
    cwd: desktopDir,
  })
  consoleErrors = []
  // 主窗识别：URL 含 index.html（boot.html 闪屏排除；pet/lyric 窗不加载 index.html）
  for (let i = 0; i < 100; i++) {
    const found = electronApp.windows().find(w => w.url().includes('index.html'))
    if (found) {
      win = found
      break
    }
    await electronApp.waitForEvent('window', { timeout: 10_000 }).catch(() => {})
  }
  if (!win) throw new Error('主窗未出现')
  win.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  // 等应用挂载完成（pinia 里出现 site store）
  await win.waitForFunction(
    () => Boolean((document.querySelector('#app') as any)?.__vue_app__?.config.globalProperties.$pinia._s.has('site')),
    { timeout: 30_000 },
  )
}

async function closeApp() {
  try {
    await electronApp.close()
  }
  catch {}
  if (userDataDir) {
    try { rmSync(userDataDir, { recursive: true, force: true }) }
    catch {}
    userDataDir = ''
  }
}

test.beforeEach(async () => {
  cms = await startFakeCmsServer()
  await launchApp()
  // 种源：经 pinia handle importSites（按 id upsert，currentSiteId 缺省落第一个）。
  // t1 适配器把 site.url 当完整 API 端点（?ac= 直接拼在 url 后），不是主机名——必须带 /vod 路径。
  await win.evaluate((base) => {
    const app = (document.querySelector('#app') as any).__vue_app__
    const site = app.config.globalProperties.$pinia._s.get('site')
    site.importSites([{ id: 'fake1', name: 'Fake CMS', url: `${base}/vod`, type: 't1', enabled: true }])
  }, cms.base)
})

test.afterEach(async () => {
  await closeApp()
  await cms.close()
  if (consoleErrors.length) {
    console.log('[e2e] renderer console errors:\n' + consoleErrors.slice(0, 10).join('\n'))
  }
})

test('加源 → 详情 → 播放 → 进度落 history', async () => {
  test.setTimeout(180_000)

  // 1. 直连详情页（搜索 UI 状态机由 L2 组件测试 + shared 会话单测覆盖，E2E 走稳定面）
  await win.evaluate((id) => { location.hash = `#/detail/${id}?site=fake1` }, FAKE_VIDEO_ID)

  // 2. 详情页点第 1 集 → 播放页
  await expect(win.getByText('第1集', { exact: true })).toBeVisible({ timeout: 30_000 })
  await win.getByText('第1集', { exact: true }).click()
  await win.waitForFunction(() => location.hash.includes('player'), { timeout: 15_000 })

  // 4. video 存在且 currentTime 推进（autoplay 兜底：先静音 + play）
  await win.waitForFunction(() => Boolean(document.querySelector('video')), { timeout: 30_000 })
  await win.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement
    v.muted = true
    void v.play?.().catch(() => {})
  })
  await win.waitForFunction(
    () => { const v = document.querySelector('video') as HTMLVideoElement | null; return !!v && v.currentTime > 1 },
    { timeout: 30_000 },
  )

  // 5. 进度落盘：localStorage history 出现 fake1 条目（timeupdate 5s 节流 / onEnded 兜底）
  await win.waitForFunction(
    () => {
      try {
        const raw = localStorage.getItem('history')
        if (!raw) return false
        const data = JSON.parse(raw) as { history: Array<{ siteId?: string, progress?: number, episodeProgressMap?: Record<string, { progress?: number }> }> }
        return (data.history || []).some(it =>
          it.siteId === 'fake1'
          && (Number(it.progress) > 0 || Object.values(it.episodeProgressMap || {}).some(p => Number(p?.progress) > 0)),
        )
      }
      catch { return false }
    },
    { timeout: 30_000 },
  )
})

