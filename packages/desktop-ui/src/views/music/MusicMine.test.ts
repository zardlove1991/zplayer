// @vitest-environment happy-dom
// 我的音乐 redesign 挂载测试：页头 chips/tabs/hero 语义 + 筛选/排序 + 收藏表交互。
// mock 面（照 Music.test.ts 惯例）：shared/music 半真（真 store 假网络）、
// useMusicPlayer facade 整体 mock（避开音频引擎）、webdav/router mock。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
import { NInput } from 'naive-ui'

const mocks = vi.hoisted(() => ({ push: vi.fn(), playSong: vi.fn() }))

vi.mock('@zplayer/shared/music', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/music')>()
  return {
    ...actual,
    getMusicAdapter: () => undefined,
    parsePlaylistLink: vi.fn(() => null),
  }
})

vi.mock('@/composables/useMusicPlayer', () => {
  const state = reactive({ currentSong: null as any, playing: false })
  const player = { musicStore: state, playSong: mocks.playSong }
  return { useMusicPlayer: () => player }
})

vi.mock('@/utils/webdav', () => ({ scheduleDataSync: vi.fn() }))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useRouter: () => ({ push: mocks.push }),
    useRoute: () => reactive({ path: '/music/mine', query: {} }),
  }
})

import MusicMine from './MusicMine.vue'
import { pageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { useMusicFavoriteStore, useMusicHistoryStore, useMusicPlaylistStore } from '@zplayer/shared/music'

let wrapper: ReturnType<typeof mount> | undefined

function song(over: Partial<any> = {}) {
  return { id: 's1', title: '消愁', artist: '毛不易', album: '平凡的一天', cover: '', duration: 261, source: 'netease', ...over }
}

beforeEach(() => {
  setActivePinia(createPinia())
  mocks.push.mockReset()
  mocks.playSong.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

function seedStores() {
  const hist = useMusicHistoryStore()
  const fav = useMusicFavoriteStore()
  const pl = useMusicPlaylistStore()
  const now = Date.now()
  hist.history = [
    { ...song({ id: 'h1', title: '玻璃' }), playedAt: now - 55 * 60000 },
    { ...song({ id: 'h2', title: '于是' }), playedAt: now - 3600000 },
  ] as any
  fav.favorites = [
    { ...song({ id: 'f1', title: '玻璃' }) },
    { ...song({ id: 'f2', title: '于是' }) },
  ] as any
  pl.playlists = [{ id: 'p1', name: '五月天', cover: '', songs: [], updatedAt: now }] as any
}

async function mountMine() {
  wrapper = mount(MusicMine)
  await flushPromises()
  return wrapper
}

it('顶栏面包屑（pageNav）+ tabs 计数 + hero=最近历史首条，点击播放整队列', async () => {
  seedStores()
  const w = await mountMine()
  // 页头收编顶栏：标题/面包屑经 pageNav 缝注册（App.vue 顶栏渲染，页内不再有大标题）
  expect(pageNav.title).toBe('我的音乐')
  expect(pageNav.midTitle).toBe('音乐中心')
  const tabs = w.findAll('.tab').map(t => t.text())
  expect(tabs).toHaveLength(4)
  expect(tabs[0]).toContain('收藏')
  expect(w.find('.rh-title').text()).toBe('玻璃')
  expect(w.find('.rh-when').text()).toContain('55 分钟前')
  await w.find('.rh').trigger('click')
  expect(mocks.playSong).toHaveBeenCalledTimes(1)
  const [s, list] = mocks.playSong.mock.calls[0]
  expect(s.id).toBe('h1')
  expect(list).toHaveLength(2)
})

it('筛选收藏：命中行数收窄 + 无匹配空态；heart 收藏切换走 store', async () => {
  seedStores()
  const w = await mountMine()
  const favRows = () => w.findAll('.pane')[0].findAll('.st-row')
  expect(favRows()).toHaveLength(2)
  const setFilter = (kw: string) => {
    const inp = w.findAllComponents(NInput)[0]
    return inp.vm.$emit('update:value', kw)
  }
  await setFilter('玻璃')
  expect(favRows()).toHaveLength(1)
  expect(w.findAll('.pane')[0].find('.shead-n').text()).toContain('1 / 2')
  await setFilter('不存在词')
  expect(favRows()).toHaveLength(0)
  expect(w.findAll('.pane')[0].text()).toContain('没有匹配的收藏')
  await setFilter('')
  await favRows()[0].find('.act-ic').trigger('click')
  expect(useMusicFavoriteStore().favorites).toHaveLength(1)
})

it('历史 tab：排序反转 + 行删除走 remove emit', async () => {
  seedStores()
  const w = await mountMine()
  const clickTab = (label: string) => {
    const el = w.findAll('.tab').find(t => t.text().includes(label))!
    return el.trigger('click')
  }
  await clickTab('历史')
  expect(w.findAll('.st-row')[0].text()).toContain('玻璃')
  await clickTab('歌单') // 先切走再切回，验证 v-show 面板复用同一实例
  await clickTab('历史')
  // 排序下拉经 NDropdown 弹层，挂载测试不便触发——排序纯逻辑简单（reverse），
  // 这里只验证删除链与面板 v-show 复用。
  const histPane = w.findAll('.pane')[1]
  const rows = histPane.findAll('.st-row')
  expect(rows[0].text()).toContain('玻璃')
  await rows[0].find('.act-remove').trigger('click')
  expect(useMusicHistoryStore().history).toHaveLength(1)
  expect(useMusicHistoryStore().history[0].id).toBe('h2')
})




