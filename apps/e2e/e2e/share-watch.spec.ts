// share H5 黄金路径 E2E：纯 Node 起 share-server（注入假桥）+ chromium 开 watch 页。
// 直链 m3u8 分享 → /api/resolve fast path → hls.js 播放 → currentTime 推进 → 续播。
// 上游 host 门禁拒绝环回地址 → 分享 URL 用假 https 域名，fetchUpstream 假桥直接喂流。
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const e2eDir = path.dirname(fileURLToPath(import.meta.url))
const desktopDir = path.resolve(e2eDir, '..', '..', 'desktop')
const segBytes = readFileSync(path.resolve(e2eDir, '..', 'fixtures', 'seg1.ts'))

const M3U8_URL = 'https://fake-media.test/ep1.m3u8'
const SEG_URL = 'https://fake-media.test/seg1.ts'

// 24 × 1s = 24s 影片：saved t>5 且 t < duration-15 才续播（24-6=18>15 成立）
function buildPlaylist() {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:1', '#EXT-X-PLAYLIST-TYPE:VOD']
  for (let i = 1; i <= 24; i++) lines.push('#EXTINF:1.0,', SEG_URL)
  lines.push('#EXT-X-ENDLIST')
  return lines.join('\n') + '\n'
}

async function makeServer() {
  const { createShareServer } = await import(pathToFileURL(path.join(desktopDir, 'electron', 'share-server.js')).href)
  const fetchUpstream = (url: string) => {
    if (url === M3U8_URL) {
      return Promise.resolve(new Response(buildPlaylist(), {
        status: 200,
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
      }))
    }
    if (url === SEG_URL) {
      return Promise.resolve(new Response(segBytes.buffer.slice(segBytes.byteOffset, segBytes.byteOffset + segBytes.byteLength), {
        status: 200,
        headers: { 'Content-Type': 'video/mp2t', 'Content-Length': String(segBytes.length) },
      }))
    }
    return Promise.resolve(new Response('not found', { status: 404 }))
  }
  return createShareServer({
    port: 0,
    resolveLanAddresses: () => ['127.0.0.1'],
    resolveHostname: async () => [{ address: '93.184.216.34', family: 4 }],
    resolveTimeoutMs: 300,
    requestResolve: () => {},
    requestCmd: () => {},
    fetchUpstream,
  })
}

let server: ReturnType<typeof makeServer>
let watchUrl = ''

test.beforeAll(async () => {
  server = await makeServer()
  const port = await server.start()
  const base = `http://127.0.0.1:${port}`
  const token = server.token
  const r = server.prepare({
    kind: 'video',
    title: 'E2E 分享测试',
    currentIndex: 0,
    items: [{ name: '第1集', url: M3U8_URL }],
  })
  watchUrl = `${base}/watch/${r.id}?token=${token}`
  console.log('[e2e] watch url:', watchUrl)
})

test.afterAll(async () => {
  try { await server?.stop() }
  catch {}
})

test('share watch 页播放 + 续播', async ({ page }) => {
  test.setTimeout(120_000)

  await page.goto(watchUrl)
  await page.waitForFunction(() => Boolean(document.querySelector('video')), { timeout: 30_000 })

  // autoplay 兜底：暂停则静音 + play
  await page.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement
    v.muted = true
    void v.play?.().catch(() => {})
  })

  // 看 6 秒：5s 节流保存必须先落一次（saved t>5 是续播条件之一）
  await page.waitForFunction(
    () => { const v = document.querySelector('video') as HTMLVideoElement | null; return !!v && v.currentTime > 6 },
    { timeout: 60_000 },
  )

  // reload → loadedmetadata 续播到上次位置（t>5 且 t<duration-15）
  await page.reload()
  await page.waitForFunction(() => Boolean(document.querySelector('video')), { timeout: 30_000 })
  await page.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement
    v.muted = true
    void v.play?.().catch(() => {})
  })
  await page.waitForFunction(
    () => { const v = document.querySelector('video') as HTMLVideoElement | null; return !!v && v.currentTime > 5 },
    { timeout: 30_000 },
  )
})
