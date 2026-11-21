// packages/shared/src/video/poster-heal.ts
// 海报自愈链（2026-11-21）：收藏/历史卡片存的 pic 是收藏/播放那一刻的 URL 快照，图床换域
// 或图床清文件后必然碎图。本模块是自愈**决策层唯一编排**：按 (siteId, vodId) 经该源站
// adapter 重拉详情取新 pic；写回 store（favorite/history updatePic）与字节快照
// （desktop poster 快照桥）由调用方负责，本模块不碰 store/平台桥（层界红线）。
//
// 防打爆四件套：
// - single-flight：同 key 并发去重（core/concurrency.ts 的 createSingleFlight）
// - 负缓存：失败 10min 内直接 null；站点级负缓存（缺源/请求失败）5min，避免死站点
//   N 张卡每页访问各打一次详情
// - 8s 死线：adapter detail 挂死不拖住页面
// - 并发闸 4：碎图页 N 卡同时 @error，一次只放 4 个详情请求
import { createSingleFlight } from '../core/concurrency'
import { useSource } from './composables/useSource'
import type { ICmsAdapter } from './adapters/types'

const DEFAULT_TIMEOUT_MS = 8_000
const NEGATIVE_TTL_MS = 10 * 60 * 1000
const SITE_NEGATIVE_TTL_MS = 5 * 60 * 1000
const MAX_CONCURRENT_HEALS = 4

export interface PosterHealOpts {
  /** adapter 解析缝（单测注入桩；缺省 = useSource().getAdapter） */
  resolveAdapter?: (siteId: string) => ICmsAdapter | null | undefined
  /** 时钟缝（负缓存 TTL 单测推进用） */
  now?: () => number
  /** 死线覆盖（单测缩短） */
  timeoutMs?: number
}

const flight = createSingleFlight()

const failedAt = new Map<string, number>()
const failedSites = new Map<string, number>()

let activeHeals = 0
const healWaiters: Array<() => void> = []

function acquireHealSlot(): Promise<void> {
  if (activeHeals < MAX_CONCURRENT_HEALS) {
    activeHeals++
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    healWaiters.push(() => {
      activeHeals++
      resolve()
    })
  })
}

function releaseHealSlot() {
  activeHeals--
  const next = healWaiters.shift()
  if (next) next()
}

function withDeadline<T>(p: Promise<T>, ms: number, timeoutError: Error): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(timeoutError), ms)
    p.then(
      v => { clearTimeout(timer); resolve(v) },
      e => { clearTimeout(timer); reject(e) },
    )
  })
}

/** 测试专用：清空全部会话状态（负缓存/站点负缓存/并发闸）。 */
export function __resetPosterHealForTests() {
  failedAt.clear()
  failedSites.clear()
  activeHeals = 0
  healWaiters.length = 0
}

/** 海报自愈：返回该条目当前新鲜 pic；缺源/无详情能力/失败/超时/空 pic 一律 null。 */
export async function healVideoPic(
  siteId: string,
  vodId: string,
  opts?: PosterHealOpts,
): Promise<string | null> {
  const now = opts?.now ?? Date.now
  const key = `${siteId}:${vodId}`

  const failed = failedAt.get(key)
  if (failed !== undefined && now() - failed < NEGATIVE_TTL_MS) return null
  const siteFailed = failedSites.get(siteId)
  if (siteFailed !== undefined && now() - siteFailed < SITE_NEGATIVE_TTL_MS) return null

  const pic = await flight(key, async () => {
    await acquireHealSlot()
    try {
      const adapter = opts?.resolveAdapter
        ? opts.resolveAdapter(siteId)
        : tryUseSourceAdapter(siteId)
      if (!adapter?.capabilities.detail || !adapter.getVideoDetail) return null
      const detail = await withDeadline(
        adapter.getVideoDetail(vodId),
        opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        new Error('poster-heal timeout'),
      )
      return detail?.pic || null
    }
    catch {
      return null
    }
    finally {
      releaseHealSlot()
    }
  })

  if (pic) {
    failedAt.delete(key)
    failedSites.delete(siteId)
  }
  else {
    failedAt.set(key, now())
    failedSites.set(siteId, now())
  }
  return pic
}

/** 缺省 adapter 解析：useSource() 需要 active pinia，无 Pinia 环境（纯单测）安全降级。 */
function tryUseSourceAdapter(siteId: string): ICmsAdapter | null | undefined {
  try {
    return useSource().getAdapter(siteId)
  }
  catch {
    return null
  }
}
