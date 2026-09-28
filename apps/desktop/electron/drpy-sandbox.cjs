// drpy 沙箱：一个源脚本一个独立进程（spec §4 会话模型）。
// 传输双模式自动探测：
//   - Electron utilityProcess → process.parentPort（postMessage/onMessage）
//   - node child_process.fork → process.send / process.on('message')
// 协议（双向 JSON 消息）：
//   → { type: 'config', engineDir, coreDir, scriptUrl, proxy }
//   ← { type: 'ready' } | { type: 'error', error }
//   → { type: 'call', id, op, args }        op ∈ home|category|detail|search|play
//   ← { type: 'result', id, ok, data?, error? }
// 引擎返回的是 JSON 字符串（M1 实测），这里统一 parse 成对象再回传。
'use strict'

const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { installDrpyShell } = require('./drpy-shell.cjs')

// 静音本进程 console（引擎/壳子的 verbose 日志）：stdio 管道若父进程不排水，
// 写满 ~64KB OS 缓冲会卡死子进程（2026-09-28 审查 Important 3）。诊断信息
// 一律走 IPC post（result.error / ready / error），不走 stdout/stderr。
console.log = () => {}
console.info = () => {}
console.warn = () => {}
console.error = () => {}

let engine = null
let ready = false

function post(msg) {
  if (process.parentPort) {
    process.parentPort.postMessage(msg)
  } else if (typeof process.send === 'function') {
    process.send(msg)
  }
}

async function handleCall(op, args) {
  if (!ready) throw new Error('沙箱未就绪')
  const asJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v)
  switch (op) {
    case 'home':
      return asJson(engine.home())
    case 'category':
      return asJson(engine.category(String(args.tid ?? ''), parseInt(args.pg, 10) || 1, !!args.filter, args.extend || ''))
    case 'detail':
      return asJson(engine.detail(String(args.ids ?? '')))
    case 'search':
      return asJson(engine.search(String(args.wd ?? ''), false, parseInt(args.pg, 10) || 1))
    case 'play': {
      const out = asJson(engine.play(String(args.flag ?? ''), String(args.play ?? ''), args.flags || ''))
      // 引擎 play 返回 { url, header } 形态；url 可能是 ['flag','url'] 数组（adapter 已兼容）
      return out
    }
    default:
      throw new Error(`未知 op: ${op}`)
  }
}

async function handleConfig(cfg) {
  await installDrpyShell({ coreDir: cfg.coreDir, proxy: cfg.proxy || '', log: (m) => console.error(m) })
  const engineFile = cfg.engineFile || 'drpy2.min.js'
  const mod = await import(pathToFileURL(path.join(cfg.engineDir, engineFile)))
  engine = mod.default
  if (!engine || typeof engine.init !== 'function') {
    throw new Error(`引擎导出异常：${Object.keys(engine || {}).join(',')}`)
  }
  engine.init(cfg.scriptUrl)
  ready = true
  post({ type: 'ready' })
}

// 传输分派
if (process.parentPort) {
  process.parentPort.on('message', (e) => {
    const msg = e.data
    if (msg && msg.type === 'config') {
      handleConfig(msg).catch((err) => post({ type: 'error', error: err.message }))
    } else if (msg && msg.type === 'call') {
      handleCall(msg.op, msg.args || {})
        .then((data) => post({ type: 'result', id: msg.id, ok: true, data }))
        .catch((err) => post({ type: 'result', id: msg.id, ok: false, error: err.message }))
    }
  })
} else if (typeof process.send === 'function') {
  process.on('message', (msg) => {
    if (msg && msg.type === 'config') {
      handleConfig(msg).catch((err) => post({ type: 'error', error: err.message }))
    } else if (msg && msg.type === 'call') {
      handleCall(msg.op, msg.args || {})
        .then((data) => post({ type: 'result', id: msg.id, ok: true, data }))
        .catch((err) => post({ type: 'result', id: msg.id, ok: false, error: err.message }))
    }
  })
} else {
  console.error('[drpy-sandbox] 无可用传输（需要 utilityProcess 或 fork）')
  process.exit(1)
}
