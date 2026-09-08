import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { EpgProgram } from '../../types'

const mocks = vi.hoisted(() => ({
  http: vi.fn(),
  getStorageSync: vi.fn(),
  setStorageSync: vi.fn(),
  parseEpg: vi.fn(),
}))

vi.mock('../../../core', () => ({
  http: mocks.http,
  getStorageSync: mocks.getStorageSync,
  setStorageSync: mocks.setStorageSync,
}))

// epg store 已改用修复版解析器(2026-09 审计 2.1)
vi.mock('../../xmltvParser', () => ({
  parseEpg: mocks.parseEpg,
}))

import { useEpgStore } from '../epg'

function program(title: string): EpgProgram {
  return { channelId: 'c1', start: 1, end: 2, title }
}

describe('useEpgStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mocks.http.mockReset()
    mocks.getStorageSync.mockReset().mockReturnValue(null)
    mocks.setStorageSync.mockReset().mockImplementation(() => {})
    mocks.parseEpg.mockReset()
  })

  it('ignores a stale response after switching to another EPG URL', async () => {
    const store = useEpgStore()
    const pending: Record<string, (programs: EpgProgram[]) => void> = {}
    mocks.http.mockImplementation(({ url }: { url: string }) => new Promise((resolve) => {
      pending[url] = (programs: EpgProgram[]) => resolve({ data: programs, statusCode: 200 })
    }))
    mocks.parseEpg.mockImplementation(data => data as EpgProgram[])

    const first = store.ensureLoaded('https://epg.test/a.xml')
    const second = store.ensureLoaded('https://epg.test/b.xml')

    pending['https://epg.test/b.xml']([program('B')])
    await second
    pending['https://epg.test/a.xml']([program('A')])
    await first

    expect(store.currentEpgUrl).toBe('https://epg.test/b.xml')
    expect(store.programs.map(item => item.title)).toEqual(['B'])
  })

  it('clear cancels a pending EPG request and stops loading', async () => {
    const store = useEpgStore()
    let resolveRequest: (value: { data: EpgProgram[], statusCode: number }) => void = () => {}
    mocks.http.mockReturnValue(new Promise(resolve => (resolveRequest = resolve)))
    mocks.parseEpg.mockImplementation(data => data as EpgProgram[])

    const pending = store.ensureLoaded('https://epg.test/a.xml')
    expect(store.loading).toBe(true)

    store.clear()
    expect(store.loading).toBe(false)

    resolveRequest({ data: [program('A')], statusCode: 200 })
    await pending

    expect(store.currentEpgUrl).toBe('')
    expect(store.programs).toHaveLength(0)
    expect(store.loading).toBe(false)
  })
})
