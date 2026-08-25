// 完整三平台一致性 + 开关两态行为验证
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tmp = mkdtempSync(join(tmpdir(), 'ad-strip-toggle-'))
await Promise.all([
  build({ entryPoints: [join(root, 'packages/m3u8-strip/src/index.ts')], bundle: true, format: 'esm', outfile: join(tmp, 'utils.mjs') }),
  build({ entryPoints: [join(root, 'apps/mobile/src/utils/m3u8-ad-strip/ploader-string.ts')], bundle: true, format: 'esm', outfile: join(tmp, 'ploader.mjs') }),
])
const { stripM3u8Ads, defaultRewriteUri } = await import(pathToFileURL(join(tmp, 'utils.mjs')).href)
const { buildPLoaderString } = await import(pathToFileURL(join(tmp, 'ploader.mjs')).href)

function ploaderRun(pl, text, hostname) {
  let captured, error
  globalThis.XMLHttpRequest = function () {
    this.status = 200; this.readyState = 4; this.responseText = text
    this.open = function () {}; this.send = function () { if (this.onload) this.onload() }
    this.abort = function () {}
  }
  const PLoader = (new Function('return ' + pl))()
  new PLoader({}).load(
    { url: 'https://' + hostname + '/x.m3u8', responseType: '' },
    {},
    { onSuccess: e => { captured = e.data }, onError: e => { error = e } },
  )
  if (error) throw error
  return captured
}

const seg = t => (t.match(/^[^\s#].*\.ts/gm) || []).length
const disc = t => (t.match(/#EXT-X-DISCONTINUITY/g) || []).length

const AD_OLD_TAIL = '#EXTINF:4.867,\nseg-ad1.ts\n#EXTINF:3.333,\nseg-ad2.ts\n#EXTINF:6.367,\nseg-ad3.ts\n#EXTINF:1.733,\nseg-ad4.ts\n#EXTINF:3.333,\nseg-ad5.ts\n'
const sample = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-DISCONTINUITY\n#EXTINF:6.0,\nseg1.ts\n' + AD_OLD_TAIL + '#EXTINF:5.0,\nseg2.ts\n#EXT-X-ENDLIST\n'
const staleDiscSample = '#EXTM3U\n#EXTINF:6.0,\nhttps://vip.ffzy.test/seg1.ts\n#EXT-X-DISCONTINUITY\n' + AD_OLD_TAIL + '#EXT-X-DISCONTINUITY\n#EXTINF:5.0,\nhttps://vip.ffzy.test/seg2.ts\n#EXT-X-ENDLIST\n'

const plOn = buildPLoaderString('', true)    // 开关 ON: 完整 strip
const plOff = buildPLoaderString('', false)  // 开关 OFF: 只 URI 重写

test('toggle ON: src vs ploader 段数一致 + 都 strip 5', () => {
  const utilsOut = stripM3u8Ads(sample, { baseUrl: 'https://vip.ffzy.test/x.m3u8', hostname: 'vip.ffzy.test', rewriteUri: l => l, logTag: 'verify' })
  const ploaderOut = ploaderRun(plOn, sample, 'vip.ffzy.test')
  const utilsStripped = seg(sample) - seg(utilsOut)
  const ploaderStripped = seg(sample) - seg(ploaderOut)
  assert.equal(utilsStripped, ploaderStripped, 'ON 态: utils vs ploader 段数不一致')
  assert.equal(utilsStripped, 5, 'ON 态: 应 strip 5')
})

test('toggle ON: strip 后清理失效 DISC, src 与 ploader 一致', () => {
  const utilsOut = stripM3u8Ads(staleDiscSample, { baseUrl: 'https://vip.ffzy.test/x.m3u8', hostname: 'vip.ffzy.test', rewriteUri: l => l, logTag: 'verify' })
  const ploaderOut = ploaderRun(plOn, staleDiscSample, 'vip.ffzy.test')
  assert.equal(disc(utilsOut), 0, 'src 应删除广告边界 DISC')
  assert.equal(disc(ploaderOut), 0, 'pLoader 应删除广告边界 DISC')
  assert.equal(utilsOut, ploaderOut, 'ON 态: src vs ploader 输出文本应一致')
})

test('toggle OFF: src vs ploader 段数一致 + 都不 strip', () => {
  // 关键: OFF 态 ploader IIFE 也走 stripM3u8Ads 等价路径 (URI 重写)
  // src 函数在 OFF 态下我们手动走 fallback 分支
  const rewriteUri = l => defaultRewriteUri(l, 'https://vip.ffzy.test/x.m3u8', u => u)
  const utilsOut = sample.split('\n').map(rewriteUri).join('\n')
  const ploaderOut = ploaderRun(plOff, sample, 'vip.ffzy.test')
  const utilsStripped = seg(sample) - seg(utilsOut)
  const ploaderStripped = seg(sample) - seg(ploaderOut)
  assert.equal(utilsStripped, ploaderStripped, 'OFF 态: utils vs ploader 段数不一致')
  assert.equal(utilsStripped, 0, 'OFF 态: 应不 strip')
  assert.equal(utilsOut, ploaderOut, 'OFF 态: utils vs ploader 输出文本应一致')
})
