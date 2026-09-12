// 决定性探针：dump webtorrent 内部 _selections/_amInterested/_startAsDeselected，
// 回答「选片器为什么全下」——是 selection 泄漏还是 picker 违规
import fs from 'node:fs'
import WebTorrent from 'webtorrent'

const { DEFAULT_ANNOUNCE } = await import('../electron/torrent-service.js')

const client = new WebTorrent({ utp: false, dht: true, maxConns: 200 })
const t = client.add(
  'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel',
  { path: 'D:/wlsk/zplayer/apps/desktop/.tmp-select-probe2', announce: DEFAULT_ANNOUNCE, strategy: 'rarest', deselect: true },
  () => {},
)

await new Promise(r => t.once('metadata', r))
const dump = (tag) => {
  const sels = []
  for (const s of t._selections) sels.push(`${s.from}-${s.to} prio=${s.priority}${s.isStreamSelection ? ' stream' : ''}`)
  console.log(`[${tag}] startAsDeselected=${t._startAsDeselected} amInterested=${t._amInterested} selections=[${sels.join(' | ')}] pieceLen=${t.pieceLen || t.pieceLength} totalPieces=${t.pieces.length}`)
}
dump('metadata 到手')
const mp4 = t.files.find(f => f.name === 'Sintel.mp4')
console.log(`mp4 piece 范围: ${mp4._startPiece}-${mp4._endPiece} / 全 torrent 0-${t.pieces.length - 1}`)
mp4.select()
dump('select(mp4) 后')

let last = 0
const timer = setInterval(() => {
  const done = t.pieces.filter(p => p && ((p.verifyed ?? p.verified) || p._verifyed)).length
  console.log(`[+4s] speed=${(t.downloadSpeed / 1024).toFixed(0)}KB/s Δ${((t.downloaded - last) / 1024 / 1024).toFixed(1)}MB verifiedPieces≈${done}/${t.pieces.length} selections=${t._selections.length} amInterested=${t._amInterested}`)
  last = t.downloaded
  dump('tick')
}, 5000)

setTimeout(() => {
  clearInterval(timer)
  const others = t.files.filter(f => f !== mp4)
  const contaminated = others.filter(f => f.progress > 0.001)
  console.log(`\n== 结论 == mp4=${(mp4.progress * 100).toFixed(1)}%，未选 >0%: ${contaminated.length}/${others.length}`)
  client.destroy(() => {
    fs.rmSync('D:/wlsk/zplayer/apps/desktop/.tmp-select-probe2', { recursive: true, force: true })
    process.exit(0)
  })
}, 16_000)
