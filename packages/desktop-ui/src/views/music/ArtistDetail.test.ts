// @vitest-environment happy-dom
// 歌手详情页 v2 挂载测试：hero 拼贴墙 / 渐进披露表 / 滚动自动加载形态 / 三视图切换 / 在播 EQ 一致性。
// mock 面：shared/music 半真（真编排+真 store，假 adapter 网络）、useMusicPlayer facade 整体 mock。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  playSong: vi.fn(),
  togglePlay: vi.fn(),
  route: { path: '/music/artist', query: { source: 'netease', id: '9272', name: '孙燕姿', avatar: '' } as Record<string, any> },
}))

function makeSong(i: number) {
  return {
    id: `s${i}`, title: `歌${i}`, artist: '孙燕姿', album: `专辑${i % 6}`, cover: `https://x/${i}.jpg`,
    duration: 200, source: 'netease', vip: i % 3 === 0, mvId: i % 4 === 0 ? `mv${i}` : undefined,
  }
}

vi.mock('@zplayer/shared/music', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/music')>()
  const songs = Array.from({ length: 60 }, (_, i) => makeSong(i))
  const adapter = {
    getDisplayName: () => '网易云音乐',
    getArtistSongs: vi.fn(async () => ({ songs, total: 609, nextOffset: undefined })),
    getArtistMvs: vi.fn(async () => ({
      mvs: Array.from({ length: 6 }, (_, i) => ({ id: `mv${i}`, name: `MV${i}`, artist: '孙燕姿', cover: '', duration: 200 })),
      hasMore: false,
    })),
  }
  return {
    ...actual,
    getMusicAdapter: vi.fn(() => adapter),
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
  getDesktopPlatform: () => ({ capabilities: { legacyServices: true } }),
}))
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useRouter: () => ({ push: mocks.push, back: vi.fn() }),
    useRoute: () => reactive(mocks.route),
    RouterLink: RouterLinkStub,
  }
})

import ArtistDetail from './ArtistDetail.vue'
import { useMusicHistoryStore, useMusicFavoriteStore } from '@zplayer/shared/music'

let wrapper: ReturnType<typeof mount> | undefined

beforeEach(() => {
  setActivePinia(createPinia())
  mocks.push.mockReset()
  mocks.playSong.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

async function mountArtist() {
  wrapper = mount(ArtistDetail, {
    global: { stubs: { RouterLink: RouterLinkStub, Teleport: true } },
  })
  await flushPromises()
  await flushPromises()
  return wrapper
}

it('hero 动态网格墙 + 大字 + 白钮 + 工具行全渲染', async () => {
  const w = await mountArtist()
  // GridMotion 墙容器（happy-dom 无尺寸 → 内部 plane 不渲染，只断言挂载）
  expect(w.find('.hero-wall.gm-root').exists()).toBe(true)
  expect(w.find('.hero-name').text()).toBe('孙燕姿')
  expect(w.find('.hero-cta').text()).toContain('播放全部')
  expect(w.findAll('.artist-tab')).toHaveLength(3)
  // MV 数量首屏即预取（不需要先点进 MV 视图才出现数字）
  expect(w.findAll('.artist-tab')[2].text()).toContain('6')
  // 渐进披露表：首批 30 行 + 尾部骨架 3 行 + 微尾注
  expect(w.findAll('.st-row')).toHaveLength(30)
  expect(w.findAll('.st-skel')).toHaveLength(3)
  expect(w.find('.st-foot').text()).toContain('共 60 首')
  w.unmount()
})

it('在播 EQ 一致性：playing 行恰好一个，EQ 在封面角', async () => {
  const state = (await import('@/composables/useMusicPlayer')).useMusicPlayer().musicStore
  const w = await mountArtist()
  state.currentSong = { ...makeSong(2), source: 'netease' }
  state.playing = true
  await flushPromises()
  expect(w.findAll('.st-row.playing')).toHaveLength(1)
  expect(w.find('.st-row.playing .st-cv .eq').exists()).toBe(true)
  w.unmount()
})

it('专辑 / MV 视图切换', async () => {
  const w = await mountArtist()
  // 专辑：按专辑名分组 6 组
  await w.findAll('.artist-tab')[1].trigger('click')
  await flushPromises()
  expect(w.findAll('.album-grid > *')).toHaveLength(6)
  // MV：切 tab 拉首屏
  await w.findAll('.artist-tab')[2].trigger('click')
  await flushPromises()
  expect(w.findAll('.mv-grid .mv-card')).toHaveLength(6)
  w.unmount()
})

it('收藏按钮走 favoriteStore.toggle（经页面接线）', async () => {
  const favoriteStore = useMusicFavoriteStore()
  const w = await mountArtist()
  expect(favoriteStore.favorites.length).toBe(0)
  // 第 2 行首图标=收藏（第 1 行 song0 带 mvId 首图标=MV）
  await w.findAll('.st-row')[1].find('.act-ic').trigger('click')
  expect(favoriteStore.favorites.length).toBe(1)
  w.unmount()
})
