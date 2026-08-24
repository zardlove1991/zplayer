// 完整三平台一致性 + 开关两态行为验证
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripM3u8Ads, defaultRewriteUri } from '../packages/m3u8-strip/src/index.ts'
import { buildPLoaderString } from '../apps/mobile/src/utils/m3u8-ad-strip/ploader-string.ts'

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

const AD_OLD_TAIL = '#EXTINF:4.867,\nseg-ad1.ts\n#EXTINF:3.333,\nseg-ad2.ts\n#EXTINF:6.367,\nseg-ad3.ts\n#EXTINF:1.733,\nseg-ad4.ts\n#EXTINF:3.333,\nseg-ad5.ts\n'
const sample = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-DISCONTINUITY\n#EXTINF:6.0,\nseg1.ts\n' + AD_OLD_TAIL + '#EXTINF:5.0,\nseg2.ts\n#EXT-X-ENDLIST\n'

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
