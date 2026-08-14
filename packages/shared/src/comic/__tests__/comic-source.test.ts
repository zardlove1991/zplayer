/**
 * comic-source store（规则漫画源）单元测试。
 *
 * 验证：内置规则自动合并、JSON 导入去重（自定义重复 + 与内置冲突）、
 * 删除/导出/清空，以及 factory 的 syncCustomRuleAdapters 在导入后即时注册、
 * 删除后即时注销。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { setPlatformHttp } from '@zplayer/shared/core'
import type { HttpClient, HttpRequestOptions } from '@zplayer/shared/core'
import { useComicSourceStore } from '../stores/comic-source'
import { builtInRules } from '../adapters/rules'
import { getComicAdapter, syncCustomRuleAdapters } from '../adapters/factory'

const CUSTOM_RULE = {
  name: '测试漫画源',
  origin: 'https://custom.comic.test',
  catalogs: {
    rules: {
      wrapContainer: { selector: '#chapterList a' },
      infomation: {},
    },
  },
}

describe('comic-source store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const request = ((opts: HttpRequestOptions) => {
      return Promise.resolve({ data: '', statusCode: 404 })
    }) as HttpClient['request']
    const http: HttpClient = {
      get: vi.fn(),
      post: vi.fn(),
      request,
    }
    setPlatformHttp({
      client: http,
      proxyUrl: (u: string) => u,
      proxyResourceUrl: (u: string) => u,
    })
  })

  it('内置规则自动合并，ruleCount 至少 1', () => {
    const store = useComicSourceStore()
    expect(builtInRules.length).toBeGreaterThanOrEqual(1)
    expect(store.allRules.length).toBeGreaterThanOrEqual(builtInRules.length)
    expect(store.ruleCount).toBe(store.allRules.length)
  })

  it('importRules: JSON 数组导入 + 自定义重复去重 + 内置 origin 冲突跳过', () => {
    const store = useComicSourceStore()
    const dup = { ...CUSTOM_RULE }
    const conflict = { ...CUSTOM_RULE, origin: builtInRules[0].origin, name: '冲突源' }
    const invalid = { origin: 'https://no-name.test' }

    const added = store.importRules(JSON.stringify([CUSTOM_RULE, dup, conflict, invalid]))
    expect(added).toBe(1)
    expect(store.customRules).toHaveLength(1)
    expect(store.customRules[0].name).toBe('测试漫画源')
    expect(store.customRules[0].updatedAt).toBeTypeOf('number')
  })

  it('importRules: 单个对象也可导入', () => {
    const store = useComicSourceStore()
    expect(store.importRules(JSON.stringify(CUSTOM_RULE))).toBe(1)
  })

  it('importRules: 无 updatedAt 的重复导入内容未变时不重写、不递增计数', () => {
    const store = useComicSourceStore()
    expect(store.importRules(JSON.stringify(CUSTOM_RULE))).toBe(1)
    const firstUpdatedAt = store.customRules[0].updatedAt

    const again = store.importRules(JSON.stringify(CUSTOM_RULE))

    expect(again).toBe(0)
    expect(store.customRules).toHaveLength(1)
    expect(store.customRules[0].updatedAt).toBe(firstUpdatedAt)
  })

  it('importRules: 内容变化的更新按 LWW 替换，不重复新增', () => {
    const store = useComicSourceStore()
    store.importRules(JSON.stringify(CUSTOM_RULE))

    const written = store.importRules(JSON.stringify([{ ...CUSTOM_RULE, name: '改名漫画源' }]))

    expect(written).toBe(1)
    expect(store.customRules).toHaveLength(1)
    expect(store.customRules[0].name).toBe('改名漫画源')
  })

  it('pruneBuiltinKeys：清理非法历史 key，保留合法 key', () => {
    const store = useComicSourceStore()
    store.enableBuiltinKey('copymanga')
    store.enableBuiltinKey('rela1')
    store.enableBuiltinKey('stale-key')

    const removed = store.pruneBuiltinKeys(['copymanga', 'rela1', 'rela2', 'rela3'])

    expect(removed).toBe(1)
    expect(store.enabledBuiltinKeys).toEqual(['copymanga', 'rela1'])
  })

  it('removeRule / clearCustomRules / exportRules', () => {
    const store = useComicSourceStore()
    store.importRules(JSON.stringify([CUSTOM_RULE, { ...CUSTOM_RULE, origin: 'https://b.test' }]))
    expect(store.customRules).toHaveLength(2)

    const exported = JSON.parse(store.exportRules())
    expect(exported).toHaveLength(2)

    store.removeRule(CUSTOM_RULE.origin)
    expect(store.customRules).toHaveLength(1)

    store.clearCustomRules()
    expect(store.customRules).toHaveLength(0)
    expect(store.exportRules()).toBe('[]')
  })

  it('syncCustomRuleAdapters: 导入后即时注册，删除后即时注销', () => {
    const store = useComicSourceStore()
    store.importRules(JSON.stringify(CUSTOM_RULE))
    syncCustomRuleAdapters()

    const key = 'custom_comic_test'
    expect(getComicAdapter(key)?.name).toBe('测试漫画源')

    store.removeRule(CUSTOM_RULE.origin)
    syncCustomRuleAdapters()
    expect(getComicAdapter(key)).toBeUndefined()
  })

  it('syncCustomRuleAdapters: 同 origin 规则内容更新后替换 adapter（热更新）', () => {
    const store = useComicSourceStore()
    store.importRules(JSON.stringify(CUSTOM_RULE))
    syncCustomRuleAdapters()

    const key = 'custom_comic_test'
    expect(getComicAdapter(key)?.name).toBe('测试漫画源')

    store.importRules(JSON.stringify({ ...CUSTOM_RULE, name: '改名漫画源' }))
    syncCustomRuleAdapters()

    expect(getComicAdapter(key)?.name).toBe('改名漫画源')
  })

  it('enableBuiltinKey / hasBuiltinKey / removeBuiltinKey：幂等启用与停用', () => {
    const store = useComicSourceStore()
    expect(store.hasBuiltinKey('copymanga')).toBe(false)

    store.enableBuiltinKey('copymanga')
    store.enableBuiltinKey('copymanga') // 幂等
    expect(store.hasBuiltinKey('copymanga')).toBe(true)
    expect(store.enabledBuiltinKeys).toEqual(['copymanga'])

    store.enableBuiltinKey('rela1')
    expect(store.enabledBuiltinKeys).toEqual(['copymanga', 'rela1'])

    store.removeBuiltinKey('copymanga')
    expect(store.hasBuiltinKey('copymanga')).toBe(false)
    expect(store.enabledBuiltinKeys).toEqual(['rela1'])
  })
})
