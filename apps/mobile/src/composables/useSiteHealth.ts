import type { Site } from '@zplayer/shared/video'
import type { HealthStatus, SiteHealth } from '@/types/site-health'
import { describeHttpError } from '@zplayer/shared/core'
import { createAdapter, useSiteStore  } from '@zplayer/shared/video'

import { useSiteHealthStore } from '@/stores/site-health'

const CONCURRENCY = 2

export function useSiteHealth() {
  const siteStore = useSiteStore()
  const healthStore = useSiteHealthStore()

  /**
   * 跑一次检测。无 store 写入版本返回纯结果。
   * P1 能力级粒度：测 list + search 两能力，独立 try/catch，
   * 全 ok=healthy / 全 fail=unhealthy / 部分=degraded
   * （见 docs/SITE-HEALTH-CAPABILITIES-SPEC.md）
   */
  async function runCheck(site: Site): Promise<SiteHealth> {
    const t0 = Date.now()
    const capabilities: NonNullable<SiteHealth['capabilities']> = {}
    const errors: string[] = []
    let categoryCount: number | undefined

    let adapter: ReturnType<typeof createAdapter> | undefined
    try {
      adapter = createAdapter(site)
    }
    catch (err) {
      // adapter 都建不出来 → 两个能力都测不了
      capabilities.list = 'fail'
      capabilities.search = 'fail'
      errors.push(`adapter: ${describeHttpError(err)}`)
    }

    if (adapter) {
      // 能力 1: list（getCategories + getVideoList 真联网，解决 bilibili 假健康）
      // capabilities 守卫：声明不支持或方法缺失直接记 fail，不发请求
      try {
        if (!adapter.capabilities.list || !adapter.getCategories || !adapter.getVideoList) {
          throw new Error('该源不支持分类列表')
        }
        const cats = await adapter.getCategories()
        categoryCount = cats.length
        if (cats.length > 0)
          await adapter.getVideoList(cats[0].id, 1)
        capabilities.list = 'ok'
      }
      catch (err) {
        capabilities.list = 'fail'
        errors.push(`list: ${describeHttpError(err)}`)
      }

      // 能力 2: search（固定关键词「测试」，1 页；空结果也算 ok）
      try {
        if (!adapter.capabilities.search || !adapter.search) throw new Error('该源不支持搜索')
        await adapter.search('测试', 1)
        capabilities.search = 'ok'
      }
      catch (err) {
        capabilities.search = 'fail'
        errors.push(`search: ${describeHttpError(err)}`)
      }
    }

    // 算 status：全 ok=healthy，全 fail=unhealthy，部分=degraded
    const values = Object.values(capabilities)
    const failCount = values.filter(s => s === 'fail').length
    const status: HealthStatus
      = failCount === 0 ? 'healthy'
        : failCount === values.length ? 'unhealthy'
          : 'degraded'

    return {
      siteId: site.id,
      status,
      latencyMs: Date.now() - t0,
      categoryCount,
      error: errors.length > 0 ? errors.join(' | ') : undefined,
      capabilities,
      checkedAt: Date.now(),
    }
  }

  /**
   * 写入 store 的检查（用于列表点色点重检、启动后台）。
   * 同一源 in-flight 时短路返回 null。
   * 禁用源不检查。
   */
  async function checkOne(siteId: string): Promise<SiteHealth | null> {
    if (healthStore.isSiteChecking(siteId)) return null
    const site = siteStore.sites.find(s => s.id === siteId)
    if (!site || !site.enabled) return null

    healthStore.setChecking(siteId, true)
    try {
      const result = await runCheck(site)
      healthStore.setResult(result)
      return result
    }
    finally {
      healthStore.setChecking(siteId, false)
    }
  }

  /**
   * 启动后台检测：仅 enabled 源，concurrency=2 worker pool。
   * fire-and-forget —— App.vue onLaunch 调用即可，不阻塞首屏。
   */
  async function checkAllInBackground(): Promise<void> {
    const enabled = siteStore.enabledSites
    if (!enabled.length) return
    const queue = [...enabled]
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) {
        const site = queue.shift()!
        await checkOne(site.id)
      }
    })
    await Promise.all(workers)
  }

  /**
   * 编辑页用：纯检测，不写 store（源可能没保存）。
   * 返回结果由调用方（编辑页组件）保留在本地 ref。
   */
  async function checkOneInline(site: Site): Promise<SiteHealth> {
    return runCheck(site)
  }

  return { checkOne, checkAllInBackground, checkOneInline }
}
