import { useSiteStore } from '@/stores/site'
import { useSiteHealthStore } from '@/stores/site-health'
import { createAdapter } from '@/adapters/factory'
import type { Site } from '@/stores/site'
import type { SiteHealth } from '@/types/site-health'

const CONCURRENCY = 2

export function useSiteHealth() {
  const siteStore = useSiteStore()
  const healthStore = useSiteHealthStore()

  /**
   * 跑一次检测。无 store 写入版本返回纯结果。
   * 错误不抛出 —— 统一降级为 unhealthy。
   */
  async function runCheck(site: Site): Promise<SiteHealth> {
    const t0 = Date.now()
    try {
      const adapter = createAdapter(site)
      const cats = await adapter.getCategories()
      return {
        siteId: site.id,
        status: 'healthy',
        latencyMs: Date.now() - t0,
        categoryCount: cats.length,
        checkedAt: Date.now(),
      }
    }
    catch (err) {
      return {
        siteId: site.id,
        status: 'unhealthy',
        error: (err as Error).message || String(err),
        checkedAt: Date.now(),
      }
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
