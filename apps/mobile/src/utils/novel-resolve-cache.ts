/**
 * mobile 端排行榜解析缓存。
 * 实现已收编 shared localStorageResolveCache（2026-10 v2 对齐，与 desktop 29798cac5
 * 同款修复）：内存常驻 O(1) + 去抖 1s 批量写回 + FIFO 500 淘汰 + v2 键升版
 * （旧 v1 存量「瘦结果」按旧政策冻结 7 天导致换源列表只剩单源，升版一次性作废）。
 * 持久层走 core 注入的 PlatformStorage（mobile main.ts 注入 uni storage 三件套），
 * 读取侧兼容 uni 返回的存量裸 JSON string。
 * 本文件保留 shim 形态：消费点（novel-reader / novel-home）与 auto-import 按原名引用。
 */
import type { ResolveCache } from '@zplayer/shared/novel'
import { localStorageResolveCache } from '@zplayer/shared/novel'

/** v1 旧键：v2 升版后成为死数据，shim 首次调用时一次性清除 */
const LEGACY_STORAGE_KEY = '__novel_rank_resolve_cache__'

let singleton: ResolveCache | null = null

export function uniResolveCache(): ResolveCache {
  if (!singleton) {
    // shared 版有内存态，必须模块级单例——3 个消费点共享同一缓存与去抖写回
    singleton = localStorageResolveCache()
    try {
      uni.removeStorageSync(LEGACY_STORAGE_KEY)
    }
    catch {
      // 旧键本就不存在或存储不可用，静默
    }
  }
  return singleton
}
