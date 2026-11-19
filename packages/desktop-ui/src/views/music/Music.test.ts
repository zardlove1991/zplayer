// @vitest-environment happy-dom
// 音乐库 v2 首页挂载测试：七段编排（问候/hero/最近在听/为你推荐/排行榜/歌手/MV）+ EQ 一致性 + hero CTA 语义。
// mock 面（照 MusicSearchField.test 惯例 + 计划自审 S3）：shared/music 半真（真 store 假网络）、
// useMusicPlayer facade 整体 mock（避开音频引擎）、useSharePoster/webdav/platform mock。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({ push: vi.fn(), playSong: vi.fn(), togglePlay: vi.fn() }))

vi.mock('@zplayer/shared/music', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/music')>()
  return {
    ...actual,
    // 假网络：浏览数据全走桩
    getHotPlaylists: vi.fn(async () => Array.from({ length: 12 }, (_, i) => ({
      id: `pl${i}`, name: `歌单${i}`, cover: '', trackCount: 10, source: 'netease', playCount: 150000,
    }))),
    getTopLists: vi.fn(async () => [
      { id: '19723756', name: '飙升榜', cover: '', trackCount: 99, source: 'netease' },
      { id: '2884035', name: '新歌榜', cover: '', trackCount: 99, source: 'netease' },
      { id: '3778678', name: '热歌榜', cover: '', trackCount: 99, source: 'netease' },
    ]),
    getHotSongs: vi.fn(async (_s: string, n: number, id?: number) => Array.from({ length: n }, (_, i) => ({
      id: `${id}-${i}`, title: `歌${i}`, artist: '歌手', album: '专辑', cover: '', duration: 200, source: 'netease',
    }))),
    getHotArtists: vi.fn(async () => Array.from({ length: 30 }, (_, i) => ({
      id: `ar${i}`, name: `歌手${i}`, avatar: '', songCount: 50, albumCount: 5, source: 'netease',
    }))),
    getMvList: vi.fn(async () => ({ mvs: Array.from({ length: 10 }, (_, i) => ({
      id: `mv${i}`, name: `MV${i}`, artist: '歌手', cover: '', duration: 200, source: 'netease',
    } as any)), hasMore: false })),
    resolveMusicSource: () => 'netease',
    getMusicAdapter: () => undefined,
  }
})

vi.mock('@/composables/useMusicPlayer', () => {
  const state = reactive({ currentSong: null as any, playing: false })
  const player = { musicStore: state, playSong: mocks.playSong, togglePlay: mocks.togglePlay }
  return {
    useMusicPlayer: () => player,
    resolveMusicForShare: vi.fn(async () => ({ url: 'https://x', lyric: '' })),
  }
})

vi.mock('@/composables/useSharePoster', () => ({ useSharePoster: () => ({ openShare: vi.fn(async () => {}) }) }))
vi.mock('@/utils/webdav', () => ({ scheduleDataSync: vi.fn() }))
vi.mock('@/platform/current', () => ({
  getDesktopPlatform: () => ({
    capabilities: { legacyServices: true, forceNetworkBridge: false, multiWindow: false, globalShortcuts: true, videoCache: true },
  }),
}))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useRouter: () => ({ push: mocks.push }),
    useRoute: () => reactive({ path: '/music', query: {} }),
    RouterLink: RouterLinkStub,
  }
})

import Music from './Music.vue'
import { useMusicHistoryStore, useMusicFavoriteStore } from '@zplayer/shared/music'
import { useMusicSearchTrigger } from '@/composables/useMusicSearchTrigger'
import { clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'

let wrapper: ReturnType<typeof mount> | undefined

function noonToday(): number {
  const d = new Date(); d.setHours(12, 30, 0, 0); return d.getTime();
}

function song(over: Partial<any> = {}) {
  return { id: 's1', title: '消愁', artist: '毛不易', album: '平凡的一天', cover: '', duration: 261, source: 'netease', ...over }
}

beforeEach(() => {
  setActivePinia(createPinia())
  mocks.push.mockReset()
  const bus = useMusicSearchTrigger()
  bus.keyword.value = ''
  bus.hasSubmitted.value = false
  bus.registerSearcher(null)
})

afterEach(async () => {
  wrapper?.unmount()
  wrapper = undefined
  useMusicSearchTrigger().registerSearcher(null)
  clearPageNav()
})

async function mountMusic() {
  wrapper = mount(Music, {
    global: {
      stubs: { RouterLink: RouterLinkStub },
    },
  })
  await flushPromises()
  return wrapper
}

it('七段编排：问候/hero/最近在听/为你推荐/排行榜/歌手/MV 全渲染', async () => {
  const historyStore = useMusicHistoryStore()
  const favoriteStore = useMusicFavoriteStore()
  favoriteStore.favorites.unshift({ ...song(), addedAt: Date.now() } as any)
  historyStore.history.unshift({ ...song(), playedAt: noonToday() } as any)
  const wrapper2 = await mountMusic()
  expect(wrapper2.find('.g-hi').text()).toMatch(/好|夜深了/)
  expect(wrapper2.find('.hero-label').text()).toBe('继续收听')
  expect(wrapper2.find('.hero-title').text()).toBe('消愁')
  expect(wrapper2.find('.hero-cta').text()).toContain('继续播放')
  // 最近在听：头卡 + 1 历史卡（含相对时间）
  expect(wrapper2.find('.fav-card').exists()).toBe(true)
  expect(wrapper2.findAll('.recent-card')).toHaveLength(1)
  expect(wrapper2.find('.recent-time').text()).toContain('今天')
  // 浏览段
  expect(wrapper2.findAll('.pw-card')).toHaveLength(12)
  expect(wrapper2.findAll('.chart')).toHaveLength(3)
  expect(wrapper2.findAll('.ch-row')).toHaveLength(15)
  expect(wrapper2.findAll('.artist')).toHaveLength(12)
  expect(wrapper2.findAll('.mv-card')).toHaveLength(10)
  wrapper2.unmount()
})

it('在播 EQ 一致性：EQ 只出现在 currentSong 所在的最近在听卡与榜单行', async () => {
  const state = (await import('@/composables/useMusicPlayer')).useMusicPlayer().musicStore
  const historyStore = useMusicHistoryStore()
  historyStore.history.unshift(
    { ...song({ id: 'b1', title: '起风了' }), playedAt: noonToday() } as any,
    { ...song(), playedAt: noonToday() } as any,
  )
  // currentSong = 起风了（history[1] 位）且 playing
  state.currentSong = song({ id: 'b1', title: '起风了' })
  state.playing = true
  const wrapper2 = await mountMusic()
  // 最近在听 rail 恰好 1 个 EQ（起风了卡）
  expect(wrapper2.findAll('.recent-card .eq')).toHaveLength(1)
  // 起风了不在榜单 → 榜单 0 EQ（一致性红线）
  expect(wrapper2.findAll('.chart .eq')).toHaveLength(0)
  wrapper2.unmount()
})

it('hero CTA 语义：当前曲 === hero 曲 → togglePlay；不同曲 → playSong', async () => {
  const state = (await import('@/composables/useMusicPlayer')).useMusicPlayer().musicStore
  const historyStore = useMusicHistoryStore()
  historyStore.history.unshift({ ...song(), playedAt: noonToday() } as any)
  const w = await mountMusic()
  // 不同曲 → playSong(heroSong, historyList)
  state.currentSong = song({ id: 'other' })
  await w.find('.hero-cta').trigger('click')
  expect(mocks.playSong).toHaveBeenCalledWith(
    expect.objectContaining({ id: 's1' }),
    expect.any(Array),
  )
  // 同曲暂停中 → togglePlay
  state.currentSong = song()
  state.playing = false
  await w.find('.hero-cta').trigger('click')
  expect(mocks.togglePlay).toHaveBeenCalled()
  w.unmount()
})

it('无历史回退：hero 变 featured（为你精选歌单）+ CTA 文案播放歌单', async () => {
  const w = await mountMusic()
  expect(w.find('.hero-label').text()).toBe('为你精选')
  expect(w.find('.hero-cta').text()).toContain('播放歌单')
  w.unmount()
})

it('favorites 空态：头卡隐藏，rail 仍随历史渲染', async () => {
  const historyStore = useMusicHistoryStore()
  historyStore.history.unshift({ ...song(), playedAt: Date.now() } as any)
  const w = await mountMusic()
  // favorites 空 → 头卡不渲染；历史卡照常渲染
  expect(w.find('.fav-card').exists()).toBe(false)
  expect(w.findAll('.recent-card')).toHaveLength(1)
  w.unmount()
})
