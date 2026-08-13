/**
 * novel-source store（规则书源）单元测试。
 *
 * 验证：LWW 导入、重复导入（内容未变）不重写时间戳/不递增计数、删除/导出/清空。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useNovelSourceStore } from '../novel-source'

const CUSTOM_RULE = {
  name: '测试书源',
  origin: 'https://custom.novel.test',
  search: {
    pathname: '/search',
    method: 'get',
    query: { q: '{{keyword}}' },
    rules: {
      wrapContainer: { selector: '#list' },
      infomation: {
        bookName: { selector: '.bookname' },
        author: { selector: '.author' },
        pathname: { selector: 'a' },
      },
    },
  },
}

describe('novel-source store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('importRules: JSON 数组导入 + 单个对象导入', () => {
    const store = useNovelSourceStore()
    expect(store.importRules(JSON.stringify([CUSTOM_RULE]))).toBe(1)
    expect(store.customRules).toHaveLength(1)
    expect(store.customRules[0].updatedAt).toBeTypeOf('number')

    expect(store.importRules(JSON.stringify({ ...CUSTOM_RULE, origin: 'https://b.novel.test' }))).toBe(1)
    expect(store.customRules).toHaveLength(2)
  })

  it('importRules: 无 updatedAt 的重复导入内容未变时不重写、不递增计数', () => {
    const store = useNovelSourceStore()
    expect(store.importRules(JSON.stringify(CUSTOM_RULE))).toBe(1)
    const firstUpdatedAt = store.customRules[0].updatedAt

    const again = store.importRules(JSON.stringify(CUSTOM_RULE))

    expect(again).toBe(0)
    expect(store.customRules).toHaveLength(1)
    expect(store.customRules[0].updatedAt).toBe(firstUpdatedAt)
  })

  it('importRules: 更新的内容 LWW 替换；旧时间戳不覆盖新内容', () => {
    const store = useNovelSourceStore()
    store.importRules(JSON.stringify(CUSTOM_RULE))
    const firstUpdatedAt = store.customRules[0].updatedAt!

    const newer = store.importRules(JSON.stringify([{ ...CUSTOM_RULE, name: '新版书源' }]))
    expect(newer).toBe(1)
    expect(store.customRules).toHaveLength(1)
    expect(store.customRules[0].name).toBe('新版书源')
    expect(store.customRules[0].updatedAt).toBeGreaterThanOrEqual(firstUpdatedAt)

    const stale = store.importRules(JSON.stringify([{ ...CUSTOM_RULE, name: '旧版书源', updatedAt: firstUpdatedAt - 1000 }]))
    expect(stale).toBe(0)
    expect(store.customRules[0].name).toBe('新版书源')
  })

  it('removeRule / clearCustomRules / exportRules', () => {
    const store = useNovelSourceStore()
    store.importRules(JSON.stringify([CUSTOM_RULE, { ...CUSTOM_RULE, origin: 'https://b.novel.test' }]))
    expect(store.customRules).toHaveLength(2)

    const exported = JSON.parse(store.exportRules())
    expect(exported).toHaveLength(2)

    store.removeRule(CUSTOM_RULE.origin)
    expect(store.customRules).toHaveLength(1)

    store.clearCustomRules()
    expect(store.customRules).toHaveLength(0)
  })
})
