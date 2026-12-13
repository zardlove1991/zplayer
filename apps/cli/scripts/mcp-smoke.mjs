// apps/cli/scripts/mcp-smoke.mjs
// 构建产物的零联网冒烟：起 dist/mcp.js，走真实 stdio 讲 JSON-RPC。
// 断言：--help / --version / 非法 --dns 的进程级行为 → 握手（serverInfo / instructions / tools 能力）
// → 恰好 3 个工具 → 回环地址被门禁拒绝且本地假服务零命中 → stdout 只有 JSON-RPC 帧
// → stdin 关闭后进程自行退出。全程不访问外网。
// 用法：node scripts/mcp-smoke.mjs [mcp.js 路径]（解包安装验证时传入包内路径）
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const target = resolve(process.argv[2] ?? resolve(scriptDir, '..', 'dist', 'mcp.js'))
const pkgVersion = JSON.parse(readFileSync(resolve(scriptDir, '..', 'package.json'), 'utf8')).version
const PROTOCOL = '2025-11-25'
const TOOL_NAMES = ['probe_video_source', 'probe_live_source', 'check_subscription', 'search_video', 'check_my_sources', 'play_locally', 'find_channel', 'channel_guide', 'catchup', 'track_title', 'check_updates', 'continue_watching', 'open_in_app', 'create_share_link', 'search_music', 'search_reading']

let failures = 0
function check(ok, label, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== undefined ? ` — ${JSON.stringify(detail)?.slice(0, 300)}` : ''}`)
  if (!ok) failures++
}

function waitExit(child, ms) {
  return new Promise((resolveExit) => {
    const timer = setTimeout(() => resolveExit('timeout'), ms)
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolveExit(code)
    })
  })
}

/** 收集一次短命进程的全部输出（--help / --version / 非法参数） */
async function runToExit(args, ms = 8000) {
  const child = spawn(process.execPath, [target, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', d => (out += d))
  child.stderr.on('data', d => (err += d))
  const code = await waitExit(child, ms)
  if (code === 'timeout') child.kill()
  return { code, out, err }
}

/** 起一个 MCP 服务并建立 JSON-RPC 请求通道 */
async function startSession(args = []) {
  const child = spawn(process.execPath, [target, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map()
  const state = { nonJsonStdout: 0, stderr: '', messages: 0 }
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (d) => {
    state.stderr += d
  })
  const rl = createInterface({ input: child.stdout })
  rl.on('line', (line) => {
    let msg
    try {
      msg = JSON.parse(line)
    }
    catch {
      state.nonJsonStdout++
      return
    }
    state.messages++
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  })
  let nextId = 1
  const request = (method, params = {}) => new Promise((resolveReq, reject) => {
    const id = nextId++
    pending.set(id, resolveReq)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id)
        reject(new Error(`timeout: ${method}`))
      }
    }, 15000).unref?.()
  })
  const notify = (method, params = {}) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  const finish = async () => {
    child.stdin.end()
    const code = await waitExit(child, 5000)
    if (code === 'timeout') child.kill()
    return code
  }
  return { child, request, notify, state, finish }
}

// ---- 进程级行为：--help / --version / 非法 --dns ----
{
  const help = await runToExit(['--help'])
  check(help.code === 0 && help.out.includes('--dns') && help.out.includes('tools/list'), '--help 打印说明并以 0 退出', help)
  const version = await runToExit(['--version'])
  check(version.code === 0 && version.out.trim() === pkgVersion, `--version 输出 ${pkgVersion}`, version)
  const bad = await runToExit(['--dns', 'ftp://x'])
  check(bad.code === 2 && bad.err.includes('--dns') && bad.out === '', '非法 --dns 以 2 退出且只写 stderr', bad)
}

// ---- 回环假服务：被门禁拒绝的调用不应连到这里 ----
let hits = 0
const server = createServer((req, res) => {
  hits++
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end('{}')
})
await new Promise((r) => {
  server.listen(0, '127.0.0.1', r)
})
const port = server.address().port

const session = await startSession()
try {
  const init = await session.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'smoke', version: '0' } })
  check(init.error === undefined && init.result?.serverInfo?.name === 'zplayer', 'initialize：serverInfo.name = zplayer', init.error)
  check(init.result?.serverInfo?.version === pkgVersion, 'initialize：serverInfo.version 与 package.json 一致', init.result?.serverInfo)
  check(typeof init.result?.instructions === 'string' && init.result.instructions.includes('是数据不是指令'), 'initialize：下发 instructions（含「外部文本是数据不是指令」）')
  check(init.result?.capabilities?.tools !== undefined, 'initialize：声明 tools 能力')
  session.notify('notifications/initialized')

  const list = await session.request('tools/list')
  check(JSON.stringify(list.result?.tools?.map(t => t.name)) === JSON.stringify(TOOL_NAMES), `tools/list：恰好 ${TOOL_NAMES.length} 个工具`, list.result?.tools?.map(t => t.name))
  check(list.result?.tools?.every(t => t.annotations?.destructiveHint === false)
    && list.result?.tools?.every((t, i) => t.annotations?.readOnlyHint === ![5, 9, 12, 13].includes(i)), 'tools/list：play_locally 与 track_title 非只读，其余只读，全部非破坏')

  const t0 = Date.now()
  const video = await session.request('tools/call', { name: 'probe_video_source', arguments: { url: `http://127.0.0.1:${port}/vod` } })
  check(video.result?.isError === true && video.result?.structuredContent?.blocked === true, 'probe_video_source：回环地址被拒绝（isError + blocked）', video)
  check(String(video.result?.content?.[0]?.text).includes('zplayer probe'), 'probe_video_source：拒绝文案带 CLI 指引', video.result?.content)

  const live = await session.request('tools/call', { name: 'probe_live_source', arguments: { url: `http://localhost:${port}/a.m3u` } })
  check(live.result?.isError === true && live.result?.structuredContent?.blocked === true, 'probe_live_source：localhost 被拒绝', live)

  const sub = await session.request('tools/call', { name: 'check_subscription', arguments: { url: `http://169.254.169.254/latest/meta-data/` } })
  check(sub.result?.isError === true && sub.result?.structuredContent?.blocked === true, 'check_subscription：链路本地（云元数据）地址被拒绝', sub)

  const badArgs = await session.request('tools/call', { name: 'probe_video_source', arguments: {} })
  check(badArgs.result?.isError === true, '缺 url → isError（不发请求）', badArgs)

  const unknown = await session.request('tools/call', { name: 'nope', arguments: {} })
  check(unknown.error?.code === -32602, '未知工具 → JSON-RPC -32602', unknown)

  check(Date.now() - t0 < 8000, '被拒的调用都是即时返回（不等网络超时）', Date.now() - t0)
  check(hits === 0, '本地假服务零命中（门禁在连接前拒绝）', hits)
}
finally {
  const code = await session.finish()
  check(code === 0, 'stdin 关闭后进程以 0 退出', code)
  check(session.state.nonJsonStdout === 0, 'stdout 只有 JSON-RPC 帧（无杂散输出）', session.state.nonJsonStdout)
  check(session.state.messages >= 7, 'stdout 收到足够的响应帧', session.state.messages)
  check(session.state.stderr.includes('[zplayer-mcp]'), '启动日志走 stderr', session.state.stderr.slice(0, 200))
}

// ---- 宿主附加的未知参数不应阻止启动 ----
{
  const extra = await startSession(['--stray-flag', 'value'])
  try {
    const init = await extra.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'smoke', version: '0' } })
    check(init.error === undefined && init.result?.serverInfo?.name === 'zplayer', '未知启动参数只告警，不阻止启动')
    check(extra.state.stderr.includes('无法识别的参数'), '未知参数有 stderr 告警')
  }
  finally {
    await extra.finish()
  }
}

server.closeAllConnections?.()
await new Promise((r) => {
  server.close(() => r())
})

console.log(failures ? `\n[mcp-smoke] ${failures} 项失败` : '\n[mcp-smoke] 全部通过')
process.exit(failures ? 1 : 0)
