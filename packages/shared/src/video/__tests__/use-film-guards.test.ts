import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

// 无能力 stub：capabilities 全 false + 方法缺失（Step 2 后 adapter 的合法形态）
const noCapAdapter = {
  capabilities: { categories: false, list: false, detail: false, playUrl: false, search: false },
}

// partial mock：只替换 createAdapter，store 等其余导出走真实实现
vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, createAdapter: () => noCapAdapter }
})

import { useFilm } from '../composables/useFilm'
import { useSiteStore } from '../stores/site'

describe('useFilm 能力守卫（Step 2）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const siteStore = useSiteStore()
    siteStore.addSite({ id: 's1', name: '无能力源', url: 'https://u.invalid', type: 't1', enabled: true })
    siteStore.setCurrentSite('s1')
  })

  it('capabilities 全 false + 方法缺失：五方法降级不抛', async () => {
    const film = useFilm()
    await expect(film.getCategories()).resolves.toEqual([])
    await expect(film.getVideoList('t', 1)).resolves.toBeNull()
    await expect(film.getVideoDetail('1')).resolves.toBeNull()
    await expect(film.search('kw', 1)).resolves.toBeNull()
    await expect(film.getPlayUrl('f', 'u')).resolves.toEqual([])
  })

  it('无当前源时行为不变（原有空态语义）', async () => {
    const siteStore = useSiteStore()
    siteStore.setCurrentSite('不存在的源')
    const film = useFilm()
    await expect(film.getCategories()).resolves.toEqual([])
    await expect(film.search('kw', 1)).resolves.toBeNull()
  })
})
