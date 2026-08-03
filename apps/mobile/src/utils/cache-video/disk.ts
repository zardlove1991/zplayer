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
  console.log('[cache-disk] readDiskInfo start, plus?', typeof plus !== 'undefined')

  if (typeof plus === 'undefined') return { total: 0, free: 0 }

  // Android：原生 StatFs（比 plus.io.getMetadata 准确，后者 free 常返回 0）
  if (plus.android) {
    console.log('[cache-disk] branch=android StatFs')
    try {
      // importClass 返回的 PlusAndroidClassObject 类型未暴露方法和构造签名（uni-app 5+ 类型生态缺口，
      // 项目 source-edit / live-player / player 也命中同款），断言为 any。
      const StatFs = plus.android.importClass('android.os.StatFs') as any
      const File = plus.android.importClass('java.io.File') as any
      // uni-app 5+ Android bridge: Environment.getExternalStorageDirectory() 返回的是
      // JSBObject 句柄,直接调 .getAbsolutePath() 在部分 Runtime 版本下不被代理
      // (TypeError: ... is not a function)。绕开:用 new File(常量路径字符串) 构造一个
      // 已知的 StatFs 探测点。Android 公共 SD 卡挂载点 /storage/emulated/0
      // (即使用户没插 SD 卡,内置存储也挂在这;部分 ROM 是它的软链)。
      // fs.ts 已验证 5+ bridge 对 java.io.File 的代理可用(见 new File(path).getParentFile())。
      const path = '/storage/emulated/0'
      const file = new File(path)
      console.log('[cache-disk] probe file exists =', file.exists(), 'path =', path)
      const stat = new StatFs(path)
      // StatFs 实例方法在 5+ bridge 下也走点号调用(同 fs.ts 写法)
      const total = stat.getTotalBytes()
      const free = stat.getAvailableBytes()
      console.log('[cache-disk] StatFs total =', total, 'free =', free)
      if (typeof total === 'number' && total > 0) {
        const result = { total, free: typeof free === 'number' && free > 0 ? free : 0 }
        console.log('[cache-disk] ✅ StatFs 返回', result)
        return result
      }
      console.warn('[cache-disk] StatFs total 非正数，走 fallback')
    } catch (e: any) {
      console.warn('[cache-disk] ❌ StatFs 失败，回退 getMetadata')
      console.warn('[cache-disk] err.message =', e?.message)
      console.warn('[cache-disk] err.stack =', e?.stack)
      console.warn('[cache-disk] err object =', e)
    }
  } else {
    console.log('[cache-disk] branch=non-android (iOS?)')
  }

  // 回退：plus.io.getMetadata（iOS 或 StatFs 失败时）
  if (!plus.io) {
    console.warn('[cache-disk] ❌ plus.io 也不存在，返回 0 0')
    return { total: 0, free: 0 }
  }
  console.log('[cache-disk] fallback to plus.io.getMetadata, _doc/')
  return new Promise((resolve) => {
    plus.io.resolveLocalFileSystemURL(
      '_doc/',
      (entry: any) => {
        console.log('[cache-disk] resolveLocalFileSystemURL ok, entry.fullPath =', entry?.fullPath)
        entry.getMetadata(
          (meta: any) => {
            console.log('[cache-disk] getMetadata meta =', JSON.stringify(meta))
            resolve({
              total: typeof meta?.size === 'number' && meta.size > 0 ? meta.size : 0,
              free: typeof meta?.free === 'number' && meta.free > 0 ? meta.free : 0,
            })
          },
          (err: any) => {
            console.warn('[cache-disk] ❌ getMetadata err =', JSON.stringify(err))
            resolve({ total: 0, free: 0 })
          },
        )
      },
      (err: any) => {
        console.warn('[cache-disk] ❌ resolveLocalFileSystemURL err =', JSON.stringify(err))
        resolve({ total: 0, free: 0 })
      },
    )
  })
  // #endif
  // #ifndef APP-PLUS
  console.log('[cache-disk] 非 APP 平台，直接返回 0 0')
  return { total: 0, free: 0 }
  // #endif
}
