import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  useUpdatesStore,
  refreshUpdates,
  diffTrackedItem,
  episodeCountFromPlayUrls,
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

/** 多线路 detail（MacCMS $$$$ 分隔线路），验证集数取全部线路最大值 */
function multiRouteResp(routeCounts: number[], vodTime?: number) {
  const from = routeCounts.map((_, i) => `线路${i}`).join('$$$')
  const urls = routeCounts
    .map((n, i) => Array.from({ length: n }, (_, k) => `第${k + 1}集$https://u/${i}-${k}.m3u8`).join('#'))
    .join('$$$')
  return {
    statusCode: 200,
    data: {
      code: 1,
      list: [{ vod_id: 1, vod_name: '剧', vod_time: vodTime, vod_remarks: '', vod_play_from: from, vod_play_url: urls }],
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

  it('集数增长 → 事件；纯时间变新（重刮噪音）→ null；无变化 → null', () => {
    const grew = diffTrackedItem(base, { episodeCount: 14, checkedAt: 9999 })
    expect(grew).toMatchObject({ episodeCount: 14, timeSource: 'local' })
    // 集数没涨只有 vod_time 变新：采集站批量重刮会刷 vod_time，不再单独生成事件（防噪音）
    expect(diffTrackedItem(base, { episodeCount: 12, updateTime: 2000, checkedAt: 9999 })).toBeNull()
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

describe('episodeCountFromPlayUrls', () => {
  const seg = (name: string) => `${name}$https://u/x.m3u8`

  it('取全部线路的集数形分段最大值，花絮/预告线路不计入', () => {
    expect(episodeCountFromPlayUrls([
      [seg('第1集'), seg('第2集')],
      [seg('花絮1'), seg('花絮2'), seg('花絮3')],
    ])).toBe(2)
    expect(episodeCountFromPlayUrls([
      [seg('01'), seg('02'), seg('03')],
      [seg('预告A')],
    ])).toBe(3)
  })

  it('无集数形分段时回退整条 length 最大值；空/undefined 为 0', () => {
    expect(episodeCountFromPlayUrls([[seg('HD中字')], [seg('蓝光'), seg('预告')]])).toBe(2)
    expect(episodeCountFromPlayUrls([[seg('01'), seg('02')]])).toBe(2)
    expect(episodeCountFromPlayUrls([])).toBe(0)
    expect(episodeCountFromPlayUrls(undefined)).toBe(0)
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

  it('纯时间变新（重刮噪音）不生成事件，但基线上抛；后续集数增长仍照常检出', async () => {
    let episodeCount = 12
    let vodTime: number | undefined = 1700000000
    state.route = () => detailResp(episodeCount, vodTime)

    const favStore = useFavoriteStore()
    favStore.addFavorite({ id: 'v1', name: '剧', siteId: 's1', addedAt: 100 })
    const store = useUpdatesStore()

    const now1 = 1_000_000
    await refreshUpdates({ force: true, now: now1 }) // 首检建基线
    expect(store.tracked[0].newCount).toBe(0)

    // 重刮：只有 vod_time 变新 → 无事件、无角标，但 lastUpdateTime 基线仍上移
    vodTime = 1700000100
    await refreshUpdates({ force: true, now: now1 + REFRESH_THROTTLE + 1000 })
    expect(store.tracked[0].newCount).toBe(0)
    expect(store.tracked[0].events).toHaveLength(0)
    expect(store.tracked[0].lastUpdateTime).toBe(1700000100)

    // 真更新：集数 12 → 13，vodTime 不再变新也照样检出
    episodeCount = 13
    await refreshUpdates({ force: true, now: now1 + 2 * (REFRESH_THROTTLE + 1000) })
    expect(store.tracked[0].newCount).toBe(1)
    expect(store.tracked[0].events[0].episodeCount).toBe(13)
  })

  it('集数取全部线路最大值：只有非首线路更新也能检出', async () => {
    let counts = [12, 12]
    state.route = () => multiRouteResp(counts)

    const favStore = useFavoriteStore()
    favStore.addFavorite({ id: 'v1', name: '剧', siteId: 's1', addedAt: 100 })
    const store = useUpdatesStore()

    const now1 = 1_000_000
    await refreshUpdates({ force: true, now: now1 })
    expect(store.tracked[0].lastEpisodeCount).toBe(12)

    // 只有第二条线路更到 14：只数首线路的旧逻辑检不出，max 逻辑照常检出
    counts = [12, 14]
    await refreshUpdates({ force: true, now: now1 + REFRESH_THROTTLE + 1000 })
    expect(store.tracked[0].newCount).toBe(1)
    expect(store.tracked[0].lastEpisodeCount).toBe(14)
  })

  it('花絮线路条数多于正片时不抬基线（防静默漏检），正片增长仍检出', async () => {
    state.route = () => {
      const zheng = Array.from({ length: 12 }, (_, k) => `第${k + 1}集$https://u/a-${k}.m3u8`).join('#')
      const hua = Array.from({ length: 30 }, (_, k) => `花絮${k + 1}$https://u/b-${k}.m3u8`).join('#')
      return {
        statusCode: 200,
        data: { code: 1, list: [{ vod_id: 1, vod_name: '剧', vod_time: 1700000000, vod_remarks: '', vod_play_from: '正片$$$花絮', vod_play_url: `${zheng}$$$${hua}` }] },
      }
    }
    const favStore = useFavoriteStore()
    favStore.addFavorite({ id: 'v1', name: '剧', siteId: 's1', addedAt: 100 })
    const store = useUpdatesStore()

    const now1 = 1_000_000
    await refreshUpdates({ force: true, now: now1 })
    // 旧 max 逻辑会记 30 抬高基线；按集数形分段过滤后正确记 12
    expect(store.tracked[0].lastEpisodeCount).toBe(12)

    state.route = () => {
      const zheng = Array.from({ length: 13 }, (_, k) => `第${k + 1}集$https://u/a-${k}.m3u8`).join('#')
      const hua = Array.from({ length: 30 }, (_, k) => `花絮${k + 1}$https://u/b-${k}.m3u8`).join('#')
      return {
        statusCode: 200,
        data: { code: 1, list: [{ vod_id: 1, vod_name: '剧', vod_time: 1700000000, vod_remarks: '', vod_play_from: '正片$$$花絮', vod_play_url: `${zheng}$$$${hua}` }] },
      }
    }
    await refreshUpdates({ force: true, now: now1 + REFRESH_THROTTLE + 1000 })
    expect(store.tracked[0].newCount).toBe(1)
    expect(store.tracked[0].lastEpisodeCount).toBe(13)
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

describe('追番状态机（批次 F）', () => {
  it('v1→v2 迁移：旧记录缺 status 补 watching，既有字段原样保留；脏值归一', () => {
    const store = useUpdatesStore()
    store.tracked = [
      { ...seedTracked({ id: 'a' }), status: undefined },
      { ...seedTracked({ id: 'b' }) },
    ] as any
    store.tracked[0].status = 'garbage' as any
    store.schemaVersion = 1
    store.ensureSchema()
    expect(store.schemaVersion).toBe(2)
    expect(store.tracked.every(t => t.status === 'watching')).toBe(true)
  })

  it('setStatus / cycleStatus：定向设置与四态循环；syncTracking 保留既有 status', () => {
    const store = useUpdatesStore()
    const favStore = useFavoriteStore()
    favStore.addFavorite({ id: 'v1', name: 'A', siteId: 's1', addedAt: 100 })
    store.syncTracking(favStore.favorites, [], 1000)
    expect(store.tracked[0].status).toBe('watching') // 新建项显式落 watching

    store.setStatus('v1', 's1', 'done')
    expect(store.tracked[0].status).toBe('done')

    store.cycleStatus('v1', 's1') // done → dropped
    expect(store.tracked[0].status).toBe('dropped')
    store.cycleStatus('v1', 's1') // dropped → want
    store.cycleStatus('v1', 's1') // want → watching
    expect(store.tracked[0].status).toBe('watching')

    // 重新同步（收藏未变）：status 不被重置
    store.setStatus('v1', 's1', 'want')
    store.syncTracking(favStore.favorites, [], 2000)
    expect(store.tracked[0].status).toBe('want')
  })

  it('dropped 项不进刷新（不拉详情）；watching 项照常', async () => {
    const store = useUpdatesStore()
    const favStore = useFavoriteStore()
    const siteStore = useSiteStore()
    siteStore.addSite({ id: 's1', name: '源1', url: 'https://src.invalid/api.php/provide/vod', type: 't1', enabled: true })
    favStore.addFavorite({ id: 'v1', name: '追的剧', siteId: 's1', addedAt: 100 })
    favStore.addFavorite({ id: 'v2', name: '弃的剧', siteId: 's1', addedAt: 100 })
    store.syncTracking(favStore.favorites, [], 1000)
    store.setStatus('v2', 's1', 'dropped')

    state.calls = []
    state.route = () => detailResp(10)
    await refreshUpdates({ force: true, now: 5000 })
    // 仅 v1（watching）拉一次 detail 建基线；v2（dropped）零请求
    expect(state.calls).toHaveLength(1)
  })
})

// 节流窗口之外的时间偏移（30 分钟 + 1 秒）由 REFRESH_THROTTLE 导入提供
