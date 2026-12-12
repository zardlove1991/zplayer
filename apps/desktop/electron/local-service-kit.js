// ========== 本地服务骨架套件（N5 收编，2026-10-25） ==========
// 六个本地 HTTP/子进程服务共用的生命周期骨架：端口窗口账本、探测/试绑、并发去重、
// 串行化、close 三态。**收形状不收时序**——孤儿收养、健康轮询、exit 归属校验、按端口
// 补刀等历轮修复密集区的语义仍归各服务自己（见 pan-service / drpy-gateway）。
//
// 纯 node 零 electron 依赖，可直测。扩展服务（extension-bridge）尚未采用本套件
// （在途开发），其端口窗口先登记进账本占位，等落地后回补。
import net from 'node:net'

/**
 * 本地服务端口窗口账本（唯一事实源）：新增本地服务在这里领一段，并保证各段不重叠
 * （integrity 测试锁死）。改窗口 = 改这里 + 同步各服务注释，不再散落 6 个文件头。
 */
export const LOCAL_SERVICE_PORTS = Object.freeze({
  pan: { start: 28888, end: 28909 }, // pansou 子进程（网盘搜索）
  drpy: { start: 28910, end: 28929 }, // drpy 本地引擎网关（in-process）
  assistantBridge: { start: 28930, end: 28949 }, // MCP 桌面助手接口（127.0.0.1 + token）
  localMedia: { start: 29010, end: 29029 }, // 本地媒体文件服务（in-process）
  webdav: { start: 29030, end: 29049 }, // WebDAV 流代理（in-process）
  share: { start: 29050, end: 29069 }, // 局域网扫码分享（in-process，绑 0.0.0.0）
  extBridge: { start: 29070, end: 29089 }, // 浏览器插件源桥（在途，未采用本套件）
  driveMedia: { start: 29090, end: 29109 }, // 网盘媒体代理（cookie 注入 + m3u8 重写，in-process）
})

/** 探测端口是否可绑定（空闲）。pan-service 的 pickPort 预检 / 收养探测用。 */
export function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, host)
  })
}

/**
 * 端口窗口内逐个**试绑并保留**第一个成功的 server（in-process 服务的拉起扫描）。
 * 每个候选用 createServer() 现造新实例——listen 失败（被占/竞态）的 server 对象已废，
 * 不能复用（drpy-gateway 2026-09-29 审查 Important 1 的语义：绑定失败保持调用方状态
 * 不变，由 null 返回值表达）。preferred 命中窗口时排在最前（drpy 持久化端口优先）。
 * 全部失败返回 null。
 */
export async function bindFirstFree({ createServer, window, host = '127.0.0.1', preferred = 0 }) {
  const order = []
  if (preferred >= window.start && preferred <= window.end) order.push(preferred)
  for (let p = window.start; p <= window.end; p++) {
    if (p !== preferred) order.push(p)
  }
  for (const p of order) {
    const bound = await new Promise((resolve) => {
      const srv = createServer()
      srv.once('error', () => resolve(null))
      srv.listen(p, host, () => resolve(srv))
    })
    if (bound) return { server: bound, port: p }
  }
  return null
}

/**
 * 并发去重（pan-service pendingEnsure 模式的唯一实现）：并发调用共用同一个进行中
 * Promise，不重复拉起。**只管去重**——「已就绪直接返回」的快路径语义（健康探测 /
 * httpServer 存在性检查）归各服务，在调 guardedRun 之前自查。
 * fn reject 时 pending 清空（下一次调用重新拉起），错误原样传给所有共乘者。
 */
export function createPendingEnsure() {
  let pending = null
  async function guardedRun(fn) {
    if (pending) return pending
    pending = (async () => {
      try {
        return await fn()
      }
      finally {
        pending = null
      }
    })()
    return pending
  }
  return {
    guardedRun,
    isBusy: () => !!pending,
  }
}

/**
 * 串行化门：任务按提交顺序逐个执行，前一个失败不阻断后一个（错误原样抛给各调用方）。
 * 与 pendingEnsure 的区别：去重是「同轮共享一个结果」，串行是「每个任务都要跑、只是
 * 不许并发」——tvbox-server 的 start（每次参数可能不同、且必须先 stop 旧实例）属后者，
 * 用去重会吞掉参数更新的启动。
 */
export function createSerialGate() {
  let tail = Promise.resolve()
  function run(fn) {
    const next = tail.then(fn, fn) // 前一个无论成败都放行下一个；fn 自己的错误在 next 上
    tail = next.catch(() => {}) // 尾链只吞错不断链
    return next
  }
  return { run }
}

/**
 * close 三态收敛：等 close 回调 / 主动断开长连接（closeAllConnections，Node 18.2+）/
 * 超时兜底放弃等待（长连接阻塞 close 时 1s 后照常返回，调用方状态先行清空）。
 * tvbox-server 原实现的形状上移。
 */
export function closeServer(server, timeoutMs = 1000) {
  return new Promise((resolve) => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      resolve()
    }
    server.close(() => done())
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
    setTimeout(done, timeoutMs)
  })
}
