/**
 * 视频源健康检测单元测试（C13 收编时补齐——video 域收编前零测试覆盖）。
 *
 * 锁定 probe 行为：adapter 构造失败两能力齐 fail、能力守卫不发请求、
 * list 计数落 categoryCount、search 空结果 ok。经 mock createAdapter 注入。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../adapters/factory', () => ({
  createAdapter: vi.fn(),
  useSiteStore: vi.fn(() => ({
    sites: [],
    enabledSites: [],
  })),
}))

import { createAdapter } from '../adapters/factory'
import { createSiteHealthChecker, summarizeSiteHealth, siteHealthDotClassFor } from '../source-health'
import { createSourceHealthStore } from '../../core/source-health'
import type { Site } from '../stores/site'
import type { SiteHealth } from '../source-health'

const mkSite = (o: Partial<Site> = {}): Site => ({
  id: 's1',
  name: '源一',
  url: 'https://api.test/api.php',
  type: 't1',
  enabled: true,
  ...o,
})

/** 测试专用健康 store（真实 store id 由各端 app 传原值，此处仅测 checker/probe） */
const useTestHealthStore = createSourceHealthStore<SiteHealth>('test-video-site-health', {
  recordKey: r => r.siteId,
})

function mkAdapter(o: {
  listOk?: boolean
  searchOk?: boolean
  categories?: { id: string }[]
  declareList?: boolean
  declareSearch?: boolean
}) {
  const listOk = o.listOk ?? true
  return {
    capabilities: {
      list: o.declareList ?? true,
      search: o.declareSearch ?? true,
      detail: true,
    },
    getCategories: vi.fn(async () => {
      if (!listOk) throw new Error('list 超时')
      return o.categories ?? [{ id: '电影' }, { id: '剧集' }]
    }),
    getVideoList: vi.fn(async () => []),
    search: vi.fn(async () => {
      if (o.searchOk === false) throw new Error('search 失败')
      return []
    }),
  }
}

describe('video 源健康探测（shared/video source-health）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(createAdapter).mockReset()
  })

  it('两能力全 ok → healthy，categoryCount 落到记录，list 有分类时补发 getVideoList', async () => {
    const adapter = mkAdapter({ categories: [{ id: '电影' }, { id: '剧集' }, { id: '综艺' }] })
    vi.mocked(createAdapter).mockReturnValue(adapter as any)
    const checker = createSiteHealthChecker(() => useTestHealthStore())

    const result = await checker.runCheck(mkSite())

    expect(result.status).toBe('healthy')
    expect(result.categoryCount).toBe(3)
    expect(result.capabilities).toEqual({ list: 'ok', search: 'ok' })
    expect(result.error).toBeUndefined()
    expect(adapter.getVideoList).toHaveBeenCalledWith('电影', 1)
    expect(adapter.search).toHaveBeenCalledWith('测试', 1)
  })

  it('adapter 构造失败 → 两能力齐 fail + 一条 adapter 错误，不发任何请求', async () => {
    vi.mocked(createAdapter).mockImplementation(() => { throw new Error('未知源类型') })
    const checker = createSiteHealthChecker(() => useTestHealthStore())

    const result = await checker.runCheck(mkSite())

    expect(result.status).toBe('unhealthy')
    expect(result.capabilities).toEqual({ list: 'fail', search: 'fail' })
    expect(result.error).toBe('adapter: 未知源类型')
  })

  it('list fail + search ok → degraded，error 拼能力前缀', async () => {
    const adapter = mkAdapter({ listOk: false })
    vi.mocked(createAdapter).mockReturnValue(adapter as any)
    const checker = createSiteHealthChecker(() => useTestHealthStore())

    const result = await checker.runCheck(mkSite())

    expect(result.status).toBe('degraded')
    expect(result.error).toBe('list: list 超时')
  })

  it('能力未声明或方法缺失 → 直接记 fail 不发请求', async () => {
    const adapter = mkAdapter({ declareSearch: false })
    vi.mocked(createAdapter).mockReturnValue(adapter as any)
    const checker = createSiteHealthChecker(() => useTestHealthStore())

    const result = await checker.runCheck(mkSite())

    expect(result.capabilities).toEqual({ list: 'ok', search: 'fail' })
    expect(result.error).toBe('search: 该源不支持搜索')
    expect(adapter.search).not.toHaveBeenCalled()
  })

  it('checkOne：站点 id 未命中（findById 缺失）返回 null 不探测', async () => {
    const adapter = mkAdapter({})
    vi.mocked(createAdapter).mockReturnValue(adapter as any)
    const checker = createSiteHealthChecker(() => useTestHealthStore())
    const store = useTestHealthStore()

    // mocked useSiteStore 的 sites 为空 → s1 未命中
    expect(await checker.checkOne('s1')).toBeNull()
    expect(store.results.s1).toBeUndefined()
    expect(adapter.getCategories).not.toHaveBeenCalled()
  })

  it('持久化老记录兼容：capabilities 是后加字段，缺键记录的摘要/色点不炸', () => {
    // capabilities 按 docs/SITE-HEALTH-CAPABILITIES-SPEC.md 是后加的——
    // 收编前老用户 localStorage 里的记录可能没有该字段
    const legacy: SiteHealth = { siteId: 'a', status: 'degraded', latencyMs: 100, checkedAt: Date.now() }
    expect(summarizeSiteHealth(legacy)).toBe('部分异常 (未知)')
    expect(siteHealthDotClassFor('a', { a: { ...legacy, status: 'healthy' } })).toBe('dot-healthy')
    // novel gate 同链路：isNovelHealthStale 只读 checkedAt、capabilities?.connect 可选链——收编时契约未动
  })
})
