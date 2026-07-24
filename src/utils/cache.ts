/**
 * 应用缓存管理 —— 跨平台（H5 / APP-VUE）。
 *
 * 「缓存」= 可安全清除、清除后至多重算/重载的临时数据：
 *   - H5：localStorage 里的临时缓存 key（见 CACHE_STORAGE_KEYS），不含 pinia 持久化的用户数据
 *   - APP-VUE：plus.cache（图片/视频/webview 等应用缓存）+ 同上的 storage 缓存
 *
 * 不清除：站点/历史/收藏/设置/书架等用户数据（pinia 持久化）、阅读书签（__novel_marks_*）。
 */

/** 可安全清除的 storage key。注意与各模块 STORAGE_KEY 保持同步。 */
export const CACHE_STORAGE_KEYS = [
  '__novel_rank_resolve_cache__',
  '__novel_catalog_book__',
  '__novel_catalog_chapters__',
  '__novel_catalog_target_chapter__',
  '__novel_catalog_target_page__',
  '__novel_rank_entry__',
  '__novel_search_history__',
] as const

/** 字节数 → 人类可读（B / KB / MB / GB）。磁盘 / 视频缓存场景专用。
 *  用 SI 进制（1 GB = 1e9 bytes）跟手机系统设置对齐 —— Android StatFs 返回的是
 *  GiB（1024 进制），直接 /1024^3 会跟用户感知的"剩余 20.7 GB"差 1-2 GB。 */
export function formatStorageBytes(bytes: number): string {
  if (!bytes || bytes <= 0)
    return '0 B'
  const KB = 1000
  const MB = 1000 * 1000
  const GB = 1000 * 1000 * 1000
  if (bytes < KB)
    return `${Math.ceil(bytes)} B`
  if (bytes < MB)
    return `${(bytes / KB).toFixed(1)} KB`
  if (bytes < GB)
    return `${(bytes / MB).toFixed(1)} MB`
  return `${(bytes / GB).toFixed(2)} GB`
}

/** 字节数 → 人类可读（B / KB / MB）。 */
export function formatBytes(bytes: number): string {
  if (bytes <= 0)
    return '0 B'
  if (bytes < 1024)
    return `${Math.ceil(bytes)} B`
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

/** 估算 storage 缓存 key 的总字节数（近似值，JSON 序列化 + UTF-16 假设）。 */
function getStorageCacheBytes(): number {
  let total = 0
  for (const key of CACHE_STORAGE_KEYS) {
    try {
      const raw = uni.getStorageSync(key)
      if (raw !== '' && raw != null) {
        total += JSON.stringify(raw).length * 2
      }
    }
    catch {
      // 忽略单个 key 读取失败
    }
  }
  return total
}

/** 清除所有 storage 缓存 key。 */
function clearStorageCache(): void {
  for (const key of CACHE_STORAGE_KEYS) {
    try {
      uni.removeStorageSync(key)
    }
    catch {
      // 忽略单个 key 删除失败
    }
  }
}

/**
 * 获取缓存大小（字节）。
 * - APP-VUE：plus.cache 应用缓存 + storage 缓存
 * - H5：仅 storage 缓存（浏览器 disk cache 不暴露大小，无法统计）
 */
export function getCacheSize(): Promise<number> {
  return new Promise((resolve) => {
    const storageBytes = getStorageCacheBytes()
    // #ifdef APP-PLUS
    const p = typeof plus !== 'undefined' ? (plus as any) : null
    if (p?.cache?.calculate) {
      // plus.cache.calculate 回调在部分 Android 版本上可能不触发，加超时兜底
      const timer = setTimeout(() => resolve(storageBytes), 3000)
      p.cache.calculate((size: number) => {
        clearTimeout(timer)
        resolve((size || 0) + storageBytes)
      })
      return
    }
    // #endif
    resolve(storageBytes)
  })
}

/** 一键清除缓存（storage 缓存 + APP 应用缓存）。 */
export function clearCache(): Promise<void> {
  return new Promise((resolve) => {
    clearStorageCache()
    // #ifdef APP-PLUS
    const p = typeof plus !== 'undefined' ? (plus as any) : null
    if (p?.cache?.clear) {
      // plus.cache.clear 回调在部分 Android 版本上可能不触发，加超时兜底
      const timer = setTimeout(() => resolve(), 3000)
      p.cache.clear(() => {
        clearTimeout(timer)
        resolve()
      })
      return
    }
    // #endif
    resolve()
  })
}
