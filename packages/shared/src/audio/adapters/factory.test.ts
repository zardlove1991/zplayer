/**
 * audio factory 单测 —— 内置 adapter 注册 / 默认启用 / prune 语义。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { setPlatformHttp } from '@zplayer/shared/core'
import {
  getAudioAdapter,
  getLrtsAdapter,
  getNeteaseRadioAdapter,
  enableBuiltinKeys,
  pruneBuiltinKeys,
  resetAudioFactory,
  listEnabledBuiltinKeys,
} from './factory'

// factory 惰性实例化 adapter 时会调 useHttpClient()，Node 测试环境注入 stub 避免抛错
setPlatformHttp({
  client: {
    async request<T>(opts: any): Promise<{ data: T, statusCode: number }> {
      return { data: {} as T, statusCode: 200 }
    },
  } as any,
  proxyUrl: (u: string) => u,
  proxyResourceUrl: (u: string) => u || '',
})

beforeEach(() => {
  resetAudioFactory()
})

describe('默认启用', () => {
  it('lrts / netease 默认注册且可取', () => {
    expect(getAudioAdapter('lrts')).toBeDefined()
    expect(getAudioAdapter('netease')).toBeDefined()
    expect(getAudioAdapter('rss')).toBeDefined()
    expect(getAudioAdapter('itunes')).toBeDefined()
  })

  it('netease adapter duck-type 实现 INeteaseRadioAdapter', () => {
    const adapter = getNeteaseRadioAdapter()
    expect(adapter).toBeDefined()
    expect(typeof adapter!.fetchToplist).toBe('function')
    expect(typeof adapter!.fetchCategories).toBe('function')
    expect(typeof adapter!.fetchCategoryRadios).toBe('function')
    expect(typeof adapter!.searchRadios).toBe('function')
    expect(typeof adapter!.fetchPlayUrl).toBe('function')
  })

  it('lrts adapter duck-type 实现 ILrtsAdapter', () => {
    expect(getLrtsAdapter()).toBeDefined()
  })

  it('BUILTIN_AUDIO_SOURCES 白名单含 lrts 与 netease', async () => {
    const { BUILTIN_AUDIO_SOURCES } = await import('../types')
    expect(BUILTIN_AUDIO_SOURCES).toContain('lrts')
    expect(BUILTIN_AUDIO_SOURCES).toContain('netease')
  })
})

describe('enable / prune 语义', () => {
  it('enableBuiltinKeys 幂等：已启用的 key 返回 0', () => {
    expect(enableBuiltinKeys(['lrts', 'netease'])).toBe(0)
    expect(enableBuiltinKeys(['unknown-source'])).toBe(1)
    expect(listEnabledBuiltinKeys()).toContain('unknown-source')
  })

  it('pruneBuiltinKeys 不删默认启用项（lrts / netease）', () => {
    enableBuiltinKeys(['unknown-source'])
    pruneBuiltinKeys([]) // manifest 空清单
    expect(listEnabledBuiltinKeys()).toContain('lrts')
    expect(listEnabledBuiltinKeys()).toContain('netease')
    expect(listEnabledBuiltinKeys()).not.toContain('unknown-source')
    // 默认项仍可取
    expect(getAudioAdapter('netease')).toBeDefined()
  })
})
