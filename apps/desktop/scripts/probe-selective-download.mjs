// 一次性探针：元数据到手后 deselect 全部 → 只 select 一个文件，观察其余文件是否仍在下载
// （复现用户「只选一个却全下载」的路径，验证 file.deselect() 是否真正挡住 piece 拉取）
import fs from 'node:fs'
import WebTorrent from 'webtorrent'

const { DEFAULT_ANNOUNCE } = await import('../electron/torrent-service.js')

const client = new WebTorrent({ utp: false, dht: true, maxConns: 200 })
const t = client.add(
  'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel',
  { path: 'D:/wlsk/zplayer/apps/desktop/.tmp-select-probe', announce: DEFAULT_ANNOUNCE, strategy: 'rarest', deselect: true },
  () => {},
)

await new Promise(r => t.once('metadata', r))
console.log('== 元数据到手（deselect:true 构造，无默认全选），只 select Sintel.mp4 ==')
const mp4 = t.files.find(f => f.name === 'Sintel.mp4')
mp4.select()
console.log('文件数:', t.files.length, 'selected:', mp4.path)

let lastTotal = 0
const timer = setInterval(() => {
  const rows = t.files.map(f => `${f.name} ${(f.progress * 100).toFixed(0)}%`)
  console.log(`[+${Math.round((Date.now() - t._onMetadataTs ?? Date.now()) / 0)}] speed=${(t.downloadSpeed / 1024).toFixed(0)}KB/s downloaded=${(t.downloaded / 1024 / 1024).toFixed(1)}MB Δ${((t.downloaded - lastTotal) / 1024 / 1024).toFixed(1)}MB`)
  lastTotal = t.downloaded
  console.log('  ', rows.join(' | '))
}, 4000)

setTimeout(() => {
  clearInterval(timer)
  const others = t.files.filter(f => f !== mp4)
  const contaminated = others.filter(f => f.progress > 0.001)
  console.log(`\n== 结论 ==`)
  console.log(`mp4 进度: ${(mp4.progress * 100).toFixed(1)}%`)
  console.log(`未选文件中 >0% 的: ${contaminated.length}/${others.length}${contaminated.length ? ' → ' + contaminated.map(f => `${f.name} ${(f.progress * 100).toFixed(1)}%`).join(', ') : '（干净，deselect 生效）'}`)
  client.destroy(() => {
    fs.rmSync('D:/wlsk/zplayer/apps/desktop/.tmp-select-probe', { recursive: true, force: true })
    process.exit(0)
  })
}, 30_000)
