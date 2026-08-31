/**
 * uni-shim/ui —— uni.showToast / showModal / showActionSheet 桌面化。
 *
 * 桌面端用自定义事件总线 + 一个全局 ToastHost 组件渲染。
 * 复制过来的 composable/store 若调了 uni.showToast，会触发 'uni-toast' 事件，
 * ToastHost 监听并展示（简单实现，可后续接 naive-ui notification）。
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
  emitter.emit('uni-modal', { title: options.title, content: options.content })
  const text = `${options.title || ''}\n${options.content || ''}`.trim()
  if (!text) return Promise.resolve(true)
  if (!options.showCancel) {
    alert(text)
    return Promise.resolve(true)
  }
  // confirm：TV 上遥控器 Enter=确定、Esc/BACK=取消。之前恒 resolve true，
  // 所有「取消」分支永远走不到（如删除确认会直接删）。
  return Promise.resolve(window.confirm(text))
}

export function showActionSheet(_options: { itemList: string[] }): Promise<{ tapIndex: number }> {
  return Promise.resolve({ tapIndex: 0 })
}

/** 暴露事件总线给 ToastHost 订阅 */
export function getUniShimEmitter(): Emitter {
  return emitter
}
