// apps/desktop/scripts/spike-torrent.mjs
// 磁力/种子播放 spike（设计 §2.9 步骤 0），全封闭无外部网络依赖：
// 自造 2MB 文件 → create-torrent 造种 → 本机 webseed 服务器（支持 Range）→
// WebTorrent 客户端经 webseed 拉数据 → 流服务验证 Host 限制/206/流 URL 形态。
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import WebTorrent from 'webtorrent'
import createTorrent from 'create-torrent'

const results = {}
const fail = (msg) => {
  results.verdict = `FAIL: ${msg}`
  console.log(JSON.stringify(results, null, 2))
  process.exit(1)
}
const timeout = setTimeout(() => fail('90s 未完成（数据源不通或进度卡死）'), 90_000)

// 1. 源文件
const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zplayer-spike-src-'))
const srcFile = path.join(srcDir, 'sample-video.mp4')
fs.writeFileSync(srcFile, Buffer.alloc(2 * 1024 * 1024, 7))
const torrentBuf = await new Promise((resolve, reject) => {
  createTorrent(srcFile, (err, torrentBuffer) => (err ? reject(err) : resolve(torrentBuffer)))
})

// 2. webseed 服务器（支持 Range）
const wsServer = http.createServer((req, res) => {
  const stat = fs.statSync(srcFile)
  const range = req.headers.range
  if (range) {
    const m = range.match(/bytes=(\d+)-(\d*)/)
    const start = Number(m[1])
    const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1,
    })
    fs.createReadStream(srcFile, { start, end }).pipe(res)
  } else {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': stat.size })
    fs.createReadStream(srcFile).pipe(res)
  }
})
await new Promise(r => wsServer.listen(0, '127.0.0.1', r))
const wsPort = wsServer.address().port
const webseedUrl = `http://127.0.0.1:${wsPort}/sample-video.mp4`
results.webseedUrl = webseedUrl

// 3. WebTorrent 客户端 + 流服务
const client = new WebTorrent({ utp: false, dht: false, tracker: false }) // 纯 webseed，零外部依赖
const server = client.createServer({ hostname: '127.0.0.1' })
const serverPort = await new Promise((resolve, reject) => {
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  setTimeout(() => reject(new Error('listen 超时')), 15_000)
})
results.serverPort = serverPort

// Q2：伪造 Host 头应被拒
const hostSpoof = await new Promise((resolve) => {
  const evil = http.request(
    { host: '127.0.0.1', port: serverPort, path: '/webtorrent/x/y', headers: { host: 'evil.example.com' } },
    (res) => resolve(`未拒绝！status=${res.statusCode}`),
  )
  evil.on('error', e => resolve(`已拒绝：${e.message}`))
  evil.end()
})
results.hostSpoof = hostSpoof

// 4. 下载端（干净目录）
const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zplayer-spike-dl-'))
const torrent = await new Promise((resolve, reject) => {
  client.add(torrentBuf, { path: dlDir }, resolve)
  setTimeout(() => reject(new Error('add 超时')), 30_000)
})
torrent.addWebSeed(webseedUrl)
results.infoHash = torrent.infoHash
results.files = torrent.files.map(f => ({ name: f.name, length: f.length }))
const file = torrent.files[0]

// 5. 等数据到位（webseed 拉取）
await new Promise((resolve, reject) => {
  const timer = setInterval(() => {
    if (torrent.progress >= 1 || torrent.done) { clearInterval(timer); resolve() }
  }, 300)
  torrent.once('done', () => { clearInterval(timer); resolve() })
  setTimeout(() => { clearInterval(timer); reject(new Error('90s 内未拉到数据（webseed 不通）')) }, 85_000)
})
results.downloadDone = true

// Q3/Q4：流服务 Range 请求
const origin = `http://127.0.0.1:${serverPort}`
const streamUrl = `${origin}/webtorrent/${torrent.infoHash}/${encodeURIComponent(file.path)}`
const res = await fetch(streamUrl, { headers: { Range: 'bytes=0-1023' } })
results.rangeStatus = res.status // 期望 206
results.contentRange = res.headers.get('content-range')
const buf = Buffer.from(await res.arrayBuffer())
results.rangeBytes = buf.length
const full = await fetch(streamUrl)
results.fullStatus = full.status
full.body?.cancel?.()

clearTimeout(timeout)
const pass = results.hostSpoof.includes('已拒绝') && results.rangeStatus === 206 && results.rangeBytes === 1024
results.verdict = pass ? 'PASS —— 四问全部通过' : `部分未过：${JSON.stringify(results)}`
console.log(JSON.stringify(results, null, 2))
client.destroy(() => {
  wsServer.close()
  process.exit(pass ? 0 : 1)
})
