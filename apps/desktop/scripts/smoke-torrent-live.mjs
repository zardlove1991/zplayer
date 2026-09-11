// 一次性真网验证：裸 magnet（零 tr=，复现用户失败场景）→ 内置 tracker 兜底 + DHT 拉元数据
import WebTorrent from 'webtorrent'

// Sintel（webtorrent 官方演示种，长期有人做种）
const BARE_MAGNET = 'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel'

const { DEFAULT_ANNOUNCE } = await import('../electron/torrent-service.js')

const client = new WebTorrent({ utp: false, dht: true })
const t = client.add(BARE_MAGNET, { path: 'D:/wlsk/zplayer/apps/desktop/.tmp-torrent-smoke', announce: DEFAULT_ANNOUNCE }, () => {})

const started = Date.now()
const probe = setInterval(() => {
  const nodes = t.discovery?.dht?.nodes?.length ?? -1
  console.log(`[${Math.round((Date.now() - started) / 1000)}s] dhtNodes=${nodes} peers=${t.numPeers}`)
}, 3000)

const result = await new Promise((resolve) => {
  t.once('metadata', () => resolve('ok'))
  t.once('error', (e) => resolve(`torrent error: ${e.message}`))
  setTimeout(() => resolve(`timeout: dhtNodes=${t.discovery?.dht?.nodes?.length ?? -1} peers=${t.numPeers}`), 120_000)
})
clearInterval(probe)

if (result === 'ok') {
  console.log(`\nMETADATA OK (${Math.round((Date.now() - started) / 1000)}s): ${t.name}`)
  console.log('files:', t.files.map(f => `${f.name} (${(f.length / 1024 ** 2).toFixed(0)}MB)`).join(', '))
  console.log('announce list:', t.announce.length, '个 tracker')
} else {
  console.log('\nFAILED:', result)
}
client.destroy(() => process.exit(result === 'ok' ? 0 : 1))
