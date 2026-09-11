// 一次性基准：生产同款配置（maxConns 200 / rarest / 内置 tracker / UPnP 默认开）真网下载
// Sintel 45s，量化客户端在健康 swarm 下的速度上限——区分「客户端慢」vs「用户种子的 swarm 薄」
import fs from 'node:fs'
import WebTorrent from 'webtorrent'

const { DEFAULT_ANNOUNCE } = await import('../electron/torrent-service.js')

const client = new WebTorrent({ utp: false, dht: true, maxConns: 200 })
const t = client.add(
  'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel',
  { path: 'D:/wlsk/zplayer/apps/desktop/.tmp-torrent-bench', announce: DEFAULT_ANNOUNCE, strategy: 'rarest' },
  () => {},
)

const samples = []
const started = Date.now()
const timer = setInterval(() => {
  const sec = Math.round((Date.now() - started) / 1000)
  samples.push(t.downloadSpeed)
  console.log(`[${sec}s] speed=${(t.downloadSpeed / 1024).toFixed(0)} KB/s peers=${t.numPeers} downloaded=${(t.downloaded / 1024 / 1024).toFixed(1)}MB`)
}, 3000)

setTimeout(() => {
  clearInterval(timer)
  // 去掉冷启动前 9s（DHT bootstrap + announce 期），取稳定窗口均值与峰值
  const stable = samples.slice(3)
  const avg = stable.length ? stable.reduce((a, b) => a + b, 0) / stable.length : 0
  const peak = stable.length ? Math.max(...stable) : 0
  console.log(`\n== 基准结果 ==`)
  console.log(`稳定窗口均值: ${(avg / 1024).toFixed(0)} KB/s`)
  console.log(`峰值: ${(peak / 1024).toFixed(0)} KB/s`)
  console.log(`45s 共下载: ${(t.downloaded / 1024 / 1024).toFixed(1)} MB, peer 峰值: ${t.numPeers}`)
  client.destroy(() => {
    fs.rmSync('D:/wlsk/zplayer/apps/desktop/.tmp-torrent-bench', { recursive: true, force: true })
    process.exit(0)
  })
}, 45_000)
