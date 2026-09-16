// 复现「网易云返回了 brs 但 URL 是死链」场景：
// getArtistMvs 拿到《我不难过》的 mvId → getMvDetail 看网易云给的直链 →
// HEAD 实测这些直链是否真的可播（403/410 = 死链，但 getMvDetail 判定"成功"，
// MvPlayerModal 的兜底永远不会触发 —— 这就是用户说的"没走到B站"）。
const { setPlatformHttp } = await import('../packages/shared/src/core/http.ts')
const { NeteaseAdapter } = await import('../packages/shared/src/music/adapters/netease.ts')

setPlatformHttp({
  client: {
    async request(opts) {
      const r = await fetch(opts.url, {
        method: opts.method || 'GET',
        headers: opts.headers,
        body: typeof opts.data === 'string' ? opts.data : undefined,
      })
      const text = await r.text()
      let data
      try { data = JSON.parse(text) } catch { data = text }
      return { data, statusCode: r.status }
    },
    async get(url, o = {}) { return (await this.request({ url, ...o })).data },
    async post(url, data, o = {}) { return (await this.request({ url, data, ...o })).data },
  },
})

// 孙燕姿 netease artistId = 9272（工厂依赖 Pinia 启用集，纯 Node 直实例化）
const adapter = new NeteaseAdapter()

// 歌曲《我不难过》的 mvId 来自歌曲响应（用户走的是歌曲行「看 MV」入口）
const songs = await adapter.search('我不难过 孙燕姿')
const song = songs.find(s => (s.title || '').includes('我不难过')) || songs[0]
console.log('歌曲:', song ? `${song.id} ${song.title} / mvId=${song.mvId}` : '未找到')
const mvId = song?.mvId
if (!mvId || mvId === '0') {
  console.log('该歌曲无 mvId，退出')
  process.exit(0)
}

console.log(`\ngetMvDetail(${mvId}):`)
const d = await adapter.getMvDetail?.(String(mvId))
if (!d || !Object.keys(d.urls || {}).length) {
  console.log('  结果: 空（这才会触发现有兜底）', JSON.stringify(d)?.slice(0, 120))
  process.exit(0)
}
console.log('  name:', d.name)
console.log('  urls keys:', Object.keys(d.urls))
for (const [q, u] of Object.entries(d.urls)) {
  const r = await fetch(u, { method: 'HEAD', headers: { Referer: 'https://music.163.com', 'User-Agent': 'Mozilla/5.0' } }).catch(e => ({ status: 'ERR ' + (e.cause?.code || e.message) }))
  console.log(`  ${q}P HEAD → ${r.status} ${u.slice(0, 80)}...`)
}
