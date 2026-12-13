import { describe, expect, it, vi } from 'vitest'
import { DeadlineError } from '../src/core/deadline'
import { callTool } from '../src/mcp/tools'
import { searchComics } from '../src/core/comic-find'

// 只在本文件 stub 漫画搜索（内置站走公网，工具分支测试不联网）。
// 其他测试文件用真实实现——工具接线回归不会被全文件级 mock 掩盖。
// 注意：tools.ts 在模块加载时捕获 searchComics，故 mock 必须在这一个文件里提升。
vi.mock('../src/core/comic-find', () => ({
  searchComics: vi.fn(async () => ({
    comics: [{ title: '三体', author: '刘慈欣', site: 'copymanga', bookId: 'santi', sourceCount: 1, lastChapter: '第1话' }],
    total: 1,
    coverage: { sources: 1, answered: 1, failed: 0, skipped: 0 },
    timedOut: false,
  })),
}))

const stub = vi.mocked(searchComics)

describe('search_reading（comic 分支）', () => {
  it('返回元数据出参，零阅读地址 / 图片 URL，且确实调用了搜漫画实现', async () => {
    stub.mockClear()
    const r = await callTool('search_reading', { domain: 'comic', keyword: '三体' })
    expect(r.isError).toBeFalsy()
    expect(r.data.supported).toBe(true)
    expect(r.data.comics).toHaveLength(1)
    expect((r.data.comics as Array<{ title: string }>)[0].title).toBe('三体')
    expect(r.text).toContain('找漫画')
    expect(stub).toHaveBeenCalledWith('三体', expect.objectContaining({ limit: 20 }))
    const json = JSON.stringify(r.data)
    expect(json).not.toContain('sourceUrl')
    expect(json).not.toContain('coverUrl')
  })

  it('超时收尾只带 domain 对应的一类结果，不混入另一个键', async () => {
    stub.mockRejectedValueOnce(new DeadlineError('超时'))
    const r = await callTool('search_reading', { domain: 'comic', keyword: '三体' })
    expect(r.data.domain).toBe('comic')
    expect(r.data.comics).toEqual([])
    expect('books' in r.data).toBe(false)
    expect(r.data.timedOut).toBe(true)
  })
})
