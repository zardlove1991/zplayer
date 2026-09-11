import { describe, it, expect } from 'vitest'
import { classifyFetchRejection } from '../http'

describe('classifyFetchRejection（desktop fetch 链路分类）', () => {
  it('DOMException AbortError → timeout（web fetch 路径无用户 abort）', () => {
    const err = new DOMException('The operation was aborted.', 'AbortError')
    const e = classifyFetchRejection(err, 'https://a.com')
    expect(e.kind).toBe('timeout')
    expect(e.raw).toContain('aborted')
  })

  it("主进程映射的 'Request timeout' → timeout（IPC 路径）", () => {
    const e = classifyFetchRejection(new Error('Request timeout'), 'https://a.com')
    expect(e.kind).toBe('timeout')
    expect(e.raw).toBe('Request timeout')
  })

  it("Electron invoke 包装后的带前缀形态同样命中 timeout（生产真实输入）", () => {
    const e = classifyFetchRejection(
      new Error("Error invoking remote method 'zplayer:fetch': Error: Request timeout"),
      'https://a.com',
    )
    expect(e.kind).toBe('timeout')
    expect(e.raw).toContain('Request timeout')
  })

  it("TypeError 'Failed to fetch' → network（raw 保留）", () => {
    const e = classifyFetchRejection(new TypeError('Failed to fetch'), 'https://a.com')
    expect(e.kind).toBe('network')
    expect(e.raw).toBe('Failed to fetch')
  })

  it("主进程其他 Error（如 undici 'fetch failed'）→ network", () => {
    const e = classifyFetchRejection(new Error('fetch failed'), 'https://a.com')
    expect(e.kind).toBe('network')
    expect(e.raw).toBe('fetch failed')
  })

  it('非 Error 值兜底 network 且 String 化', () => {
    const e = classifyFetchRejection('weird rejection', 'https://a.com')
    expect(e.kind).toBe('network')
    expect(e.raw).toBe('weird rejection')
  })

  it('已是 HttpError：原样透传（不二次包装）', () => {
    const inner = classifyFetchRejection(new Error('Request timeout'), 'https://a.com')
    expect(classifyFetchRejection(inner, 'https://other.com')).toBe(inner)
  })
})
