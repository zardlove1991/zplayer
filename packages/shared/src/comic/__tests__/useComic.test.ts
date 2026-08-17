/**
 * useComic composable（首页/排行/搜索协调层）单元测试。
 *
 * 重点覆盖 2026-08-12 用户场景：
 *   1. currentSite 指向「无首页能力」的规则源 → getComicHome 回退到任一有首页能力的源（如 copymanga），不再空页
 *   2. currentSite 已失效（key 不在注册表，如空壳模式下源被移除）→ resolveComicSite 回退到第一个可用源
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { setPlatformHttp } from '@zplayer/shared/core'
import type { HttpClient } from '@zplayer/shared/core'
import { getComicHome } from '../composables/useComic'
import { BUILTIN_COMIC_KEYS } from '../adapters/factory'
import { useComicSourceStore } from '../stores/comic-source'
import { useComicSettingStore } from '../stores/comic-setting'

const sampleComic = {
  name: '关于我在迷宫生活的史莱姆圣女',
  path_word: 'shilaimushengnv',
  cover: 'https://ss.mangafunb.fun/s/shilaimushengnv/cover.jpg',
  author: [{ name: '天然呆' }],
  popular: 98,
  theme: [{ name: '奇幻' }, { name: '搞笑' }],
  brief: '测试简介',
  status: { value: 1, display: '连载中' },
  region: { value: 1, display: '日漫' },
  restrict: { value: 0, display: '一般向' },
  last_chapter: { name: '第99话' },
}

const homeFixture = {
  code: 200,
  results: {
    rankWeeklyFreeComics: { list: [{ comic: sampleComic }] },
    updateWeeklyFreeComics: { list: [{ comic: sampleComic, name: '第100话' }] },
  },
}

/** 仅目录能力、无首页/排行/搜索的规则源（模拟用户导入的残缺规则） */
const NO_HOME_RULE = {
  name: '无首页漫画源',
  origin: 'https://no-home.comic.test',
  catalogs: {
    rules: {
      wrapContainer: { selector: '#chapterList li a' },
      infomation: {},
    },
  },
}

describe('useComic getComicHome', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const sourceStore = useComicSourceStore()
    for (const key of BUILTIN_COMIC_KEYS) sourceStore.enableBuiltinKey(key)
    const http: HttpClient = {
      get: vi.fn((url: string) => {
        if (url.includes('/api/v3/h5/homeIndex')) return Promise.resolve(homeFixture)
        return Promise.resolve({ code: 200, results: {} })
      }) as HttpClient['get'],
      post: vi.fn(),
      request: vi.fn(),
    }
    setPlatformHttp({
      client: http,
      proxyUrl: (u: string) => u,
      proxyResourceUrl: (u: string) => u,
    })
  })

  it('currentSite 指向无首页能力的规则源 → 回退到有首页能力的源（copymanga），不返回空页', async () => {
    const sourceStore = useComicSourceStore()
    const settingStore = useComicSettingStore()

    // 导入一个无首页的规则源并切到它
    const added = sourceStore.importRules(JSON.stringify([NO_HOME_RULE]))
    expect(added).toBe(1)
    settingStore.currentSite = 'no_home_comic_test'

    const home = await getComicHome()
    // 回退到 copymanga（有首页能力），数据来自 mock homeIndex
    expect(home.weeklyFree).toHaveLength(1)
    expect(home.weeklyFree[0].bookId).toBe('shilaimushengnv')
    expect(home.weeklyUpdates).toHaveLength(1)
    expect(home.weeklyUpdates[0].lastChapter).toBe('第100话')
  })

  it('currentSite 已失效（key 不在注册表）→ resolveComicSite 回退到第一个可用源', async () => {
    const settingStore = useComicSettingStore()
    settingStore.currentSite = 'source_removed_key'

    const home = await getComicHome()
    expect(home.weeklyFree).toHaveLength(1)
    expect(home.weeklyFree[0].bookId).toBe('shilaimushengnv')
  })

  it('默认 copymanga 接口挂掉 → 回退 rela 镜像出数据（不再空页）', async () => {
    setActivePinia(createPinia())
    // 隔离模块状态：让 factory 用「copymanga 挂掉、rela 正常」的新 mock 重新注册适配器，
    // 否则适配器在首个 beforeEach 就已构造（this.http 固定），覆盖 setPlatformHttp 不生效。
    vi.resetModules()
    const { setPlatformHttp: resetHttp } = await import('@zplayer/shared/core')
    const { getComicHome: resetGetComicHome } = await import('../composables/useComic')
    const { BUILTIN_COMIC_KEYS: resetBuiltinKeys } = await import('../adapters/factory')
    const { useComicSourceStore: resetSourceStore } = await import('../stores/comic-source')
    const resetStore = resetSourceStore()
    for (const key of resetBuiltinKeys) resetStore.enableBuiltinKey(key)

    const failingHttp: HttpClient = {
      get: vi.fn((url: string) => {
        if (url.includes('2024manga.com')) return Promise.reject(new Error('copymanga API down'))
        if (url.includes('/api/v3/h5/homeIndex')) return Promise.resolve(homeFixture)
        return Promise.resolve({ code: 200, results: {} })
      }) as HttpClient['get'],
      post: vi.fn(),
      request: vi.fn(),
    }
    resetHttp({
      client: failingHttp,
      proxyUrl: (u: string) => u,
      proxyResourceUrl: (u: string) => u,
    })

    const home = await resetGetComicHome()
    // copymanga 抛错被跳过，rela 镜像返回首页数据
    expect(home.weeklyFree).toHaveLength(1)
    expect(home.weeklyFree[0].bookId).toBe('shilaimushengnv')
  })
})
