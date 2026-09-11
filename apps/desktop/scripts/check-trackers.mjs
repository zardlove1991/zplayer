// 一次性诊断脚本：验证候选公共 BT tracker 当前是否可达（HTTP announce + UDP connect 握手）
import dgram from 'node:dgram'

const UDP_TRACKERS = [
  ['udp://tracker.opentrackr.org:1337/announce', 'tracker.opentrackr.org', 1337],
  ['udp://open.demonii.com:1337/announce', 'open.demonii.com', 1337],
  ['udp://open.stealth.si:80/announce', 'open.stealth.si', 80],
  ['udp://tracker.torrent.eu.org:451/announce', 'tracker.torrent.eu.org', 451],
  ['udp://exodus.desync.com:6969/announce', 'exodus.desync.com', 6969],
  ['udp://tracker.tiny-vps.com:6969/announce', 'tracker.tiny-vps.com', 6969],
  ['udp://tracker.dler.org:6969/announce', 'tracker.dler.org', 6969],
]

const HTTP_TRACKERS = [
  'http://tracker.opentrackr.org:1337/announce',
  'http://open.acgnxtracker.com:80/announce',
  'http://tracker.bt4g.com:2095/announce',
]

function udpConnect(host, port, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4')
    const txId = (Math.random() * 0xffffffff) >>> 0
    const req = Buffer.alloc(16)
    req.writeBigUInt64BE(0x41727101980n, 0) // magic constant
    req.writeUInt32BE(0, 8) // action = connect
    req.writeUInt32BE(txId, 12)
    let done = false
    const finish = (r) => { if (!done) { done = true; socket.close(); resolve(r) } }
    const timer = setTimeout(() => finish('timeout'), timeoutMs)
    socket.on('message', (msg) => {
      clearTimeout(timer)
      if (msg.length >= 16 && msg.readUInt32BE(4) === txId && msg.readUInt32BE(0) !== 3) {
        finish(`connect ok (conn_id 已发)`); return
      }
      if (msg.length >= 8 && msg.readUInt32BE(0) === 3) {
        finish(`error packet: ${msg.toString('utf8', 8).trim()}`); return
      }
      finish('malformed reply')
    })
    socket.on('error', (e) => { clearTimeout(timer); finish(`socket err: ${e.message}`) })
    socket.send(req, port, host, (e) => { if (e) { clearTimeout(timer); finish(`send err: ${e.message}`) } })
  })
}

async function httpAnnounce(url) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 8000)
  try {
    const res = await fetch(`${url}?info_hash=${encodeURIComponent('01234567890123456789')}&peer_id=${encodeURIComponent('-qB0000-000000000000')}&port=6881&uploaded=0&downloaded=0&left=0&compact=1&event=started`, { signal: ctrl.signal })
    const body = await res.text()
    return `HTTP ${res.status} (${body.length}B body)`
  } catch (e) {
    return `fail: ${e.name === 'AbortError' ? 'timeout' : e.message}`
  } finally { clearTimeout(t) }
}

console.log('== UDP connect 握手 ==')
for (const [uri, host, port] of UDP_TRACKERS) console.log(uri, '->', await udpConnect(host, port))
console.log('== HTTP announce ==')
for (const url of HTTP_TRACKERS) console.log(url, '->', await httpAnnounce(url))
