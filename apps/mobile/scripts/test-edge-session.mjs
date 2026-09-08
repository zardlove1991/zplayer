import crypto from 'node:crypto'
/**
 * Edge TTS 常驻连接可行性验证（2026-09-06 段间停顿优化前置实验）。
 *
 * 回答三个问题：
 *   实验 1（single）    ：单段基线；服务器在 turn.end 后会不会主动断开连接？
 *   实验 2（sequential）：同一连接 turn.end 后立刻发第二条 ssml —— 会话方案的核心前提
 *   实验 3（pipeline）  ：两条 ssml 预先排队连发 —— 超长段落分片 pipelining 可行性
 *
 * 用法：node apps/mobile/scripts/test-edge-session.mjs
 * 注意：连续握手可能撞每 IP 节流（见 AGENTS.md 2026-09-05），实验间已加间隔；
 *       若全 403，等 5 分钟再单跑一次。
 */
import WebSocket from 'ws'

const TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
const VERSION = '1-143.0.3650.75'
const VOICE = 'zh-CN-XiaoxiaoNeural'

function gecToken(now = Date.now()) {
  const ticks = (BigInt(Math.floor(now / 1000)) + 11644473600n) * 10000000n
  const rounded = ticks - (ticks % 3000000000n)
  return crypto.createHash('sha256').update(`${rounded}${TOKEN}`, 'utf8').digest('hex').toUpperCase()
}

function dateString() {
  const d = new Date()
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const p = n => String(n).padStart(2, '0')
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`
}

const hex = n => Array.from(crypto.randomBytes(n)).map(b => b.toString(16).padStart(2, '0')).join('')

function configMsg() {
  const body = JSON.stringify({
    context: {
      synthesis: {
        audio: {
          metadataoptions: { sentenceBoundaryEnabled: 'true', wordBoundaryEnabled: 'false' },
          outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
        },
      },
    },
  })
  return `X-Timestamp:${dateString()}Z\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${body}\r\n`
}

function ssmlMsg(text) {
  const body = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${VOICE}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${text}</prosody></voice></speak>`
  return `X-RequestId:${hex(16)}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${dateString()}Z\r\nPath:ssml\r\n\r\n${body}`
}

function run(label, mode) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const url = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TOKEN}&Sec-MS-GEC=${gecToken()}&Sec-MS-GEC-Version=${VERSION}&ConnectionId=${hex(16)}`
    const ws = new WebSocket(url, {
      headers: {
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.3650.75 Safari/537.36 Edg/143.0.3650.75`,
      },
    })
    let turns = 0
    let audioBytes = 0
    let finished = false
    const log = (...a) => console.log(`  [${label}]`, ...a)
    const finish = (note) => {
      if (finished) return
      finished = true
      log(`结束：${note}`)
      try { ws.close() } catch { /* noop */ }
      setTimeout(() => resolve({ turns, audioBytes }), 300)
    }
    ws.on('open', () => {
      log(`握手 ${Date.now() - t0}ms`)
      ws.send(configMsg())
      ws.send(ssmlMsg('第一段，流水线顺序合成测试。'))
      if (mode === 'pipeline') ws.send(ssmlMsg('第二段，预先排队测试。'))
    })
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const headerLen = data.readUInt16BE(0)
        const header = data.slice(2, 2 + headerLen).toString('utf8')
        if (header.includes('Path:audio')) audioBytes += data.length - 2 - headerLen
        return
      }
      const text = data.toString('utf8')
      if (text.includes('Path:turn.end')) {
        turns++
        log(`turn.end #${turns}，音频累计 ${audioBytes} bytes（距开连 ${Date.now() - t0}ms）`)
        if (turns === 1) {
          if (mode === 'sequential') {
            log('→ 同一连接立刻发送第二条 ssml')
            ws.send(ssmlMsg('第二段，顺序连发测试。'))
          }
          else if (mode === 'single') {
            log('→ 单段模式：观察服务器 10s 内是否主动断开')
            setTimeout(() => finish('服务器未断开'), 10000)
          }
        }
        else {
          finish(`收到 ${turns} 个 turn.end`)
        }
      }
    })
    ws.on('close', (code) => {
      log(`连接关闭 code=${code}（turns=${turns}）`)
      finish(`服务器断开 code=${code}`)
    })
    ws.on('error', (err) => {
      log(`error: ${err.message}`)
      finish('连接错误')
    })
    setTimeout(() => finish('30s 超时'), 30000)
  })
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

console.log('=== 实验 1：单段基线（服务器 turn.end 后是否断开） ===')
console.log(JSON.stringify(await run('single', 'single')))
await sleep(3000)
console.log('=== 实验 2：同连接顺序发第二条 ssml（会话方案核心前提） ===')
console.log(JSON.stringify(await run('sequential', 'sequential')))
await sleep(3000)
console.log('=== 实验 3：两条 ssml 预先排队（pipelining） ===')
console.log(JSON.stringify(await run('pipeline', 'pipeline')))
process.exit(0)
