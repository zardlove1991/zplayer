/**
 * uni-shim/storage —— uni.get/set/removeStorageSync 桌面化。
 *
 * 桌面端直接用 localStorage。主项目的 pinia-plugin-persistedstate 默认就用
 * localStorage，这组 shim 仅防御性保留给复制过来的 store 内部零星 uni 存储调用。
 */
export function getStorageSync<T = any>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    if (raw == null) return null
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export function setStorageSync(key: string, value: any): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (e) {
    console.warn('[uni-shim] setStorageSync failed:', key, e)
  }
}

export function removeStorageSync(key: string): void {
  localStorage.removeItem(key)
}
