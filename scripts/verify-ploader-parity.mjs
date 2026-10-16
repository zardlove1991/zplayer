#!/usr/bin/env node
/**
 * verify-ploader-parity.mjs
 *
 * 验证 ploader-string.ts (APP/H5 build 的 pLoader) 的 stripM3u8Ads 和
 * packages/m3u8-strip/src/index.ts (@zplayer/m3u8-strip 包, 算法真相源) 输出一致, 防止手抄漂移。
 *
 * ploader-string 是字符串 IIFE (renderjs/iframe new Function eval), 不能 import,
 * 必须从 m3u8-strip 抄一份算法。改 m3u8-strip 忘改 ploader-string → APP 端静默失效
 * (H5 走 vite proxy 用 m3u8-strip 包不受影响, 难发现)。本脚本兜底。
 *
 * 用法: pnpm --filter @zplayer/mobile verify:ploader (mobile script 指 ../../scripts/...)
 * 用 import.meta.url 推导 workspace 根 (脚本在 <root>/scripts/), entryPoints join(root, ...) 拼绝对路径,
 * 不依赖调用方 cwd (esbuild 对无 ./ 前缀的 entryPoints 字符串当 bare specifier 走 node resolution, 必须绝对路径)。
 */
import { build } from 'esbuild'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'

// workspace 根 (脚本在 <root>/scripts/, dirname(import.meta.url) 的 '..' = <root>)
// entryPoints 用 join(root, ...) 拼绝对路径, 避免 esbuild 把无 ./ 前缀的字符串当 bare specifier 走 node resolution
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const tmp = mkdtempSync(join(tmpdir(), 'ploader-verify-'))

// 编译 m3u8-strip 算法源 + ploader-string 到临时 mjs (esbuild bundle, 消除 TS 类型)
await Promise.all([
  build({ entryPoints: [join(root, 'packages/m3u8-strip/src/index.ts')], bundle: true, format: 'esm', outfile: join(tmp, 'utils.mjs') }),
  build({ entryPoints: [join(root, 'apps/mobile/src/utils/m3u8-ad-strip/ploader-string.ts')], bundle: true, format: 'esm', outfile: join(tmp, 'ploader.mjs') }),
])

const { stripM3u8Ads } = await import(pathToFileURL(join(tmp, 'utils.mjs')).href)
const { buildPLoaderString } = await import(pathToFileURL(join(tmp, 'ploader.mjs')).href)

// eval buildPLoaderString 得 pLoader class (同 renderjs/iframe 的 new Function 求值路径)
// 批次 C 起有两个变体: 通用层关 (默认链) / 通用层开 (实验链)
const PLoader = (new Function('return ' + buildPLoaderString('', true)))()
const PLoaderGeneric = (new Function('return ' + buildPLoaderString('', true, true)))()

// mock XMLHttpRequest: pLoader.load 内部用 XHR fetch playlist, 这里直接喂样本文本
function ploaderStrip(text, hostname, PLoaderClass = PLoader) {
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
  new PLoaderClass({}).load(
    { url: `https://${hostname}/x.m3u8`, responseType: '' },
    {},
    { onSuccess: e => { captured = e.data }, onError: e => { error = e } },
  )
  if (error) throw new Error(`pLoader error: ${error.text}`)
  return captured
}

const seg = t => (t.match(/^[^\s#].*\.ts/gm) || []).length

// 广告前 3 段签名 4.87/3.33/6.37 跨 ffzy 域稳定 (注入器固有的 bumper 结构),
// 后 2 段是真正会换的广告素材 → 漂。所以判据只用前 3 段, blockLen=5 吞整块。
// 两个尾部样本同时进回归, 锁定"尾部漂移不影响命中"。
// 旧尾部 (1.73/3.33): CLAUDE.md 2026-07-23 记录的样本
const AD_OLD_TAIL = '#EXTINF:4.867,\nseg-ad1.ts\n#EXTINF:3.333,\nseg-ad2.ts\n#EXTINF:6.367,\nseg-ad3.ts\n#EXTINF:1.733,\nseg-ad4.ts\n#EXTINF:3.333,\nseg-ad5.ts\n'
// 漂移尾部 (2.10/2.97): 广告 CDN 家族实测样本 2026-08-01, seg#89-93
const AD_DRIFT_TAIL = '#EXTINF:4.867,\nseg-ad1.ts\n#EXTINF:3.333,\nseg-ad2.ts\n#EXTINF:6.367,\nseg-ad3.ts\n#EXTINF:2.100,\nseg-ad4.ts\n#EXTINF:2.967,\nseg-ad5.ts\n'
// ffzy-online6 系 4 段广告块: 2026-08-02 实测样本 (seg#419-422 / #1428-1431
// 两个相同块, DISC 成对包夹, 前 3 段签名 6.96/3.76/2.80, blockLen=4)
const AD_ONLINE6 = '#EXTINF:6.960,\nseg-ad1.ts\n#EXTINF:3.760,\nseg-ad2.ts\n#EXTINF:2.800,\nseg-ad3.ts\n#EXTINF:3.840,\nseg-ad4.ts\n'
// 2026-09-06 play9 实测: 中段漂移 3.76/2.80 → 4.00/2.56 (各差 0.24 > 容差 0.15),
// 顺序签名 AD_PATTERNS[1] 失效, 由 DISC 小块脊柱检测兜底
const AD_ONLINE6_DRIFT = '#EXTINF:6.960,\nseg-ad1.ts\n#EXTINF:4.000,\nseg-ad2.ts\n#EXTINF:2.560,\nseg-ad3.ts\n#EXTINF:3.840,\nseg-ad4.ts\n'
// 2026-09-06 play9 实测: 起始旋转形态 (以尾段 2.92 开头), 顺序签名从任何起点都凑不齐,
// 脊柱检测按"块内任意位置起扫"命中
const AD_ONLINE6_ROTATED = '#EXTINF:2.920,\nseg-ad1.ts\n#EXTINF:6.960,\nseg-ad2.ts\n#EXTINF:4.000,\nseg-ad3.ts\n#EXTINF:2.560,\nseg-ad4.ts\n'
// 正片段 (全部 50fps 帧对齐, 不会被帧率 fallback 误伤; 4.2 不是 4.000 不触发量子 run-length)
const CONTENT_SEG = (n, dur = '4.200') => Array.from({ length: n }, (_, i) => `#EXTINF:${dur},\nseg-c${n}-${i}.ts\n`).join('')
const POD_5SEG = (p) => `#EXTINF:4.867,\nseg-p${p}-1.ts\n#EXTINF:3.333,\nseg-p${p}-2.ts\n#EXTINF:6.367,\nseg-p${p}-3.ts\n#EXTINF:2.100,\nseg-p${p}-4.ts\n#EXTINF:2.967,\nseg-p${p}-5.ts\n`

// 残留哨兵样例: 7 段新形态 pod 躲过 pattern/脊柱/量子/帧率 → 只记录不删, 双端输出一致
const POD_7SEG_NEW_SHAPE = '#EXTINF:5.500,\nn1.ts\n#EXTINF:4.400,\nn2.ts\n#EXTINF:3.300,\nn3.ts\n#EXTINF:2.200,\nn4.ts\n#EXTINF:5.500,\nn5.ts\n#EXTINF:4.400,\nn6.ts\n#EXTINF:3.300,\nn7.ts\n'

const samples = [
  {
    name: 'ffzy 含广告 旧尾部 1.73/3.33 (应 strip 5)',
    hostname: 'vip.ffzy-plays.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-DISCONTINUITY\n#EXTINF:6.0,\nseg1.ts\n' + AD_OLD_TAIL + '#EXTINF:5.0,\nseg2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 5,
  },
  {
    name: 'ffzy 含广告 漂移尾部 2.10/2.97 (应 strip 5)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-DISCONTINUITY\n#EXTINF:6.0,\nseg1.ts\n' + AD_DRIFT_TAIL + '#EXTINF:5.0,\nseg2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 5,
  },
  {
    name: 'ffzy-online6 4 段广告块 (应 strip 4, online6 实测)',
    hostname: 'super.ffzy-online6.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-DISCONTINUITY\n#EXTINF:6.0,\nseg1.ts\n' + AD_ONLINE6 + '#EXT-X-DISCONTINUITY\n#EXTINF:5.0,\nseg2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 4,
  },
  {
    name: 'ffzy-online6 中段漂移 6.96/4.00/2.56/3.84 (应 strip 4, 脊柱检测)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-DISCONTINUITY\n' + AD_ONLINE6_DRIFT + '#EXT-X-DISCONTINUITY\n#EXTINF:5.0,\nseg2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 4,
  },
  {
    name: 'ffzy-online6 旋转起始 2.92/6.96/4.00/2.56 (应 strip 4, 脊柱检测)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-DISCONTINUITY\n' + AD_ONLINE6_ROTATED + '#EXT-X-DISCONTINUITY\n#EXTINF:5.0,\nseg2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 4,
  },
  {
    name: 'ffzy play9 完整 4 pod 形态: 5+4+5+4 (应 strip 18, 2026-09-06 实测)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n'
      + CONTENT_SEG(5) + '#EXT-X-DISCONTINUITY\n' + POD_5SEG(1) + '#EXT-X-DISCONTINUITY\n'
      + CONTENT_SEG(5) + '#EXT-X-DISCONTINUITY\n' + AD_ONLINE6_DRIFT + '#EXT-X-DISCONTINUITY\n'
      + CONTENT_SEG(5) + '#EXT-X-DISCONTINUITY\n' + POD_5SEG(3) + '#EXT-X-DISCONTINUITY\n'
      + CONTENT_SEG(5) + '#EXT-X-DISCONTINUITY\n' + AD_ONLINE6_ROTATED + '#EXT-X-DISCONTINUITY\n'
      + CONTENT_SEG(5) + '#EXT-X-ENDLIST\n',
    expectStrip: 18,
  },
  {
    name: 'feifei-kan 均匀 4.2s 小 DISC 正片块 (应 strip 0, 无 6.96 脊柱不误伤)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n' + CONTENT_SEG(5) + '#EXT-X-DISCONTINUITY\n'
      + CONTENT_SEG(5) + '#EXT-X-DISCONTINUITY\n' + CONTENT_SEG(5) + '#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
  {
    name: '无脊柱小块 6.5/4.2/2.6/4.2 (应 strip 0, 块长+总时长不单独触发)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n' + CONTENT_SEG(4) + '#EXT-X-DISCONTINUITY\n'
      + '#EXTINF:6.500,\nseg-x1.ts\n#EXTINF:4.200,\nseg-x2.ts\n#EXTINF:2.600,\nseg-x3.ts\n#EXTINF:4.200,\nseg-x4.ts\n'
      + '#EXT-X-DISCONTINUITY\n' + CONTENT_SEG(4) + '#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
  {
    name: 'cdnlz 量子 5×4.000+transition (应 strip 6, 量子检测仍对量子域族生效)',
    hostname: 'cdnlz22.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n'
      + '#EXTINF:4.000,\nq1.ts\n#EXTINF:4.000,\nq2.ts\n#EXTINF:4.000,\nq3.ts\n#EXTINF:4.000,\nq4.ts\n#EXTINF:4.000,\nq5.ts\n'
      + '#EXTINF:2.880,\nq6.ts\n#EXTINF:4.000,\nc1.ts\n#EXTINF:4.000,\nc2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 6,
  },
  {
    name: 'ffzy 正片 5×4.000+transition (应 strip 0, 量子检测对 ffzy 已门控 — 2026-09-06 误删 112 段正片回归)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n'
      + '#EXTINF:4.000,\nq1.ts\n#EXTINF:4.000,\nq2.ts\n#EXTINF:4.000,\nq3.ts\n#EXTINF:4.000,\nq4.ts\n#EXTINF:4.000,\nq5.ts\n'
      + '#EXTINF:2.880,\nq6.ts\n#EXTINF:4.000,\nc1.ts\n#EXTINF:4.000,\nc2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
  {
    name: 'ffzy 7段新形态 pod (应 strip 0, 残留哨兵只记录不删)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n' + CONTENT_SEG(25) + '#EXT-X-DISCONTINUITY\n'
      + POD_7SEG_NEW_SHAPE + '#EXT-X-DISCONTINUITY\n' + CONTENT_SEG(25) + '#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
  {
    name: 'ffzy 0命中 + 有DISC → 帧率指纹 fallback (应 strip 2, 双端补齐防分裂)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n'
      + '#EXTINF:4.000,\nf1.ts\n#EXTINF:4.000,\nf2.ts\n#EXTINF:4.000,\nf3.ts\n#EXTINF:4.000,\nf4.ts\n'
      + '#EXT-X-DISCONTINUITY\n#EXTINF:3.010,\nf5.ts\n#EXTINF:3.010,\nf6.ts\n'
      + '#EXT-X-DISCONTINUITY\n#EXTINF:4.000,\nf7.ts\n#EXTINF:4.000,\nf8.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 2,
  },
  {
    name: 'DISC-SEQUENCE 不是块边界 (应 strip 0, pod 半包夹不删 — 精确匹配回归)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-VERSION:3\n' + CONTENT_SEG(25) + '#EXT-X-DISCONTINUITY-SEQUENCE:3\n'
      + AD_ONLINE6_DRIFT + '#EXT-X-DISCONTINUITY\n' + CONTENT_SEG(25) + '#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
  {
    name: 'feifei 含广告 旧尾部 (应 strip 5, 跨 DISC)',
    hostname: 'feifei-kan.test',
    text: '#EXTM3U\n#EXT-X-DISCONTINUITY\n#EXTINF:4.867,\nseg-ad1.ts\n#EXTINF:3.333,\nseg-ad2.ts\n#EXTINF:6.367,\nseg-ad3.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:1.733,\nseg-ad4.ts\n#EXTINF:3.333,\nseg-ad5.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:5.0,\nseg1.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 5,
  },
  {
    name: 'ffzy 漂移尾部 跨 DISC (应 strip 5, 防 endIdx 越界)',
    hostname: 'vip.ffzy-play9.test',
    text: '#EXTM3U\n#EXT-X-DISCONTINUITY\n#EXTINF:4.867,\nseg-ad1.ts\n#EXTINF:3.333,\nseg-ad2.ts\n#EXTINF:6.367,\nseg-ad3.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:2.100,\nseg-ad4.ts\n#EXTINF:2.967,\nseg-ad5.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:5.0,\nseg1.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 5,
  },
  {
    name: '非 ad-CDN (应 strip 0, 不 warn)',
    hostname: 'example.com',
    text: '#EXTM3U\n' + AD_OLD_TAIL + '#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
  {
    name: 'ffzy 无广告组合 (应 strip 0 + warn)',
    hostname: 'vip.ffzy-plays.test',
    text: '#EXTM3U\n#EXTINF:5.0,\nseg1.ts\n#EXTINF:6.0,\nseg2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
]

// ── 批次 C:通用 DISC 分组层样例 (generic: true → utils 传 genericGroups + PLoaderGeneric 双端对齐) ──
// 均匀 52-DISC 正片形态 (ffzy 实测 2026-07-23): 各组 ~5 段 ~21s 相近 —— Kazumi 原版
// 「首末组 <30s」会确定性切掉片头片尾, 主导性守卫 (最长组 ≥50% 总时长) 必须整体跳过。
const uniformGroups = (n, segs, dur) =>
  Array.from({ length: n }, (_, g) =>
    Array.from({ length: segs }, (_, s) => `#EXTINF:${dur},\nseg-u${g}-${s}.ts\n`).join(''),
  ).join('#EXT-X-DISCONTINUITY\n')
// 未知域贴片形态: 大主导内容块 + 首末贴片小块 (守卫通过 → 删贴片)
const prePostRoll = '#EXTM3U\n#EXT-X-VERSION:3\n'
  + '#EXTINF:2.0,\npre1.ts\n#EXTINF:2.0,\npre2.ts\n#EXTINF:2.0,\npre3.ts\n#EXTINF:2.0,\npre4.ts\n'
  + '#EXT-X-DISCONTINUITY\n'
  + Array.from({ length: 200 }, (_, i) => `#EXTINF:4.2,\nmain-${i}.ts\n`).join('')
  + '#EXT-X-DISCONTINUITY\n'
  + '#EXTINF:5.0,\npost1.ts\n#EXTINF:5.0,\npost2.ts\n#EXTINF:5.0,\npost3.ts\n'
  + '#EXT-X-ENDLIST\n'
// 中插式 SSAI: 内容被广告切成三个可比块, 无 ≥50% 主导块 —— 守卫跳过 (保守取舍锁定)
const midRollSsai = '#EXTM3U\n#EXT-X-VERSION:3\n'
  + Array.from({ length: 100 }, (_, i) => `#EXTINF:4.2,\nc1-${i}.ts\n`).join('')
  + '#EXT-X-DISCONTINUITY\n#EXTINF:2.0,\nad1.ts\n#EXTINF:2.0,\nad2.ts\n#EXTINF:2.0,\nad3.ts\n'
  + '#EXT-X-DISCONTINUITY\n'
  + Array.from({ length: 100 }, (_, i) => `#EXTINF:4.2,\nc2-${i}.ts\n`).join('')
  + '#EXT-X-DISCONTINUITY\n#EXTINF:2.0,\nad4.ts\n#EXTINF:2.0,\nad5.ts\n'
  + '#EXT-X-DISCONTINUITY\n'
  + Array.from({ length: 100 }, (_, i) => `#EXTINF:4.2,\nc3-${i}.ts\n`).join('')
  + '#EXT-X-ENDLIST\n'

samples.push(
  {
    name: '通用层 均匀 52-DISC 正片 (generic on 应 strip 0 — 主导性守卫第一红线样例)',
    hostname: 'unknown-ad-cdn.test',
    generic: true,
    text: '#EXTM3U\n#EXT-X-VERSION:3\n' + uniformGroups(52, 5, '4.200') + '#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
  {
    name: '通用层 未知域首末贴片 (generic on 应 strip 7 — 200段主导块+4/3段贴片)',
    hostname: 'unknown-ad-cdn.test',
    generic: true,
    text: prePostRoll,
    expectStrip: 7,
  },
  {
    name: '通用层 同清单开关关闭 (应 strip 0 — 默认零变化)',
    hostname: 'unknown-addn.test',
    generic: false,
    text: prePostRoll.replace(/main-/g, 'main2-'),
    expectStrip: 0,
  },
  {
    name: '通用层 无 DISC 单组 (generic on 应 strip 0)',
    hostname: 'unknown-ad-cdn.test',
    generic: true,
    text: '#EXTM3U\n#EXTINF:4.2,\ns1.ts\n#EXTINF:4.2,\ns2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
  {
    name: '通用层 中插 SSAI 无主导块 (generic on 应 strip 0 — 守卫保守取舍锁定)',
    hostname: 'unknown-ad-cdn.test',
    generic: true,
    text: midRollSsai,
    expectStrip: 0,
  },
  {
    name: '白名单域 generic on 不影响签名链 (play9 4pod 应仍 18 — 构造性零回归)',
    hostname: 'vip.ffzy-play9.test',
    generic: true,
    text: '#EXTM3U\n#EXT-X-VERSION:3\n'
      + CONTENT_SEG(5) + '#EXT-X-DISCONTINUITY\n' + POD_5SEG(1) + '#EXT-X-DISCONTINUITY\n'
      + CONTENT_SEG(5) + '#EXT-X-DISCONTINUITY\n' + AD_ONLINE6_DRIFT + '#EXT-X-DISCONTINUITY\n'
      + CONTENT_SEG(5) + '#EXT-X-DISCONTINUITY\n' + POD_5SEG(3) + '#EXT-X-DISCONTINUITY\n'
      + CONTENT_SEG(5) + '#EXT-X-DISCONTINUITY\n' + AD_ONLINE6_ROTATED + '#EXT-X-DISCONTINUITY\n'
      + CONTENT_SEG(5) + '#EXT-X-ENDLIST\n',
    expectStrip: 18,
  },
  // ── 阈值邻接样例（批次 C 审核补）：样例贴近阈值, 包层阈值被误改时双端分歧 → parity 红 ──
  // SHORT_RATIO 邻接: 中间组 130s ≥ 主导 420s 的 30%(=126) → 不删; 阈值误改 0.4(=168) 会删 → 红
  {
    name: '通用层 30% 阈值邻接: 130s 组 vs 420s 主导 (应 strip 0 — 变异灵敏样例)',
    hostname: 'unknown-ad-cdn.test',
    generic: true,
    text: '#EXTM3U\n#EXT-X-VERSION:3\n'
      + Array.from({ length: 100 }, (_, i) => `#EXTINF:4.2,\nmain-${i}.ts\n`).join('')
      + '#EXT-X-DISCONTINUITY\n#EXTINF:65.0,\nmid-1.ts\n#EXTINF:65.0,\nmid-2.ts\n#EXT-X-ENDLIST\n',
    expectStrip: 0,
  },
  // EDGE 规则邻接 (短 clip 是 edge 规则的独立作用域——主导 ≥100s 时 30% 规则先兜住):
  // 贴片 25s: ≥主导 80s 的 30%(=24) 走不了 30% 规则, 只能靠「首末组 <30s」删; 阈值误改 20 会留 → 红
  {
    name: '通用层 边缘 30s 阈值邻接: 25s 贴片 vs 80s 主导 (应 strip 5 — 变异灵敏样例)',
    hostname: 'unknown-ad-cdn.test',
    generic: true,
    text: '#EXTM3U\n#EXT-X-VERSION:3\n'
      + Array.from({ length: 5 }, (_, i) => `#EXTINF:5.0,\npre-${i}.ts\n`).join('')
      + '#EXT-X-DISCONTINUITY\n'
      + Array.from({ length: 40 }, (_, i) => `#EXTINF:2.0,\nmain-${i}.ts\n`).join('')
      + '#EXT-X-ENDLIST\n',
    expectStrip: 5,
  },
)

console.log('=== ploader-string vs m3u8-strip 一致性验证 ===\n')
let fail = 0
for (const s of samples) {
  const baseUrl = `https://${s.hostname}/x.m3u8`
  const utilsOut = stripM3u8Ads(s.text, { baseUrl, hostname: s.hostname, rewriteUri: l => l, logTag: 'verify', genericGroups: s.generic === true })
  const ploaderOut = ploaderStrip(s.text, s.hostname, s.generic ? PLoaderGeneric : PLoader)
  const utilsStripped = seg(s.text) - seg(utilsOut)
  const ploaderStripped = seg(s.text) - seg(ploaderOut)
  const ok = utilsStripped === ploaderStripped && utilsStripped === s.expectStrip
  console.log(`${ok ? '✓' : '✗'} ${s.name}`)
  console.log(`    utils ${utilsStripped} | ploader ${ploaderStripped} | expect ${s.expectStrip}`)
  if (!ok) fail++
}
console.log(fail === 0 ? '\n✓ all passed' : `\n✗ ${fail} failed`)
process.exit(fail ? 1 : 0)
