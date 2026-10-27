// apps/cli/scripts/inject-builtin-pack.mjs
// 发布构建前注入内置源包：ZPLAYER_PACK_SOURCE（本地路径或 HTTPS URL）→
// schema 校验 → checksum（domains canonical JSON 的 sha256）→ 写 builtin/sources.json。
// 真实清单不进 git（.gitignore + CI git ls-files 守卫，spec §13.4）。
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const source = process.env.ZPLAYER_PACK_SOURCE
if (!source) {
  console.error('用法：ZPLAYER_PACK_SOURCE=<本地路径|https://url> node scripts/inject-builtin-pack.mjs')
  process.exit(2)
}

const text = source.startsWith('https://') || source.startsWith('http://')
  ? await (await fetch(source)).text()
  : readFileSync(source, 'utf8')

const SITE_TYPES = ['t0', 't1', 't3-alist', 't3-appys-v2', 't4-drpys', 't4-drpyjs0', 't4-catvod', 'bilibili', 'emby']
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

let pack
try {
  pack = JSON.parse(text)
}
catch (err) {
  console.error('源包不是合法 JSON:', err.message)
  process.exit(2)
}
if (pack.schemaVersion !== 1) {
  console.error('schemaVersion 必须 = 1')
  process.exit(2)
}
const video = Array.isArray(pack.domains?.video) ? pack.domains.video : []
const live = Array.isArray(pack.domains?.live) ? pack.domains.live : []
const bad = video
  .filter(v => !v.id || !v.name || !/^https?:\/\//i.test(v.url || '') || !SITE_TYPES.includes(v.type))
  .concat(live.filter(l => !l.id || !l.name || !/^https?:\/\//i.test(l.url || '')))
if (bad.length) {
  console.error(`schema 校验失败 ${bad.length} 条（缺 id/name/url 或未知 type）`)
  process.exit(2)
}

pack.checksum = createHash('sha256').update(canonicalJson({ video, live })).digest('hex')
writeFileSync(join(root, 'builtin/sources.json'), `${JSON.stringify(pack, null, 2)}\n`)
console.log(`[inject] builtin/sources.json — video ${video.length} / live ${live.length}，checksum ${pack.checksum.slice(0, 12)}…`)
