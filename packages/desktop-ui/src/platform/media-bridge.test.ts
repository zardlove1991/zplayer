import { describe, expect, it } from 'vitest'
import { buildStreamProxyUrl, STREAM_PROXY_ORIGIN } from './media-bridge'

describe('buildStreamProxyUrl（P3 媒体资源桥 URL 构造）', () => {
  it('http(s) URL 改写到流协议并带缺省 Referer（origin/ 兜底）', () => {
    const raw = 'https://cdn.example/live.m3u8?sign=abc'
    const out = buildStreamProxyUrl(raw)
    expect(out.startsWith(STREAM_PROXY_ORIGIN)).toBe(true)
    expect(out).toContain(`u=${encodeURIComponent(raw)}`)
    expect(out).toContain(`r=${encodeURIComponent('https://cdn.example/')}`)
  })

  it('幂等守卫：已是代理 URL 原样返回（不二次包）', () => {
    const proxied = buildStreamProxyUrl('https://cdn.example/a.ts')
    expect(buildStreamProxyUrl(proxied)).toBe(proxied)
  })

  it('非 http(s)（blob:/data:/本地缓存协议）原样返回', () => {
    expect(buildStreamProxyUrl('blob:https://app/abc')).toBe('blob:https://app/abc')
    expect(buildStreamProxyUrl('data:text/plain,hi')).toBe('data:text/plain,hi')
  })

  it('非法输入原样返回（Rust 侧 validate 再拦）', () => {
    expect(buildStreamProxyUrl('not a url')).toBe('not a url')
  })
})
describe('流协议代理 URL 不带无意义的 UA 参数（host-policy 无行时）', () => {
  it('未知 host 无 a 参数（UA 缺省由 Rust 侧补）', () => {
    const out = buildStreamProxyUrl('https://cdn.example/a.ts')
    expect(out).not.toContain('&a=')
  })
})
