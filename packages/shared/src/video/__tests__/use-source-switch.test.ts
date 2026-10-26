import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

// stub adapter 按 siteId 分发：siteA 同名精确 + 集名标准；siteB 包含命中 + detail 抛网络错；
// siteC 无 detail 能力；cur 为当前源（搜索时应被排除）
vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const searchCap = { categories: false, list: false, detail: true, playUrl: false, search: true }
  const stubAdapters: Record<string, any> = {
    cur: { capabilities: { ...searchCap, detail: false }, search: async () => ({ page: 1, pageCount: 1, total: 0, list: [] }) },
    siteA: {
      capabilities: searchCap,
      search: async () => ({
        page: 1, pageCount: 1, total: 2,
        list: [
          { id: 'a1', name: '庆余年', year: '2019' },
          { id: 'a2', name: '完全无关的纪录片', year: '2020' },
        ],
      }),
      getVideoDetail: async (id: string) => ({
        id, name: '庆余年', year: '2019',
        playFlags: ['线路1'],
        playUrls: [['第01集$url1', '第02集$url2', '第03集$url3']],
      }),
    },
    siteB: {
      capabilities: searchCap,
      search: async () => ({
        page: 1, pageCount: 1, total: 1,
        list: [{ id: 'b1', name: '庆余年 第二季', originName: 'Joy of Life 2', year: '2024' }],
      }),
      getVideoDetail: async () => {
        throw new Error('network boom')
      },
    },
    siteC: {
      capabilities: { ...searchCap, detail: false },
      search: async () => ({
        page: 1, pageCount: 1, total: 1,
        list: [{ id: 'c1', name: '庆余年', year: '2019' }],
      }),
    },
  }
  return { ...actual, createAdapter: (site: { id: string }) => stubAdapters[site.id] ?? null }
})

import { useSourceSwitch, scoreVideoMatch, sortCandidatesBySpeed } from '../composables/useSourceSwitch'
import { episodeUrlOf, parseEpisodeEntry } from '../utils/pick-flag'
import { useSiteStore } from '../stores/site'

describe('pick-flag 集条目共享解析（防多副本漂移）', () => {
  it('episodeUrlOf：无 $ 整串即 URL；URL 含字面 $ 完整保留（indexOf 口径）', () => {
    expect(episodeUrlOf('https://x/a.m3u8')).toBe('https://x/a.m3u8')
    // split('$')[1] 会把 sign 后段截掉——测速与集对齐必须同口径
    expect(episodeUrlOf('第01集$https://x/index.m3u8?sign=ab$c')).toBe('https://x/index.m3u8?sign=ab$c')
  })

  it('parseEpisodeEntry：name+url 对齐；无 $ 时 name 用 fallback、整串即 URL', () => {
    expect(parseEpisodeEntry('第02集$u2', '第X集')).toEqual({ name: '第02集', url: 'u2' })
    expect(parseEpisodeEntry('u-only', '第1集')).toEqual({ name: '第1集', url: 'u-only' })
  })
})

describe('scoreVideoMatch 片名打分', () => {
  it('精确 / 包含 / 原名 / 无交集 四档', () => {
    expect(scoreVideoMatch('庆余年', { name: '庆余年' })).toBe(100)
    // cleanTmdbKeyword 把「第二季」当噪声剥掉后归一化精确相等（100），季不一致再罚 10
    expect(scoreVideoMatch('庆余年', { name: '庆余年 第二季' })).toBe(90)
    expect(scoreVideoMatch('庆余年', { name: '别的名字', originName: '庆余年' })).toBe(65 + 15)
    expect(scoreVideoMatch('庆余年', { name: '毫不相干' })).toBe(0)
  })

  it('年份一致加分', () => {
    expect(scoreVideoMatch('庆余年', { name: '庆余年', year: '2019' }, '2019')).toBe(115)
    expect(scoreVideoMatch('庆余年', { name: '庆余年', year: '2019' }, '2024')).toBe(100)
  })

  it('季一致性：目标带季时，同季加分 / 基础作与错季降权', () => {
    expect(scoreVideoMatch('庆余年 第二季', { name: '庆余年第二季' })).toBe(100 + 5)
    expect(scoreVideoMatch('庆余年 第二季', { name: '庆余年' })).toBe(100 - 20)
    expect(scoreVideoMatch('庆余年 第二季', { name: '庆余年 第三季' })).toBe(100 - 30)
    // 第一季 vs 无标记基础作视为同一季，不罚
    expect(scoreVideoMatch('庆余年 第一季', { name: '庆余年' })).toBe(100)
    // 中文数字「十」可解析（「第十季」此前会逃过错季罚分）
    expect(scoreVideoMatch('庆余年 第十季', { name: '庆余年 第九季' })).toBe(100 - 30)
  })

  it('归一化：空白/大小写不影响精确命中', () => {
    expect(scoreVideoMatch('庆 余 年', { name: '庆余年' })).toBe(100)
  })
})

describe('useSourceSwitch', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const siteStore = useSiteStore()
    siteStore.importSites([
      { id: 'cur', name: '当前源', url: 'https://cur.invalid', type: 't1', enabled: true },
      { id: 'siteA', name: 'A 站', url: 'https://a.invalid', type: 't1', enabled: true },
      { id: 'siteB', name: 'B 站', url: 'https://b.invalid', type: 't1', enabled: true },
      { id: 'siteC', name: 'C 站', url: 'https://c.invalid', type: 't1', enabled: true },
    ])
    siteStore.setCurrentSite('cur')
  })

  it('searchAlternatives：排除当前源、过滤 0 分、按分数降序', async () => {
    const { searchAlternatives } = useSourceSwitch()
    const list = await searchAlternatives({ title: '庆余年', excludeSiteId: 'cur' })

    // siteA '庆余年'(100) + siteC '庆余年'(100) 命中，siteB 包含(70)，a2 无交集被滤掉
    expect(list.map(c => c.siteId)).toEqual(['siteA', 'siteC', 'siteB'])
    expect(list[0].siteName).toBe('A 站')
    expect(list.every(c => c.siteId !== 'cur')).toBe(true)
  })

  it('loadSwitchTarget：集名精确对齐', async () => {
    const { searchAlternatives, loadSwitchTarget } = useSourceSwitch()
    const [candidate] = await searchAlternatives({ title: '庆余年', excludeSiteId: 'cur' })
    const target = await loadSwitchTarget(candidate, { name: '第02集', index: 1 })
    expect(target?.episodeIndex).toBe(1)
    expect(target?.episodeName).toBe('第02集')
    expect(target?.flagIndex).toBe(0)
    expect(target?.detail.playUrls[0]).toHaveLength(3)
  })

  it('loadSwitchTarget：零填充差异按集号对齐（第2集 → 第02集）', async () => {
    const { searchAlternatives, loadSwitchTarget } = useSourceSwitch()
    const [candidate] = await searchAlternatives({ title: '庆余年', excludeSiteId: 'cur' })
    const target = await loadSwitchTarget(candidate, { name: '第2集', index: 1 })
    expect(target?.episodeIndex).toBe(1)
  })

  it('loadSwitchTarget：集名无匹配时沿用下标并钳到最后一集', async () => {
    const { searchAlternatives, loadSwitchTarget } = useSourceSwitch()
    const [candidate] = await searchAlternatives({ title: '庆余年', excludeSiteId: 'cur' })
    const target = await loadSwitchTarget(candidate, { name: '不存在的集名', index: 99 })
    expect(target?.episodeIndex).toBe(2)
  })

  it('loadSwitchTarget：detail 请求失败 / 无 detail 能力 → null', async () => {
    const { searchAlternatives, loadSwitchTarget } = useSourceSwitch()
    const list = await searchAlternatives({ title: '庆余年', excludeSiteId: 'cur' })
    const siteB = list.find(c => c.siteId === 'siteB')!
    const siteC = list.find(c => c.siteId === 'siteC')!
    await expect(loadSwitchTarget(siteB)).resolves.toBeNull()
    await expect(loadSwitchTarget(siteC)).resolves.toBeNull()
  })

  it('measureCandidates（批次 C）：ok 计时 + 集数 + 首集地址；失败收敛不抛；预中止返回空', async () => {
    const { searchAlternatives, measureCandidates } = useSourceSwitch()
    const list = await searchAlternatives({ title: '庆余年', excludeSiteId: 'cur' })
    const siteA = list.find(c => c.siteId === 'siteA')!
    const siteB = list.find(c => c.siteId === 'siteB')!
    const siteC = list.find(c => c.siteId === 'siteC')!

    const measures = await measureCandidates([siteA, siteB, siteC])
    const mA = measures.get(`${siteA.siteId}|${siteA.video.id}`)!
    const mB = measures.get(`${siteB.siteId}|${siteB.video.id}`)!
    const mC = measures.get(`${siteC.siteId}|${siteC.video.id}`)!
    // siteA：详情正常 → ok + 3 集 + 首集地址（第01集$url1 → url1）
    expect(mA.ok).toBe(true)
    expect(mA.episodes).toBe(3)
    expect(mA.playUrl).toBe('url1')
    expect(typeof mA.ms).toBe('number')
    // siteB：detail 抛网络错 → 失败收敛
    expect(mB.ok).toBe(false)
    expect(mB.error).toBe('network boom')
    // siteC：无 detail 能力 → 失败收敛
    expect(mC.ok).toBe(false)
    expect(mC.error).toContain('不支持')
    // 预先中止 → 全部跳过
    const aborted = new AbortController()
    aborted.abort()
    expect(await measureCandidates([siteA], { signal: aborted.signal })).toEqual(new Map())
  })

  it('measureCandidates：ok 附带 detail（点击切换透传复用，免重复请求）', async () => {
    const { searchAlternatives, measureCandidates } = useSourceSwitch()
    const [candidate] = await searchAlternatives({ title: '庆余年', excludeSiteId: 'cur' })
    const measures = await measureCandidates([candidate])
    const m = measures.get(`${candidate.siteId}|${candidate.video.id}`)!
    expect(m.ok).toBe(true)
    expect(m.detail?.name).toBe('庆余年')
    expect(m.detail?.playUrls[0]).toHaveLength(3)
  })

  it('loadSwitchTarget：透传测速 detail 跳过重复 getVideoDetail（集数对齐用透传数据）', async () => {
    const { searchAlternatives, loadSwitchTarget } = useSourceSwitch()
    const [candidate] = await searchAlternatives({ title: '庆余年', excludeSiteId: 'cur' })
    // stub 重新拉只会给 3 集——拿到 4 集 = 用了透传数据，没走网络
    const preloaded = {
      id: candidate.video.id, name: '庆余年', year: '2019',
      playFlags: ['线路1'],
      playUrls: [['第01集$u1', '第02集$u2', '第03集$u3', '第04集$u4']],
    } as any
    const target = await loadSwitchTarget(candidate, { name: '第03集', index: 2 }, preloaded)
    expect(target?.detail.playUrls[0]).toHaveLength(4)
    expect(target?.episodeIndex).toBe(2)
    expect(target?.episodeName).toBe('第03集')
  })

  it('sortCandidatesBySpeed（批次 C）：ok 按耗时升序 → 失败有集数垫底 → 其余最后；稳定', async () => {
    const { searchAlternatives } = useSourceSwitch()
    const list = await searchAlternatives({ title: '庆余年', excludeSiteId: 'cur' })
    const bySite = (id: string) => list.find(c => c.siteId === id)!
    const mk = (siteId: string, m: any) => [`${siteId}|${bySite(siteId).video.id}`, m] as const

    const measures = new Map([
      mk('siteA', { ok: true, ms: 900, episodes: 3 }),
      mk('siteB', { ok: false, error: '超时', episodes: 3 }), // 失败但有集数 → 垫底可切
      mk('siteC', { ok: true, ms: 120, episodes: 2 }),
    ])
    const sorted = sortCandidatesBySpeed(list, measures)
    // siteC(120ms) → siteA(900ms) → siteB（失败有集数）；「a2 无交集」不在 list
    expect(sorted.map(c => c.siteId)).toEqual(['siteC', 'siteA', 'siteB'])
    // 无测速结果 → 保持原匹配分序
    expect(sortCandidatesBySpeed(list, new Map()).map(c => c.siteId)).toEqual(list.map(c => c.siteId))
  })
})
