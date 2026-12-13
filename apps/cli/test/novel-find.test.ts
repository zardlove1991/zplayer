import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createNovelAdapters,
  resetSourceBreakerForTests,
  type INovelAdapter,
  type NovelSearchResult,
  type NovelSourceRule,
} from '@zplayer/shared/cli-kit'
import { importNovelRules, readNovelRules, removeNovelRule } from '../src/config/store'
import { searchNovel } from '../src/core/novel-find'

const book = (site: string, title: string, author: string, extra: Partial<NovelSearchResult> = {}): NovelSearchResult => ({
  site,
  bookId: `${site}-1`,
  title,
  author,
  status: '连载中',
  latestChapter: '尾声',
  url: `https://${site}.test/book/1?token=SECRET`,
  ...extra,
})

function adapter(key: string, books: NovelSearchResult[], fail = false): INovelAdapter {
  return {
    key,
    name: key,
    capabilities: { search: true, detail: false, read: false, rank: false, category: false },
    search: async () => {
      if (fail) throw new Error('源挂了')
      return books
    },
  }
}

let dir: string
beforeEach(() => {
  resetSourceBreakerForTests()
  dir = mkdtempSync(join(tmpdir(), 'zp-cli-novel-'))
  process.env.ZPLAYER_CLI_CONFIG_DIR = dir
})
afterEach(() => {
  delete process.env.ZPLAYER_CLI_CONFIG_DIR
  rmSync(dir, { recursive: true, force: true })
})

describe('createNovelAdapters（显式规则，无 Pinia）', () => {
  it('按 origin 去重、跳过非法规则，能力来自规则字段', () => {
    const rules: NovelSourceRule[] = [
      { name: 'A', origin: 'https://a.test', search: { pathname: '/s', method: 'get', query: { q: { type: 'query' } }, rules: { wrapContainer: { selector: 'dl' }, infomation: { bookName: { selector: 'h3' }, author: { selector: 'p' }, pathname: { selector: 'a' } } } } },
      { name: 'A 副本', origin: 'https://a.test' },
      { name: '', origin: '' },
    ]
    const adapters = createNovelAdapters(rules)
    expect(adapters).toHaveLength(1)
    expect(adapters[0].name).toBe('A')
    expect(adapters[0].key).toBe('a_test')
    expect(adapters[0].capabilities.search).toBe(true)
    expect(adapters[0].capabilities.detail).toBe(false)
  })

  it('纯 Node 无规则时返回空清单，不读 store', () => {
    expect(createNovelAdapters([])).toEqual([])
  })
})

describe('searchNovel（CLI 找书）', () => {
  it('按 title+author 合并跨源结果，剥分类前缀后再合并', async () => {
    const result = await searchNovel('三体', {
      adapters: [
        adapter('a', [book('a', '[玄幻]三体', '刘慈欣')]),
        adapter('b', [book('b', '【科幻】三体', '刘慈欣'), book('b', '三体', '别人')]),
      ],
    })
    expect(result.books).toHaveLength(2)
    const merged = result.books.find(b => b.author === '刘慈欣')!
    expect(merged.title).toBe('三体')
    expect(merged.sourceCount).toBe(2)
    expect(result.coverage).toEqual({ sources: 2, answered: 2, failed: 0, skipped: 0 })
  })

  it('单源失败不连坐，failed 如实计数（不等于 timedOut）', async () => {
    const result = await searchNovel('三体', {
      adapters: [adapter('bad', [], true), adapter('ok', [book('ok', '三体', '刘慈欣')])],
    })
    expect(result.books.map(b => b.title)).toEqual(['三体'])
    expect(result.coverage).toEqual({ sources: 2, answered: 1, failed: 1, skipped: 0 })
    expect(result.timedOut).toBe(false)
  })

  it('出参零阅读地址与正文：连 url / latestChapterUrl 都不透出', async () => {
    const result = await searchNovel('三体', {
      adapters: [adapter('a', [book('a', '三体', '刘慈欣', {
        bookId: 'https://a.test/book/1?token=SECRET',
        description: '不应出现的简介',
        coverUrl: 'https://img.test/c.jpg',
      })])],
    })
    expect(Object.keys(result.books[0]).sort()).toEqual([
      'author', 'bookId', 'latestChapter', 'site', 'sourceCount', 'status', 'title',
    ])
    const json = JSON.stringify(result)
    expect(json).not.toContain('SECRET')
    expect(json).not.toContain('latestChapterUrl')
    expect(json).not.toContain('不应出现的简介')
  })

  it('limit 上限生效', async () => {
    const books = Array.from({ length: 8 }, (_, i) => book('a', `三体${i}`, '刘慈欣'))
    expect((await searchNovel('三体', { adapters: [adapter('a', books)], limit: 3 })).books).toHaveLength(3)
  })
})

describe('小说书源配置（LWW 去重 + 目录隔离）', () => {
  const rule = (name: string, origin: string, updatedAt?: number, cookies?: string): NovelSourceRule => ({
    name,
    origin,
    updatedAt,
    ...(cookies ? { search: { pathname: '/s', method: 'get' as const, query: {}, cookies, rules: { wrapContainer: { selector: 'dl' }, infomation: { bookName: { selector: 'h3' }, author: { selector: 'p' }, pathname: { selector: 'a' } } } } } : {}),
  })

  it('同 origin 按 LWW 合并，内容未变 / 更旧版本跳过', () => {
    expect(importNovelRules([rule('A', 'https://a.test', 100)])).toMatchObject({ added: 1, written: 1, total: 1 })
    expect(importNovelRules([rule('A', 'https://a.test', 100)])).toMatchObject({ added: 0, updated: 0, skipped: 1, total: 1 })
    expect(importNovelRules([rule('A 旧', 'https://a.test', 50)])).toMatchObject({ skipped: 1, total: 1 })
    expect(readNovelRules()[0].name).toBe('A')
    expect(importNovelRules([rule('A 新', 'https://a.test', 200)])).toMatchObject({ updated: 1, written: 1 })
    expect(readNovelRules()[0].name).toBe('A 新')
  })

  it('规则单独落 novel-rules.json，POSIX 0600；remove 按 origin', () => {
    importNovelRules([rule('A', 'https://a.test', 100, 'SESSION=secret')])
    const p = join(dir, 'novel-rules.json')
    expect(readFileSync(p, 'utf8')).toContain('SESSION=secret')
    if (process.platform !== 'win32') expect(statSync(p).mode & 0o777).toBe(0o600)
    // config.json 不承载书源规则（含 cookie）
    expect(() => readFileSync(join(dir, 'config.json'))).toThrow()
    expect(removeNovelRule('https://a.test')).toBe(true)
    expect(readNovelRules()).toEqual([])
    expect(removeNovelRule('https://a.test')).toBe(false)
  })
})
