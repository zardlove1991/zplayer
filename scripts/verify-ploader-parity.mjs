#!/usr/bin/env node
/**
 * verify-ploader-parity.mjs
 *
 * 验证 ploader-string.ts (APP/H5 build 的 pLoader) 的 stripM3u8Ads 和
 * utils/m3u8-ad-strip/index.ts (算法真相源) 输出一致, 防止手抄漂移。
 *
 * ploader-string 是字符串 IIFE (renderjs/iframe new Function eval), 不能 import,
 * 必须从 utils 抄一份算法。改 utils 忘改 ploader-string → APP 端静默失效
 * (H5 走 vite proxy 用 utils 不受影响, 难发现)。本脚本兜底。
 *
 * 用法: pnpm verify:ploader
 */
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'ploader-verify-'))

// 编译 utils + ploader-string 到临时 mjs (esbuild bundle, 消除 TS 类型)
await Promise.all([
  build({ entryPoints: ['src/utils/m3u8-ad-strip/index.ts'], bundle: true, format: 'esm', outfile: join(tmp, 'utils.mjs') }),
  build({ entryPoints: ['src/utils/m3u8-ad-strip/ploader-string.ts'], bundle: true, format: 'esm', outfile: join(tmp, 'ploader.mjs') }),
])

const { stripM3u8Ads } = await import(pathToFileURL(join(tmp, 'utils.mjs')).href)
const { buildPLoaderString } = await import(pathToFileURL(join(tmp, 'ploader.mjs')).href)

// eval buildPLoaderString 得 pLoader class (同 renderjs/iframe 的 new Function 求值路径)
const PLoader = (new Function('return ' + buildPLoaderString('')))()

// mock XMLHttpRequest: pLoader.load 内部用 XHR fetch playlist, 这里直接喂样本文本
function ploaderStrip(text, hostname) {
  let captured
  let error
  globalThis.XMLHttpRequest = function () {
    this.status = 200
    this.readyState = 4
    this.responseText = text
    this.open = function () {}
    this.send = function () { if (this.onload) this.onload() }
    this.abort = function () {}
  }
  new PLoader({}).load(
    { url: `https://${hostname}/x.m3u8`, responseType: '' },
    {},
    { onSuccess: e => { captured = e.data }, onError: e => { error = e } },
  )
  if (error) throw new Error(`pLoader error: ${error.text}`)
  return captured
}

const seg = t => (t.match(/^[^\s#].*\.ts/gm) || []).length

// 广告组合 4.87/3.33/6.37/1.73/3.33 (CLAUDE.md 实测的广告注入器时长)
const AD = '#EXTINF:4.867,\nseg-ad1.ts\n#EXTINF:3.333,\nseg-ad2.ts\n#EXTINF:6.367,\nseg-ad3.ts\n#EXTINF:1.733,\nseg-ad4.ts\n#EXTINF:3.333,\nseg-ad5.ts\n'

const samples = [
  {
    name: 'ffzy 含广告 (应 strip 5)',
    hostname: 'vip.ffzy-plays.com',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-DISCONTINUITY\n#EXTINF:6.0,\nseg1.ts\n' + AD + '#EXTINF:5.0,\nseg2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 5,
  },
  {
    name: 'feifei 含广告 (应 strip 5, 跨 DISC)',
    hostname: 'feifei-kan.com',
    text: '#EXTM3U\n#EXT-X-DISCONTINUITY\n#EXTINF:4.867,\nseg-ad1.ts\n#EXTINF:3.333,\nseg-ad2.ts\n#EXTINF:6.367,\nseg-ad3.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:1.733,\nseg-ad4.ts\n#EXTINF:3.333,\nseg-ad5.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:5.0,\nseg1.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 5,
  },
  {
    name: '非 ad-CDN (应 strip 0, 不 warn)',
    hostname: 'example.com',
    text: '#EXTM3U\n' + AD + '#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
  {
    name: 'ffzy 无广告组合 (应 strip 0 + warn)',
    hostname: 'vip.ffzy-plays.com',
    text: '#EXTM3U\n#EXTINF:5.0,\nseg1.ts\n#EXTINF:6.0,\nseg2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
]

console.log('=== ploader-string vs utils 一致性验证 ===\n')
let fail = 0
for (const s of samples) {
  const baseUrl = `https://${s.hostname}/x.m3u8`
  const utilsOut = stripM3u8Ads(s.text, { baseUrl, hostname: s.hostname, rewriteUri: l => l, logTag: 'verify' })
  const ploaderOut = ploaderStrip(s.text, s.hostname)
  const utilsStripped = seg(s.text) - seg(utilsOut)
  const ploaderStripped = seg(s.text) - seg(ploaderOut)
  const ok = utilsStripped === ploaderStripped && utilsStripped === s.expectStrip
  console.log(`${ok ? '✓' : '✗'} ${s.name}`)
  console.log(`    utils ${utilsStripped} | ploader ${ploaderStripped} | expect ${s.expectStrip}`)
  if (!ok) fail++
}
console.log(fail === 0 ? '\n✓ all passed' : `\n✗ ${fail} failed`)
process.exit(fail ? 1 : 0)
