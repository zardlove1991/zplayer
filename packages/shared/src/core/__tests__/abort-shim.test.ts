import { describe, it, expect, vi } from 'vitest'
import { AbortControllerShim, installAbortControllerShim } from '../abort-shim'

describe('AbortController 垫片（APP 逻辑层缺 Web API 环境用）', () => {
  it('abort 后 aborted 置位且监听按序触发', () => {
    const ctrl = new AbortControllerShim()
    expect(ctrl.signal.aborted).toBe(false)
    const calls: string[] = []
    ctrl.signal.addEventListener('abort', () => calls.push('a'))
    ctrl.signal.addEventListener('abort', () => calls.push('b'))
    ctrl.abort()
    expect(ctrl.signal.aborted).toBe(true)
    expect(calls).toEqual(['a', 'b'])
  })

  it('abort 幂等：重复 abort 不重复触发监听', () => {
    const ctrl = new AbortControllerShim()
    const fn = vi.fn()
    ctrl.signal.addEventListener('abort', fn)
    ctrl.abort()
    ctrl.abort()
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('once 监听只触发一次；removeEventListener 生效', () => {
    const ctrl = new AbortControllerShim()
    const once = vi.fn()
    const off = vi.fn()
    ctrl.signal.addEventListener('abort', once, { once: true })
    ctrl.signal.addEventListener('abort', off)
    ctrl.signal.removeEventListener('abort', off)
    ctrl.abort()
    ctrl.abort()
    expect(once).toHaveBeenCalledTimes(1)
    expect(off).not.toHaveBeenCalled()
  })

  it('已 aborted 的 signal 上新注册监听立即触发（与原生一致）', () => {
    const ctrl = new AbortControllerShim()
    ctrl.abort()
    const fn = vi.fn()
    ctrl.signal.addEventListener('abort', fn)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('installAbortControllerShim 在原生缺失环境安装、存在环境不覆盖', () => {
    const g: any = {}
    const saved = globalThis.AbortController
    // 模拟缺失环境
    Object.defineProperty(globalThis, 'AbortController', { value: undefined, configurable: true, writable: true })
    try {
      installAbortControllerShim()
      expect(typeof globalThis.AbortController).toBe('function')
      const ctrl = new (globalThis.AbortController as any)()
      expect(ctrl.signal.aborted).toBe(false)
      ctrl.abort()
      expect(ctrl.signal.aborted).toBe(true)

      // 模拟原生存在环境：不覆盖
      class Native {}
      Object.defineProperty(globalThis, 'AbortController', { value: Native, configurable: true, writable: true })
      installAbortControllerShim()
      expect(globalThis.AbortController).toBe(Native)
    }
    finally {
      if (saved) Object.defineProperty(globalThis, 'AbortController', { value: saved, configurable: true, writable: true })
    }
  })
})
