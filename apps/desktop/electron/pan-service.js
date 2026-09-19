// ========== 内置网盘搜索服务（pansou 子进程管理，Electron 主进程） ==========
// 把 pansou（https://github.com/fish2018/pansou，MIT）的静态二进制打进安装包，
// 首次使用网盘搜索时按需拉起子进程，实现零配置开箱即用。服务地址固定探测
// 127.0.0.1:28888-28909，渲染层通过 zplayer:pan:ensure 拿到可用地址后写进 pan store。
//
// 孤儿进程收养：Windows 上父进程崩溃不会带走子进程，下次 ensure 时先探测候选端口
// 上是否已有健康响应的 pansou（/api/health 200），有则直接复用，避免残留 + 重复拉起。
//
// 二进制解析：打包态 resources/pansou/<name>（electron-builder extraResources），
// dev 态 apps/desktop/resources/pansou/<name>。二进制不入 git，用
// scripts/build-pansou.mjs（Docker 交叉编译，GOPROXY 走 goproxy.cn）生成。
//
// 安全说明：用 execFile 起子进程（无 shell 语义的 API，参数数组直传），不存在命令
// 拼接；二进制路径来自固定候选表（process.resourcesPath / __dirname），端口取自
// 模块内常量端口窗口的整数探测并做范围校验，均无用户输入参与。
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import net from 'net'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'node:url'
import { app } from 'electron'

// 只读系统命令的 Promise 化调用（固定二进制 + 参数列表，无 shell；netstat/lsof 查端口归属用）
const execFileP = promisify(execFile)

// 本模块是 ESM：无 CJS 的 __dirname，需从 import.meta.url 推导（同 main.js 做法）
const __dirname = path.dirname(fileURLToPath(import.meta.url))

// 候选端口窗口：28888 起连探 22 个，避开常用服务端口
const PORT_BASE = 28888
const PORT_SPAN = 22
const PORT_MAX = 65535
const START_TIMEOUT = 15_000
const HEALTH_INTERVAL = 300

// pansou 无命令行参数，全部配置走环境变量（插件列表与本仓库验证过的聚合源一致）
const PANSOU_ARGS = Object.freeze([])
const PANSOU_PLUGINS = 'labi,zhizhen,shandian,duoduo,muou,wanou,pansearch,hunhepan,jikepan,miaosou'

let child = null
let childPort = 0
let adopted = false // 当前服务是收养的孤儿实例（无子进程句柄，重启需按端口杀）
let pendingEnsure = null

function binaryName() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64'
  if (process.platform === 'win32') return `pansou-windows-${arch}.exe`
  if (process.platform === 'darwin') return `pansou-darwin-${arch}`
  return `pansou-linux-${arch}`
}

/** 解析内置二进制路径；找不到返回 null（未构建 / 未随包分发） */
function resolvePanBinary() {
  const name = binaryName()
  const baseDirs = [
    // 打包态：electron-builder extraResources → <resources>/pansou/<name>
    process.resourcesPath ? path.join(process.resourcesPath, 'pansou') : '',
    // dev 态：apps/desktop/electron/pan-service.js → ../resources/pansou/<name>
    path.join(__dirname, '..', 'resources', 'pansou'),
  ]
  for (const dir of baseDirs) {
    if (!dir) continue
    const candidate = path.join(dir, name)
    try {
      if (fs.existsSync(candidate)) return candidate
    }
    catch { /* resourcesPath 不可访问等场景，跳过 */ }
  }
  return null
}

/** 探测端口是否可绑定（空闲） */
function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, '127.0.0.1')
  })
}

/** GET /api/health 是否 2xx（孤儿收养与启动就绪共用） */
async function isPanHealthy(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) })
    return res.ok
  }
  catch {
    return false
  }
}

async function pickPort({ requireFree }) {
  for (let offset = 0; offset < PORT_SPAN; offset++) {
    const port = PORT_BASE + offset
    const free = await isPortFree(port)
    if (requireFree && free) return port
    if (!requireFree && !free && await isPanHealthy(port)) return port // 孤儿收养
  }
  return 0
}

function isSafePort(port) {
  return Number.isInteger(port) && port >= PORT_BASE && port <= Math.min(PORT_BASE + PORT_SPAN - 1, PORT_MAX)
}

function startPanProcess(port) {
  // 防御性校验：端口必须是本模块端口窗口内的整数；二进制必须是固定候选表里存在的文件
  if (!isSafePort(port)) return { ok: false, error: '内部错误：端口超出候选窗口' }
  const bin = resolvePanBinary()
  if (!bin) {
    return { ok: false, error: '未找到内置 pansou 二进制（需先运行 scripts/build-pansou.mjs 构建，或改用手动配置服务地址）' }
  }
  const cacheDir = path.join(app.getPath('userData'), 'pansou-cache')
  try { fs.mkdirSync(cacheDir, { recursive: true }) } catch { /* pansou 自建也不影响 */ }

  const env = Object.assign({}, process.env, {
    PORT: `${port}`,
    AUTH_ENABLED: 'false', // 本地内置服务不做鉴权（仅本机使用场景）；远端自建才需要 AUTH_USERS
    ENABLED_PLUGINS: PANSOU_PLUGINS,
    CACHE_PATH: cacheDir,
    GIN_MODE: 'release',
  })
  // execFile：无 shell 语义（不存在字符串拼命令），参数数组直传，返回长驻进程句柄
  const proc = execFile(bin, PANSOU_ARGS, { shell: false, windowsHide: true, stdio: 'ignore', env })
  // exit 归属校验：restart 竞态下旧进程迟到的 exit 不能清掉新实例的状态
  proc.on('exit', () => {
    if (child === proc) {
      child = null
      childPort = 0
      adopted = false
    }
  })
  child = proc
  return { ok: true }
}

async function waitHealthy(port, timeout = START_TIMEOUT) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await isPanHealthy(port)) return true
    await new Promise(r => setTimeout(r, HEALTH_INTERVAL))
  }
  return false
}

/**
 * 确保内置服务可用，返回 { ok, url?, error?, adopted? }。
 * 顺序：已健康 → 直接返回；候选端口有孤儿 → 收养；否则拉起新实例并等健康。
 * 并发调用共用同一个 pending Promise，不会重复拉起。
 */
async function ensurePanService() {
  if (childPort && await isPanHealthy(childPort)) {
    return { ok: true, url: `http://127.0.0.1:${childPort}` }
  }
  if (pendingEnsure) return pendingEnsure
  pendingEnsure = (async () => {
    try {
      // 1) 孤儿收养：端口被占但响应健康 → 视为我们的内置服务（上次未清理干净的）
      const adopt = await pickPort({ requireFree: false })
      if (adopt) {
        childPort = adopt
        adopted = true // 无子进程句柄：stop 不了，重启需按端口杀
        child = null // 非本进程管理的子进程，exit 监听不挂
        return { ok: true, url: `http://127.0.0.1:${adopt}`, adopted: true }
      }
      // 2) 拉起新实例
      const port = await pickPort({ requireFree: true })
      if (!port) return { ok: false, error: `端口 ${PORT_BASE}-${PORT_BASE + PORT_SPAN - 1} 均被占用，无法启动内置网盘搜索服务` }
      const started = startPanProcess(port)
      if (!started.ok) return started
      childPort = port // 启动成功才置状态，避免异常路径残留
      if (!await waitHealthy(port)) {
        stopPanService()
        return { ok: false, error: '内置网盘搜索服务启动超时（15s），请重试或改用手动配置服务地址' }
      }
      return { ok: true, url: `http://127.0.0.1:${port}` }
    }
    catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '内置网盘搜索服务启动失败' }
    }
    finally {
      pendingEnsure = null
    }
  })()
  return pendingEnsure
}

/**
 * 按端口找到监听进程 PID 并终止（仅用于收养实例的重启——无子进程句柄时的唯一手段）。
 * 固定系统工具 + 参数列表（无 shell）；端口只可能是本模块常量窗口内的整数。
 * 仅在已确认该端口响应 pansou /api/health 之后调用，避免误杀无关进程。
 */
async function killPortOwner(port) {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileP('netstat', ['-ano', '-p', 'tcp'])
      const pids = new Set()
      for (const line of stdout.split('\n')) {
        const cols = line.trim().split(/\s+/)
        // 形如：TCP  127.0.0.1:28888  0.0.0.0:0  LISTENING  <pid>
        if (cols.length >= 5 && cols[3] === 'LISTENING' && cols[1] && cols[1].endsWith(`:${port}`)) {
          const pid = Number(cols[4])
          if (Number.isInteger(pid) && pid > 0) pids.add(pid)
        }
      }
      for (const pid of pids) {
        try { process.kill(pid) } catch { /* 已退出 / 无权限 */ }
      }
      return pids.size > 0
    }
    // mac/linux：lsof -ti tcp:<port> 直接输出 PID 列表
    const { stdout } = await execFileP('lsof', ['-ti', `tcp:${port}`])
    const pids = stdout.split('\n').map(l => Number(l.trim())).filter(Number.isInteger)
    for (const pid of pids) {
      try { process.kill(pid) } catch { /* 已退出 / 无权限 */ }
    }
    return pids.length > 0
  }
  catch {
    return false // 端口已无人监听 / 工具不可用，交由上层健康轮询判断
  }
}

async function waitPortGone(port, timeout = 3000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (!await isPanHealthy(port)) return true
    await new Promise(r => setTimeout(r, HEALTH_INTERVAL))
  }
  return false
}

/**
 * 重启 = stop（含按端口杀收养实例）→ 等旧实例真正不健康 → ensure。
 * 渲染层/IPC 只调这一个入口，避免「kill 异步未完成又被 ensure 收养旧进程」的竞态。
 */
async function restartPanService() {
  const deadPort = childPort
  stopPanService()
  if (deadPort && !child && await isPanHealthy(deadPort)) {
    // 旧实例还活着（收养实例无句柄 / kill 尚未生效）：按端口补刀。
    // 该端口仅在健康探测通过（确认是 pansou）后才会被收养，不会误杀无关进程。
    await killPortOwner(deadPort)
  }
  if (deadPort) await waitPortGone(deadPort)
  return ensurePanService()
}

function stopPanService() {
  if (child) {
    try { child.kill() } catch { /* 已退出 */ }
    child = null
  }
  childPort = 0
  adopted = false
}

function getPanServiceInfo() {
  return { running: !!childPort, url: childPort ? `http://127.0.0.1:${childPort}` : '' }
}

export { ensurePanService, restartPanService, stopPanService, getPanServiceInfo, resolvePanBinary }
