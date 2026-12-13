import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createComicAdapters,
  resetSourceBreakerForTests,
  type ComicListItem,
  type ComicSourceRule,
  type IComicAdapter,
} from '@zplayer/shared/cli-kit'
import { importComicRules, readComicRules, removeComicRule } from '../src/config/store'
import { searchComics } from '../src/core/comic-find'
import { installNodePlatformHttp } from '../src/platform/node-fetch-client'

const item = (site: string, title: string, author: string, extra: Partial<ComicListItem> = {}): ComicListItem => ({
  site,
  bookId: `${site}-1`,
  title,
  authors: [author],
  lastChapter: '第1话',
  coverUrl: 'https://img.test/c.jpg',
  ...extra,
})

function adapter(key: string, items: ComicListItem[], fail = false): IComicAdapter {
  return {
    key,
    name: key,
    capabilities: { search: true, detail: false, read: false, rank: false, home: false, category: false },
    search: async () => {
      if (fail) throw new Error('源挂了')
      return items
    },
  }
}

const rule = (name: string, origin: string): ComicSourceRule => ({
  name,
  origin,
  search: {
    pathname: '/search',
    method: 'get',
    query: { q: { type: 'query' } },
    rules: {
      wrapContainer: { selector: 'li' },
      infomation: { bookName: { selector: 'h3' }, pathname: { selector: 'a' } },
    },
  },
})

let dir: string
beforeEach(() => {
  resetSourceBreakerForTests()
  dir = mkdtempSync(join(tmpdir(), 'zp-cli-comic-'))
  process.env.ZPLAYER_CLI_CONFIG_DIR = dir
})
afterEach(() => {
  delete process.env.ZPLAYER_CLI_CONFIG_DIR
  rmSync(dir, { recursive: true, force: true })
})

describe('createComicAdapters（显式规则，无 Pinia）', () => {
  it('按 origin 去重、跳过非法规则，能力来自规则字段（内置站可关）', () => {
    const adapters = createComicAdapters([
      rule('A', 'https://a.test'),
      rule('A 副本', 'https://a.test'),
      { name: '', origin: '' },
    ], { includeBuiltin: false })
    expect(adapters).toHaveLength(1)
    expect(adapters[0].name).toBe('A')
    expect(adapters[0].key).toBe('a_test')
    expect(adapters[0].capabilities.search).toBe(true)
    expect(adapters[0].capabilities.read).toBe(false)
  })

  it('纯规则路径无规则时返回空清单，不读 store', () => {
    expect(createComicAdapters([], { includeBuiltin: false })).toEqual([])
  })

  it('默认含内置站（拷贝漫画 + 热辣镜像），漫画不用配源也能搜', () => {
    installNodePlatformHttp()
    expect(createComicAdapters([]).map(a => a.key)).toEqual(['copymanga', 'rela1', 'rela2', 'rela3'])
  })
})

describe('searchComics（CLI 找漫画）', () => {
  it('按书名+作者合并跨源结果，剥分类前缀后再合并', async () => {
    const result = await searchComics('三体', {
      adapters: [
        adapter('a', [item('a', '[玄幻]三体', '刘慈欣')]),
        adapter('b', [item('b', '【科幻】三体', '刘慈欣'), item('b', '三体', '别人')]),
      ],
    })
    expect(result.comics).toHaveLength(2)
    const merged = result.comics.find(c => c.author === '刘慈欣')!
    expect(merged.title).toBe('三体')
    expect(merged.sourceCount).toBe(2)
    expect(result.coverage).toEqual({ sources: 2, answered: 2, failed: 0, skipped: 0 })
  })

  it('单源失败不连坐，failed 如实计数（不等于 timedOut）', async () => {
    const result = await searchComics('三体', {
      adapters: [adapter('bad', [], true), adapter('ok', [item('ok', '三体', '刘慈欣')])],
    })
    expect(result.comics.map(c => c.title)).toEqual(['三体'])
    expect(result.coverage).toEqual({ sources: 2, answered: 1, failed: 1, skipped: 0 })
    expect(result.timedOut).toBe(false)
  })

  it('出参零阅读地址与图片：sourceUrl / coverUrl / 查询串都不透出', async () => {
    const result = await searchComics('三体', {
      adapters: [adapter('a', [item('a', '三体', '刘慈欣', {
        bookId: 'https://a.test/comic/1?token=SECRET',
      })])],
    })
    expect(Object.keys(result.comics[0]).sort()).toEqual([
      'author', 'bookId', 'lastChapter', 'site', 'sourceCount', 'title',
    ])
    const json = JSON.stringify(result)
    expect(json).not.toContain('SECRET')
    expect(json).not.toContain('sourceUrl')
    expect(json).not.toContain('coverUrl')
    expect(json).not.toContain('img.test')
  })

  it('limit 上限生效', async () => {
    const items = Array.from({ length: 8 }, (_, i) => item('a', `三体${i}`, '刘慈欣'))
    expect((await searchComics('三体', { adapters: [adapter('a', items)], limit: 3 })).comics).toHaveLength(3)
  })
})

describe('漫画源配置（LWW 去重 + 目录隔离）', () => {
  const withCookies = (name: string, origin: string, updatedAt?: number, cookies?: string): ComicSourceRule => ({
    ...rule(name, origin),
    updatedAt,
    ...(cookies ? { search: { ...rule(name, origin).search!, cookies } } : {}),
  })

  it('同 origin 按 LWW 合并，内容未变 / 更旧版本跳过', () => {
    expect(importComicRules([withCookies('A', 'https://a.test', 100)])).toMatchObject({ added: 1, written: 1, total: 1 })
    expect(importComicRules([withCookies('A', 'https://a.test', 100)])).toMatchObject({ added: 0, updated: 0, skipped: 1, total: 1 })
    expect(importComicRules([withCookies('A 旧', 'https://a.test', 50)])).toMatchObject({ skipped: 1, total: 1 })
    expect(readComicRules()[0].name).toBe('A')
    expect(importComicRules([withCookies('A 新', 'https://a.test', 200)])).toMatchObject({ updated: 1, written: 1 })
    expect(readComicRules()[0].name).toBe('A 新')
  })

  it('规则单独落 comic-rules.json，POSIX 0600；remove 按 origin', () => {
    importComicRules([withCookies('A', 'https://a.test', 100, 'SESSION=secret')])
    const p = join(dir, 'comic-rules.json')
    expect(readFileSync(p, 'utf8')).toContain('SESSION=secret')
    if (process.platform !== 'win32') expect(statSync(p).mode & 0o777).toBe(0o600)
    expect(() => readFileSync(join(dir, 'config.json'))).toThrow()
    expect(removeComicRule('https://a.test')).toBe(true)
    expect(readComicRules()).toEqual([])
    expect(removeComicRule('https://a.test')).toBe(false)
  })
})
