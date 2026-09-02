/**
 * uni-shim/ui —— uni.showToast / showModal / showActionSheet 统一实现（desktop + tv）。
 *
 * 事件总线 + 全局 ToastHost 组件渲染：composable/store 调 uni.showToast 会 emit
 * 'uni-toast' 事件，ToastHost（@zplayer/app-core/components/ToastHost.vue）订阅并展示。
 *
 * showModal 语义（期 1 统一决策，采用原 TV 版）：
 *   showCancel=true 时返回 window.confirm —— 遥控器/键盘 Enter=确定、Esc=取消。
 *   原 desktop 版恒 resolve(true)，导致所有确认弹窗的「取消」分支永远走不到
 *   （删除确认会直接删）。本次统一为 confirm 语义，desktop 同步修复该 bug。
 *
 * 零依赖：手写最小 mitt 替代。
 */
type ToastPayload = { title: string, icon?: string }
type ModalPayload = { title?: string, content?: string }

interface Emitter {
  emit(type: string, payload?: any): void
  on(type: string, handler: (payload: any) => void): void
  off(type: string, handler: (payload: any) => void): void
}

class SimpleEmitter implements Emitter {
  private map = new Map<string, Set<(payload: any) => void>>()

  on(type: string, handler: (payload: any) => void) {
    if (!this.map.has(type)) this.map.set(type, new Set())
    this.map.get(type)!.add(handler)
  }

  off(type: string, handler: (payload: any) => void) {
    this.map.get(type)?.delete(handler)
  }

  emit(type: string, payload?: any) {
    this.map.get(type)?.forEach((h) => h(payload))
  }
}

const emitter = new SimpleEmitter()

export function showToast(options: { title: string, icon?: string, duration?: number }) {
  emitter.emit('uni-toast', { title: options.title, icon: options.icon })
}

export function showModal(options: { title?: string, content?: string, showCancel?: boolean }): Promise<boolean> {
  const text = `${options.title || ''}\n${options.content || ''}`.trim()
  if (!text) return Promise.resolve(true)
  if (!options.showCancel) {
    alert(text)
    return Promise.resolve(true)
  }
  return Promise.resolve(window.confirm(text))
}

export function showActionSheet(_options: { itemList: string[] }): Promise<{ tapIndex: number }> {
  return Promise.resolve({ tapIndex: 0 })
}

/** 暴露事件总线给 ToastHost 订阅 */
export function getUniShimEmitter(): Emitter {
  return emitter
}
