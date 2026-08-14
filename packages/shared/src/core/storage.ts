// packages/shared/src/core/storage.ts
// 跨端同步存储抽象。mobile 用 uni.getStorageSync，desktop 用 localStorage。
// 通过 setPlatformStorage() 注入（同 setPlatformHttp 模式）。

export interface PlatformStorage {
  getSync<T = any>(key: string): T | null
  setSync(key: string, value: any): void
  removeSync(key: string): void
}

let _storage: PlatformStorage | null = null

export function setPlatformStorage(impl: PlatformStorage): void {
  _storage = impl
}

function impl(): PlatformStorage {
  if (!_storage) {
    throw new Error('PlatformStorage 未注入，请在 main 调 setPlatformStorage()')
  }
  return _storage
}

export function getStorageSync<T = any>(key: string): T | null {
  return impl().getSync<T>(key)
}

export function setStorageSync(key: string, value: any): void {
  impl().setSync(key, value)
}

export function removeStorageSync(key: string): void {
  impl().removeSync(key)
}
