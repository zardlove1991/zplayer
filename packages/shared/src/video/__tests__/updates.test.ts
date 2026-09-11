import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  useUpdatesStore,
  refreshUpdates,
  diffTrackedItem,
  MAX_TRACKED,
  UPDATES_SCHEMA_VERSION,
  REFRESH_THROTTLE_MS as REFRESH_THROTTLE,
  type TrackedItem,
} from '../stores/updates'
import { useFavoriteStore } from '../stores/favorite'
import { useHistoryStore } from '../stores/history'
import { useSiteStore } from '../stores/site'
import { setPlatformHttp } from '../../core/http'
import type { HttpRequestOptions, HttpResponse } from '../../core/types'

// ---- mock http：t1 detail 路由（?ac=detail&ids=），记录调用 ----

const state = {
  calls: [] as string[],
  route: null as null | ((url: string) => HttpResponse),
}

function detailResp(episodeCount: number, vodTime?: number, remark = '更新至第X集') {
  const playUrl = Array.from({ length: episodeCount }, (_, i) => `第${i + 1}集$https://u/${i}.m3u8`).join('#')
  return {
    statusCode: 200,
    data: {
      code: 1,
      list: [{ vod_id: 1, vod_name: '剧', vod_time: vodTime, vod_remarks: remark, vod_play_from: '线路A', vod_play_url: playUrl }],
    },
  }
}

async function mockRequest(options: HttpRequestOptions): Promise<HttpResponse> {
  let url = options.url
  if (options.params) {
    const qs = Object.entries(options.params)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&')
    if (qs) url += (url.includes('?') ? '&' : '?') + qs
  }
  state.calls.push(url)
  const route = state.route
  if (!route) return { statusCode: 404, data: '' }
  return route(url)
}

beforeEach(() => {
  state.calls = []
  state.route = null
  setActivePinia(createPinia())
  setPlatformHttp({ client: { request: mockRequest, get: async () => ({}), post: async () => ({}) } } as any)
  const siteStore = useSiteStore()
  siteStore.addSite({ id: 's1', name: '源1', url: 'https://src.invalid/api.php/provide/vod', type: 't1', enabled: true })
  siteStore.setCurrentSite('s1')
})

// 工具：往 store 里塞一个已有基线的跟踪项
function seedTracked(overrides: Partial<TrackedItem>): TrackedItem {
  const store = useUpdatesStore()
  const base: TrackedItem = {
    id: 'v1',
    siteId: 's1',
    name: '剧',
    addedAt: 1000,
    lastEpisodeCount: 12,
    lastCheckedAt: 1000,
    newCount: 0,
    events: [],
    ...overrides,
  }
  store.tracked.push(base)
  return base
}

describe('syncTracking', () => {
  it('收藏 ∪ 历史去重：新增补默认、消失的移除、保留项事件不动', () => {
    const store = useUpdatesStore()
    const favStore = useFavoriteStore()
    const histStore = useHistoryStore()

    favStore.addFavorite({ id: 'v1', name: 'A', siteId: 's1', addedAt: 100 })
    histStore.upsert({
      id: 'v2', name: 'B', siteId: 's1', playFlag: '线路A', episodeIndex: 0, episodeName: '第1集',
      playUrls: ['a$b'], progress: 1, duration: 100, updatedAt: 200,
    })
    store.syncTracking(favStore.favorites, histStore.history, 1000)
    expect(store.tracked).toHaveLength(2)
    expect(store.tracked.find(t => t.id === 'v1')?.newCount).toBe(0)

    // 保留项携带事件/角标；v2 消失后被移除；v3 新增
    store.markRead('v1', 's1')
    const kept = store.tracked.find(t => t.id === 'v1')!
    kept.events.push({ date: '2026-09-01', episodeCount: 3, timeSource: 'local' })
    kept.newCount = 2
    store.syncTracking(favStore.favorites, [], 2000)
    expect(store.tracked).toHaveLength(1)
    expect(store.tracked[0].newCount).toBe(2)
    expect(store.tracked[0].events).toHaveLength(1)
  })

  it('超 MAX_TRACKED 按最近活跃截断', () => {
    const store = useUpdatesStore()
    const favStore = useFavoriteStore()
    for (let i = 0; i < MAX_TRACKED + 10; i++) {
      favStore.addFavorite({ id: `v${i}`, name: `n${i}`, siteId: 's1', addedAt: i })
    }
    store.syncTracking(favStore.favorites, [], 9999)
    expect(store.tracked).toHaveLength(MAX_TRACKED)
    // 活跃度最低的最先被截掉
    expect(store.tracked.some(t => t.id === 'v0')).toBe(false)
  })
})

describe('diffTrackedItem', () => {
  const base: TrackedItem = {
    id: 'v1', siteId: 's1', name: '剧', addedAt: 0,
    lastEpisodeCount: 12, lastUpdateTime: 1000, lastCheckedAt: 5000,
    newCount: 0, events: [],
  }

  it('首检（lastCheckedAt=0）只建基线不生成事件', () => {
    expect(diffTrackedItem({ ...base, lastCheckedAt: 0 }, { episodeCount: 20, checkedAt: 9999 })).toBeNull()
  })

  it('集数增长 / updateTime 变新 → 事件；无变化 → null', () => {
    const grew = diffTrackedItem(base, { episodeCount: 14, checkedAt: 9999 })
    expect(grew).toMatchObject({ episodeCount: 14, timeSource: 'local' })
    const newer = diffTrackedItem(base, { episodeCount: 12, updateTime: 2000, checkedAt: 9999 })
    expect(newer).toMatchObject({ timeSource: 'site', updateTime: 2000 })
    expect(diffTrackedItem(base, { episodeCount: 12, updateTime: 1000, checkedAt: 9999 })).toBeNull()
  })

  it('集数缩水（源删集/线路换序）：不生成事件，基线只升不降', () => {
    // 缩水 + updateTime 变新：timeNewer 单独命中也不该出「共 N 集（变少）」的负向事件
    expect(diffTrackedItem(base, { episodeCount: 10, updateTime: 2000, checkedAt: 9999 })).toBeNull()
    // 纯缩水：无事件
    expect(diffTrackedItem(base, { episodeCount: 8, checkedAt: 9999 })).toBeNull()
  })

  it('timeSource=site 时 date 取站方时间；local 取检查日', () => {
    // 1725868800 = 2024-09-09 (UTC)；本地时区日期由 Date 计算，断言格式而非具体日
    const siteEv = diffTrackedItem(base, { episodeCount: 13, updateTime: 1725868800, checkedAt: 9999 })!
    expect(siteEv.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    const localEv = diffTrackedItem(base, { episodeCount: 13, checkedAt: 9999 })!
    expect(localEv.timeSource).toBe('local')
  })
})

describe('refreshUpdates（mock http 全链路）', () => {
  it('首检建基线不报新；二检集数增长 → 事件 + newCount；30 分钟节流生效', async () => {
    let episodeCount = 12
    let vodTime: number | undefined
    state.route = () => detailResp(episodeCount, vodTime)

    const favStore = useFavoriteStore()
    favStore.addFavorite({ id: 'v1', name: '剧', siteId: 's1', addedAt: 100 })

    const now1 = 1_000_000
    await refreshUpdates({ force: true, now: now1 })
    const store = useUpdatesStore()
    expect(store.tracked[0].lastEpisodeCount).toBe(12)
    expect(store.tracked[0].newCount).toBe(0)
    const callsAfterFirst = state.calls.length

    // 节流：30 分钟内不发请求
    await refreshUpdates({ now: now1 + 1000 })
    expect(state.calls.length).toBe(callsAfterFirst)

    // 出新集：12 → 14
    episodeCount = 14
    vodTime = 1700000000
    await refreshUpdates({ force: true, now: now1 + REFRESH_THROTTLE + 1000 })
    expect(store.tracked[0].newCount).toBe(1)
    expect(store.tracked[0].lastEpisodeCount).toBe(14)
    expect(store.tracked[0].events[0].timeSource).toBe('site')

    // markRead 清零
    store.markRead('v1', 's1')
    expect(store.tracked[0].newCount).toBe(0)
  })

  it('单源失败不阻塞、只记 lastCheckedAt；in-flight 期间重入被短路', async () => {
    state.route = (url) => {
      if (url.includes('ids=v1')) throw new Error('network dead')
      return detailResp(5)
    }
    const favStore = useFavoriteStore()
    favStore.addFavorite({ id: 'v1', name: '坏源剧', siteId: 's1', addedAt: 100 })
    // v2 走另一个 siteId？getAdapter 按 siteId 找源——两个 item 同源，需要不同源才能区分成败。
    // 简化：v1 失败（route throw），v2 用同源成功即可验证「失败不阻塞后续项」。
    favStore.addFavorite({ id: 'v2', name: '好剧', siteId: 's1', addedAt: 200 })

    await refreshUpdates({ force: true })
    const store = useUpdatesStore()
    const bad = store.tracked.find(t => t.id === 'v1')!
    const good = store.tracked.find(t => t.id === 'v2')!
    expect(bad.lastEpisodeCount).toBe(0) // 失败项无基线
    expect(bad.lastCheckedAt).toBeGreaterThan(0) // 但记了检查时间
    expect(good.lastEpisodeCount).toBe(5) // 后续项正常

    // in-flight 短路：refreshing=true 时重入直接返回
    store.refreshing = true
    const calls = state.calls.length
    await refreshUpdates({ force: true })
    expect(state.calls.length).toBe(calls)
    store.refreshing = false
  })

  it('markAllRead 清零全部角标', async () => {
    const store = useUpdatesStore()
    seedTracked({ id: 'a', newCount: 3 })
    seedTracked({ id: 'b', newCount: 1, siteId: 's1' })
    store.markAllRead()
    expect(store.tracked.every(t => t.newCount === 0)).toBe(true)
  })

  it('事件过期清理：超 14 天窗口的旧事件被清掉，但最新一条（index 0）豁免（Vue Proxy 下 e===event 恒 false 的坑）', async () => {
    state.route = () => detailResp(20, 1600000000)
    const favStore = useFavoriteStore()
    favStore.addFavorite({ id: 'v1', name: '剧', siteId: 's1', addedAt: 100 })

    // 首检建基线，随后模拟 15 轮「发现更新」（每轮 updateTime/集数递增）
    await refreshUpdates({ force: true, now: 1_000_000 })
    const store = useUpdatesStore()
    let eps = 20
    for (let round = 0; round < 15; round++) {
      eps += 1
      state.route = () => detailResp(eps, 1600000000 + (round + 1) * 86400)
      // 绕过节流：直接递增 now 到 30 分钟窗口之外
      await refreshUpdates({ force: true, now: 1_000_000 + (round + 1) * (REFRESH_THROTTLE + 1000) })
    }
    const item = store.tracked[0]
    // 15 轮模拟更新的日期都在 14 天窗口外（2020 年）→ 全部被过期清理，只剩豁免的 index 0
    expect(item.events.length).toBe(1)
    expect(item.events[0].episodeCount).toBe(eps)
  })

  it('ensureSchema：存储版本高于代码 → 弃读 + 清空', () => {
    const store = useUpdatesStore()
    seedTracked({ id: 'x' })
    store.schemaVersion = UPDATES_SCHEMA_VERSION + 5
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    store.ensureSchema()
    expect(store.tracked).toHaveLength(0)
    expect(store.schemaVersion).toBe(UPDATES_SCHEMA_VERSION)
    errSpy.mockRestore()
  })
})

// 节流窗口之外的时间偏移（30 分钟 + 1 秒）由 REFRESH_THROTTLE 导入提供
