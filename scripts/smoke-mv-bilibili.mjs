// B 站 MV 兜底链路冒烟：searchBilibiliMvCandidates → getBilibiliMvFallback → CDN HEAD。
// 用法：npx tsx scripts/smoke-mv-bilibili.mjs [歌名] [歌手]（缺省 晴天/周杰伦）
// 直连真实 B 站 API，不注入代理；输出候选打分排序、最终 MvDetail、CDN 带/无 Referer 的
// 响应码对照（bilivideo 对无 Referer 请求返回 403 即 Referer 注入链路存在的意义）。

const [, , titleArg, artistArg] = process.argv
const title = titleArg || '晴天'
const artist = artistArg || '周杰伦'

const { setPlatformHttp } = await import('../packages/shared/src/core/http.ts')
const { searchBilibiliMvCandidates, getBilibiliMvFallback } = await import('../packages/shared/src/music/mv-bilibili.ts')

setPlatformHttp({
  client: {
    async request(opts) {
      const r = await fetch(opts.url, { method: opts.method || 'GET', headers: opts.headers })
      const text = await r.text()
      let data
      try { data = JSON.parse(text) } catch { data = { code: -1, message: `non-JSON: ${text.slice(0, 120)}` } }
      return { data, statusCode: r.status }
    },
    async get(url, o = {}) { return (await this.request({ url, ...o })).data },
    async post() { throw new Error('smoke: post not used') },
  },
})

console.log(`[smoke] 搜索候选：${artist} - ${title}`)
const cands = await searchBilibiliMvCandidates(title, artist)
for (const c of cands.slice(0, 5)) {
  console.log(`  - ${c.bvid} | ${c.title} | ${c.author} | ${c.duration}s | play=${c.play}`)
}

console.log('\n[smoke] 兜底全链路（搜索 → 选优 → view → playurl）')
const d = await getBilibiliMvFallback({ title, artist, duration: 269 })
if (!d) {
  console.log('  结果: null（兜底未命中）')
  process.exit(0)
}
console.log(`  id: ${d.id}`)
console.log(`  name: ${d.name}`)
console.log(`  artist: ${d.artist} / duration: ${d.duration}s`)
console.log(`  urls: ${Object.entries(d.urls).map(([k, u]) => `${k}P → ${u.slice(0, 80)}...`).join('\n        ')}`)

const url = Object.values(d.urls)[0]
for (const [label, headers] of [
  ['带 Referer', { Referer: 'https://www.bilibili.com', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }],
  ['无 Referer', { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }],
]) {
  const r = await fetch(url, { method: 'HEAD', headers }).catch(e => ({ status: `ERR ${e.cause?.code || e.message}` }))
  console.log(`[smoke] CDN HEAD ${label}: ${r.status}`)
}
