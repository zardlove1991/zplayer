import { describeHttpError } from '@zplayer/shared/core'
import { createAdapter, useSiteStore } from '@zplayer/shared/video'
import type { Site } from '@zplayer/shared/video'
import { useSiteHealthStore, type SiteHealth } from '@/stores/site-health'

const CONCURRENCY = 2

export function useSiteHealth() {
  const siteStore = useSiteStore()
  const healthStore = useSiteHealthStore()

  async function runCheck(site: Site): Promise<SiteHealth> {
    const startedAt = Date.now()
    const capabilities: NonNullable<SiteHealth['capabilities']> = {}
    const errors: string[] = []
    let categoryCount: number | undefined

    let adapter: ReturnType<typeof createAdapter> | undefined
    try {
      adapter = createAdapter(site)
    }
    catch (error) {
      adapter = undefined
      capabilities.list = 'fail'
      capabilities.search = 'fail'
      errors.push(`adapter: ${describeHttpError(error)}`)
    }

    if (adapter) {
      await Promise.all([
        (async () => {
          try {
            if (!adapter!.capabilities.list || !adapter!.getCategories || !adapter!.getVideoList) {
              throw new Error('该源不支持分类列表')
            }
            const categories = await adapter!.getCategories()
            categoryCount = categories.length
            if (categories.length > 0) await adapter!.getVideoList(categories[0].id, 1)
            capabilities.list = 'ok'
          }
          catch (error) {
            capabilities.list = 'fail'
            errors.push(`list: ${describeHttpError(error)}`)
          }
        })(),
        (async () => {
          try {
            if (!adapter.capabilities.search || !adapter.search) throw new Error('该源不支持搜索')
            await adapter.search('测试', 1)
            capabilities.search = 'ok'
          }
          catch (error) {
            capabilities.search = 'fail'
            errors.push(`search: ${describeHttpError(error)}`)
          }
        })(),
      ])
    }

    const values = Object.values(capabilities)
    const failCount = values.filter(status => status === 'fail').length
    const status: SiteHealth['status']
      = failCount === 0 ? 'healthy'
        : failCount === values.length ? 'unhealthy'
          : 'degraded'

    return {
      siteId: site.id,
      status,
      latencyMs: Date.now() - startedAt,
      categoryCount,
      error: errors.length ? errors.join(' | ') : undefined,
      capabilities,
      checkedAt: Date.now(),
    }
  }

  async function checkOne(siteId: string): Promise<SiteHealth | null> {
    if (healthStore.isSiteChecking(siteId)) return null
    const site = siteStore.sites.find(item => item.id === siteId)
    if (!site?.enabled) return null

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

  async function checkAllInBackground(): Promise<void> {
    const queue = [...siteStore.enabledSites]
    const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      while (queue.length) {
        const site = queue.shift()
        if (site) await checkOne(site.id)
      }
    })
    await Promise.all(workers)
  }

  return {
    runCheck,
    checkOne,
    checkAllInBackground,
  }
}
