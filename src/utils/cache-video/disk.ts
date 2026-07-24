/**
 * 磁盘容量探测 —— 把平台差异集中到一个 deep module。
 *
 * - Android：原生 android.os.StatFs（准确，能拿 total + available）
 * - iOS / StatFs 失败：回退 plus.io.getMetadata（free 多数设备返回 0，不可靠，仅兜底）
 * - 非 APP（H5 / 小程序）：返回 { 0, 0 }（拿不到）
 *
 * 纯函数，不碰 store。调用方（useCacheQuota.refreshDiskInfo）探测后回填 store，
 * 让 store 回归「只持有状态、不做 IO」的契约（CONTEXT.md §1）。
 */
export async function readDiskInfo(): Promise<{ total: number; free: number }> {
  // #ifdef APP-PLUS
  if (typeof plus === 'undefined') return { total: 0, free: 0 }

  // Android：原生 StatFs（比 plus.io.getMetadata 准确，后者 free 常返回 0）
  if (plus.android) {
    try {
      // importClass 返回的 PlusAndroidClassObject 类型未暴露方法和构造签名（uni-app 5+ 类型生态缺口，
      // 项目 source-edit / live-player / player 也命中同款），断言为 any。
      const StatFs = plus.android.importClass('android.os.StatFs') as any
      const Environment = plus.android.importClass('android.os.Environment') as any
      const path = Environment.getExternalStorageDirectory().getAbsolutePath()
      const stat = new StatFs(path)
      const total = stat.getTotalBytes()
      const free = stat.getAvailableBytes()
      if (typeof total === 'number' && total > 0) {
        return { total, free: typeof free === 'number' && free > 0 ? free : 0 }
      }
    } catch (e) {
      console.warn('[cache-disk] StatFs 失败，回退 getMetadata:', e)
    }
  }

  // 回退：plus.io.getMetadata（iOS 或 StatFs 失败时）
  if (!plus.io) return { total: 0, free: 0 }
  return new Promise((resolve) => {
    plus.io.resolveLocalFileSystemURL(
      '_doc/',
      (entry: any) => {
        entry.getMetadata(
          (meta: any) => resolve({
            total: typeof meta?.size === 'number' && meta.size > 0 ? meta.size : 0,
            free: typeof meta?.free === 'number' && meta.free > 0 ? meta.free : 0,
          }),
          () => resolve({ total: 0, free: 0 }),
        )
      },
      () => resolve({ total: 0, free: 0 }),
    )
  })
  // #endif
  // #ifndef APP-PLUS
  return { total: 0, free: 0 }
  // #endif
}
