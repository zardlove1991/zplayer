// 诊断脚本：对一份 TVBox 配置跑「解析 → 源映射」全流程，打印可导入/跳过统计。
// 用法：
//   npx tsx packages/shared/scripts/tvbox-smoke.mts <配置文件路径 | 配置URL>
//   # 真实样本验收：npx tsx packages/shared/scripts/tvbox-smoke.mts ./0825.json
// 本地文件以 https://config.local/ 作相对路径基准（仅影响 ./xxx 相对引用的展示）。
import { readFileSync } from 'node:fs'
import { mapLivesToSources, mapSiteToSite, parseTvboxConfig } from '../src/tvbox/parse'

const input = process.argv[2]
if (!input) {
  console.error('用法: npx tsx packages/shared/scripts/tvbox-smoke.mts <配置文件路径|配置URL>')
  process.exit(1)
}

const text = /^https?:\/\//i.test(input)
  ? await (await fetch(input)).text()
  : readFileSync(input, 'utf8')
const baseUrl = /^https?:\/\//i.test(input) ? input : 'https://config.local/config.json'

const parsed = parseTvboxConfig(text)

if (parsed.kind === 'multi') {
  console.log(`[tvbox-smoke] 多仓配置：${parsed.entries.length} 个子配置`)
  for (const e of parsed.entries.slice(0, 8)) {
    console.log(`  - ${e.name ?? '(未命名)'}  ${e.url}`)
  }
  if (parsed.entries.length > 8) console.log(`  … 其余 ${parsed.entries.length - 8} 个省略`)
  process.exit(0)
}

const byType = new Map<string, number>()
const skipReasons = new Map<string, number>()
for (const raw of parsed.sites) {
  const m = mapSiteToSite(raw, 'smoke', baseUrl)
  if (m.ok) {
    byType.set(m.site.type, (byType.get(m.site.type) ?? 0) + 1)
  } else {
    skipReasons.set(m.reason, (skipReasons.get(m.reason) ?? 0) + 1)
  }
}

const lives = mapLivesToSources(parsed.lives, 'smoke', baseUrl)

console.log(`[tvbox-smoke] sites: 共 ${parsed.sites.length}，可导入 ${[...byType.values()].reduce((a, b) => a + b, 0)}`)
for (const [type, n] of byType) console.log(`  ✓ ${type}: ${n}`)
console.log(`[tvbox-smoke] 跳过 ${[...skipReasons.values()].reduce((a, b) => a + b, 0)}`)
for (const [reason, n] of skipReasons) console.log(`  ✗ ${reason}: ${n}`)
console.log(`[tvbox-smoke] lives: 共 ${parsed.lives.length}，可导入 ${lives.sources.length}（跳过 ${lives.skipped.length}）`)
