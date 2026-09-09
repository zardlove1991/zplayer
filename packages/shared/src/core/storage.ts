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

/** 是否已注入。供「可用则持久化、不可用则内存兜底」的缓存类调用方做显式分支。 */
export function hasPlatformStorage(): boolean {
  return _storage !== null
}

/** 安全读：未注入或读失败返回 null，不抛。缓存/诊断类路径用这个，别让存储问题炸掉主流程。 */
export function tryGetStorageSync<T = any>(key: string): T | null {
  if (!_storage) return null
  try {
    return _storage.getSync<T>(key)
  } catch {
    return null
  }
}

/** 安全写：未注入或写失败静默跳过，返回是否实际落盘。 */
export function trySetStorageSync(key: string, value: any): boolean {
  if (!_storage) return false
  try {
    _storage.setSync(key, value)
    return true
  } catch {
    return false
  }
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
