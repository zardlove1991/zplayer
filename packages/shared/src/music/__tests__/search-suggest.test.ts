import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSearchSuggest } from '../composables/useSearchSuggest'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('useSearchSuggest', () => {
  it('输入停顿 220ms 后才请求', async () => {
    const get = vi.fn(async () => [{ kind: 'song' as const, id: '1', name: 'n' }])
    const { suggestions, onInput } = useSearchSuggest(get)
    onInput('周杰')
    vi.advanceTimersByTime(100)
    expect(get).not.toHaveBeenCalled()
    vi.advanceTimersByTime(120)
    expect(get).toHaveBeenCalledWith('周杰')
    await vi.advanceTimersByTimeAsync(0)
    expect(suggestions.value).toHaveLength(1)
  })

  it('连续输入只发最后一次（防抖合并）', async () => {
    const get = vi.fn(async () => [])
    const { onInput } = useSearchSuggest(get)
    onInput('a')
    vi.advanceTimersByTime(100)
    onInput('ab')
    vi.advanceTimersByTime(100)
    onInput('abc')
    await vi.advanceTimersByTimeAsync(220)
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('abc')
  })

  it('迟到响应不覆盖新输入的结果（gen 守卫）', async () => {
    let resolveFirst!: (v: any[]) => void
    const get = vi.fn((kw: string) => kw === 'a'
      ? new Promise<any[]>(r => resolveFirst = r)
      : Promise.resolve([{ kind: 'song' as const, id: '2', name: 'b' }]))
    const { suggestions, onInput } = useSearchSuggest(get)
    onInput('a')
    await vi.advanceTimersByTimeAsync(220)
    onInput('ab')
    await vi.advanceTimersByTimeAsync(220)
    resolveFirst([{ kind: 'song' as const, id: '1', name: 'a' }])
    await vi.advanceTimersByTimeAsync(0)
    expect(suggestions.value.map(s => s.id)).toEqual(['2'])
  })

  it('空关键词清空且不发请求；dismiss 中止在途', async () => {
    const get = vi.fn(async () => [{ kind: 'song' as const, id: '1', name: 'n' }])
    const { suggestions, loading, onInput, dismiss } = useSearchSuggest(get)
    onInput('  ')
    await vi.advanceTimersByTimeAsync(300)
    expect(get).not.toHaveBeenCalled()
    expect(suggestions.value).toEqual([])

    onInput('x')
    await vi.advanceTimersByTimeAsync(220)
    expect(suggestions.value).toHaveLength(1)
    dismiss()
    expect(suggestions.value).toEqual([])
    expect(loading.value).toBe(false)
  })

  it('请求失败静默清空', async () => {
    const get = vi.fn(async () => { throw new Error('net') })
    const { suggestions, loading, onInput } = useSearchSuggest(get)
    onInput('x')
    await vi.advanceTimersByTimeAsync(220)
    expect(suggestions.value).toEqual([])
    expect(loading.value).toBe(false)
  })
})
