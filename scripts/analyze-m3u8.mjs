#!/usr/bin/env node
/**
 * analyze-m3u8.mjs — m3u8 广告结构诊断脚本（开发期一条命令定位）。
 *
 * 用法:
 *   node scripts/analyze-m3u8.mjs <m3u8 URL 或本地文件路径> [--at=HH:MM:SS | --at=秒]
 *
 * 输出:
 *   - 域名 / ad-CDN 白名单判定
 *   - 清单形态: 段数 / DISC 块数 / ENDLIST / 总时长
 *   - strip 结果: 删了多少段、被删段时长序列
 *   - DISC 块结构表: 块号 / 段范围 / 时间范围 / 段数 / 时长分布 / 是否被删
 *   - 残留可疑小块 (漏网广告候选, 哨兵判据同 stripM3u8Ads)
 *   - --at=1:35:52 把播放时间戳定位到块 / 段 (用户报"几点几分看到广告"时直接用)
 *
 * 实现: 与 verify-ploader-parity.mjs 同款 esbuild bundle 方式加载
 * packages/m3u8-strip (TS 源), 保证诊断用的算法就是线上跑的算法。
 */
import { build } from 'esbuild'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tmp = mkdtempSync(join(tmpdir(), 'm3u8-analyze-'))
await build({ entryPoints: [join(root, 'packages/m3u8-strip/src/index.ts')], bundle: true, format: 'esm', outfile: join(tmp, 'utils.mjs') })
const {
  stripM3u8Ads,
  analyzeDiscBlocks,
  findResidualSuspectBlocks,
  extractHostname,
  isAdCdn,
} = await import(pathToFileURL(join(tmp, 'utils.mjs')).href)

const args = process.argv.slice(2)
const source = args.find(a => !a.startsWith('--'))
const atArg = args.find(a => a.startsWith('--at='))

if (!source) {
  console.error('用法: node scripts/analyze-m3u8.mjs <m3u8 URL 或本地文件路径> [--at=HH:MM:SS]')
  process.exit(1)
}

function parseAt(arg) {
  if (!arg) return null
  const v = arg.slice('--at='.length).trim()
  if (/^[\d.]+$/.test(v)) return Number(v)
  const m = v.match(/^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/)
  if (!m) return null
  return (m[1] ? Number(m[1]) * 3600 : 0) + Number(m[2]) * 60 + Number(m[3])
}

const fmt = (s) => {
  const h = Math.floor(s / 3600)
  const mnt = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60)
  return `${h}:${String(mnt).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

let text
let baseUrl
if (/^https?:\/\//i.test(source)) {
  const res = await fetch(source)
  if (!res.ok) {
    console.error(`抓取失败: HTTP ${res.status} (sign 过期 / 需要特殊头时先本地保存再传文件路径)`)
    process.exit(1)
  }
  text = await res.text()
  baseUrl = source
}
else {
  text = readFileSync(source, 'utf-8')
  baseUrl = source
}

const hostname = extractHostname(baseUrl)
console.log(`来源: ${baseUrl.slice(0, 120)}`)
console.log(`域名: ${hostname || '(未解析出)'} | ad-CDN 白名单: ${isAdCdn(hostname) ? '命中 ✓ (会跑广告过滤)' : '未命中 (只做 URI 重写)'}`)

const lines = text.split('\n')
const extinfCount = (text.match(/^#EXTINF:/gm) || []).length
const discCount = (text.match(/#EXT-X-DISCONTINUITY/g) || []).length
const hasEndlist = /#EXT-X-ENDLIST/.test(text)
const isMaster = extinfCount === 0 && /#EXT-X-STREAM-INF/.test(text)

if (isMaster) {
  console.log('\n这是 master 清单 (只有 #EXT-X-STREAM-INF 变体条目, 没有 #EXTINF 分段)。')
  console.log('把变体 URL (mixed.m3u8 之类) 传进来才有分析价值。变体列表:')
  for (const l of lines) {
    if (l.trim() && !l.trim().startsWith('#')) console.log(`  ${l.trim()}`)
  }
  process.exit(0)
}

const blocks = analyzeDiscBlocks(text)
const totalDur = blocks.reduce((a, b) => a + b.totalDur, 0)
console.log(`\n清单形态: ${extinfCount} 段 / ${discCount} 个 DISC / ${blocks.length} 块 / ENDLIST ${hasEndlist} / 总时长 ${fmt(totalDur)}`)

const out = stripM3u8Ads(text, {
  baseUrl,
  hostname,
  rewriteUri: l => l,
  logTag: 'analyze',
})
const outSet = new Set(out.split('\n'))
const removedCount = extinfCount - (out.match(/^#EXTINF:/gm) || []).length
console.log(`strip 结果: 删了 ${removedCount} 段 (广告过滤开关内的判据, 与播放端一致)`)

// 块结构表
console.log('\n=== DISC 块结构 ===')
let t = 0
const segStart = [] // 段序号 → 起始时间
const durs = []
for (const b of blocks) {
  for (const s of b.segs) {
    segStart[s.lineIdx] = t
    durs.push(s.dur)
    t += s.dur
  }
}
for (const b of blocks) {
  const n = b.segs.length
  const ds = b.segs.map(s => s.dur)
  const mean = b.totalDur / n
  const startT = segStart[b.segs[0].lineIdx]
  const removedInBlock = b.segs.filter(s => !outSet.has(lines[s.lineIdx + 1])).length
  const tag = removedInBlock > 0 ? ` [已删 ${removedInBlock}/${n}]` : ''
  console.log(
    `块${b.index}: seg#${b.segStart}-${b.segStart + n - 1} | ${fmt(startT)}-${fmt(startT + b.totalDur)}`
    + ` | ${n} 段 | 时长 ${Math.min(...ds).toFixed(2)}~${Math.max(...ds).toFixed(2)} (均值 ${mean.toFixed(2)})${tag}`,
  )
}

// 残留可疑小块 (哨兵判据)
const strippedLineIdx = new Set()
for (const b of blocks) {
  for (const s of b.segs) {
    if (!outSet.has(lines[s.lineIdx + 1])) strippedLineIdx.add(s.lineIdx)
  }
}
const suspects = findResidualSuspectBlocks(blocks)
  .filter(b => !b.segs.some(s => strippedLineIdx.has(s.lineIdx)))
if (suspects.length > 0) {
  console.log('\n=== ⚠ 残留可疑小块 (疑似漏网广告, 哨兵判据) ===')
  for (const b of suspects) {
    console.log(`块${b.index}: ${b.segs.length} 段 [${b.segs.map(s => s.dur.toFixed(3)).join(' / ')}] @ ${fmt(segStart[b.segs[0].lineIdx])}`)
  }
  console.log('→ 若确认是广告: 贴出上面的时长序列, 据此更新 AD_PATTERNS / 脊柱判据 (记得同步 ploader-string.ts + parity 样例)')
}
else {
  console.log('\n残留可疑小块: 无 (哨兵判据下没有漏网广告候选)')
}

// --at 时间戳定位
const at = parseAt(atArg)
if (at != null && Number.isFinite(at)) {
  let acc = 0
  let hit = -1
  for (let si = 0; si < durs.length; si++) {
    if (at >= acc && at < acc + durs[si]) { hit = si; break }
    acc += durs[si]
  }
  if (hit >= 0) {
    const blockIdx = blocks.findIndex(b => hit >= b.segStart && hit < b.segStart + b.segs.length)
    const block = blocks[blockIdx]
    const inBlockRemoved = block.segs.filter(s => !outSet.has(lines[s.lineIdx + 1])).length
    console.log(`\n=== --at=${fmt(at)} 定位 ===`)
    console.log(`→ seg#${hit} (时长 ${durs[hit].toFixed(2)}s, 起点 ${fmt(acc)}) | 块${blockIdx} (${block.segs.length} 段, 该块已删 ${inBlockRemoved}/${block.segs.length})`)
    const ctx = durs.slice(Math.max(0, hit - 3), hit + 4).map(d => d.toFixed(2)).join(' / ')
    console.log(`  附近时长: ${ctx}`)
    if (inBlockRemoved > 0) console.log('  该块 (部分) 已被 strip — 正常播放时看不到这里的广告')
    else console.log('  该块未被 strip — 若这里是广告, 就是漏网形态')
  }
  else {
    console.log(`\n--at=${fmt(at)} 超出清单总时长 ${fmt(totalDur)}`)
  }
}
