// options/popup 页面截图工具：npx tsx scripts/options-screenshot.mts [pagePath] [outPath] [chromePath]
// 通用 CDP 样板（launch/SW 认别/导航）已下沉 scripts/lib/cdp.mts。
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { EXT_DIST, launchExtensionChrome } from './lib/cdp.mts'

const PAGE = process.argv[2] || 'src/options/index.html'
const OUT = path.resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), process.argv[3] || '../.zp-page-shot.png')
const isPopup = PAGE.includes('popup')
const W = isPopup ? 360 : 960
const H = isPopup ? 580 : 1200

try {
  const session = await launchExtensionChrome({ distDir: EXT_DIST, windowSize: `${W + 20},${H + 20}` })
  const { conn, targetId } = await session.openPage(PAGE, { width: W, height: H, deviceScaleFactor: 2, settleMs: 2500 })
  const shot = await conn.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(OUT, Buffer.from(shot.result.data, 'base64'))
  console.log('截图已写入', OUT)
  await session.browser.send('Target.closeTarget', { targetId }).catch(() => {})
  session.kill()
}
catch (err) {
  console.log('✗', err instanceof Error ? err.message : String(err))
  process.exit(1)
}
