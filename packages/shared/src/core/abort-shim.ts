/**
 * AbortController / AbortSignal 最小垫片 —— classic uni-app 的 APP 逻辑层
 * （DCloud V8/JSCore runtime）没有这两个 Web API（同 TextEncoder/crypto.subtle
 * 缺失先例）。小说导出/批量导出等使用 AbortController 的功能在 APP 上会以
 * 「new AbortController is not defined」同步抛错 → async 函数静默 rejection
 * → 无 toast 无 loading 无日志。
 *
 * 垫片只实现仓库内实际用到的面：
 *   - controller.signal.aborted（轮询判定）
 *   - signal.addEventListener('abort', fn, { once? }) / removeEventListener
 *   - controller.abort()（置位 + 按序触发监听）
 * 原生存在的环境（H5 / desktop / Node 18+）不安装，零影响。
 */

class AbortSignalShim {
  aborted = false
  private listeners: Array<() => void> = []

  addEventListener(type: string, fn: () => void, options?: { once?: boolean }): void {
    if (type !== 'abort' || typeof fn !== 'function') return
    if (this.aborted) {
      // 与原生一致：已 aborted 的 signal 上注册监听立即触发
      fn()
      return
    }
    const wrapped = options?.once
      ? () => { this.removeEventListener(type, wrapped); fn() }
      : fn
    this.listeners.push(wrapped)
  }

  removeEventListener(type: string, fn: () => void): void {
    if (type !== 'abort') return
    this.listeners = this.listeners.filter(l => l !== fn)
  }

  /** abort() 触发全部监听（快照防遍历中修改） */
  private fire(): void {
    for (const fn of [...this.listeners]) fn()
    this.listeners = []
  }

  /** AbortController 专用置位（非标准面，业务代码不要调用） */
  __abort(): void {
    if (this.aborted) return
    this.aborted = true
    this.fire()
  }
}

// 导出供单测直接验证行为（运行时走 installAbortControllerShim 的全局安装）
export class AbortControllerShim {
  readonly signal: AbortSignalShim

  constructor() {
    this.signal = new AbortSignalShim()
  }

  abort(): void {
    this.signal.__abort()
  }
}

/** APP 逻辑层等缺失环境安装垫片；原生存在时 no-op。 */
export function installAbortControllerShim(): void {
  const g: any = typeof globalThis !== 'undefined'
    ? globalThis
    : typeof global !== 'undefined' ? global : {}
  if (typeof g.AbortController === 'undefined') {
    g.AbortController = AbortControllerShim
  }
}

// 模块副作用：import 即安装（shared/core barrel 顶层引入，早于任何业务使用）
installAbortControllerShim()
