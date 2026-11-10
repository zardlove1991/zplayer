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

describe('幂等/协议守卫回归锁（P4 审核修复）', () => {
  it('缓存媒体 origin（zplayercache.localhost）原样返回——不二次改写到 stream 协议（审核 P1：二次包会 502 离线播放死）', () => {
    expect(buildStreamProxyUrl('http://zplayercache.localhost/x')).toBe('http://zplayercache.localhost/x')
  })

  it('已是流代理 URL（含 query 参数）原样返回', () => {
    expect(buildStreamProxyUrl('http://zplayerstream.localhost/?u=1')).toBe('http://zplayerstream.localhost/?u=1')
  })

  it('普通 https URL 改写为流代理并带 u/r 参数', () => {
    const raw = 'https://cdn.example/a.ts'
    const out = buildStreamProxyUrl(raw)
    expect(out.startsWith(`${STREAM_PROXY_ORIGIN}/?u=${encodeURIComponent(raw)}`)).toBe(true)
    expect(out).toContain(`r=${encodeURIComponent('https://cdn.example/')}`)
  })

  it('本地缓存协议（zplayer-cache://）原样返回（非 http(s) 协议守卫）', () => {
    expect(buildStreamProxyUrl('zplayer-cache://local/x')).toBe('zplayer-cache://local/x')
  })
})
