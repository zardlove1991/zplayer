import { describe, it, expect } from 'vitest'
import {
  extractStreamUrlsFromHtml,
  isSafeOutboundHttpUrl,
  resolveMediaFromPlayPage,
} from '../utils/play-page-resolve'

// 真实极速资源（jisu）包装页的脚本段（2026-09-19 curl https://vv.jisuzyv.com/play/aOYlyyrd）
const JISU_PAGE_HTML = `<!DOCTYPE html>
<head>
    <script src="https://s2.pstatp.com/cdn/expire-1-M/hls.js/1.1.5/hls.min.js"><\/script>
</head>
<body>
    <div id="dplayer"></div>
<script>
        const vid = 'https://vv.jisuzyv.com/play/aOYlyyrd/index.m3u8';

        const videoConfig = {
            url: vid,
            type: 'hls'
        };
</script>
</body>`

describe('extractStreamUrlsFromHtml', () => {
  it('从真实 jisu 包装页提取 index.m3u8', () => {
    expect(extractStreamUrlsFromHtml(JISU_PAGE_HTML))
      .toEqual(['https://vv.jisuzyv.com/play/aOYlyyrd/index.m3u8'])
  })

  it('有 m3u8 时只返回 m3u8（不混入 mp4）；去重；保留查询串', () => {
    const html = [
      '<a href="https://cdn.example.com/a.mp4">',
      "const v = 'https://cdn.example.com/b.m3u8?sign=abc';",
      "const v2 = 'https://cdn.example.com/b.m3u8?sign=abc';",
    ].join('\n')
    expect(extractStreamUrlsFromHtml(html)).toEqual([
      'https://cdn.example.com/b.m3u8?sign=abc',
    ])
  })

  it('HTML 属性里的 &amp; 实体还原为 &', () => {
    expect(extractStreamUrlsFromHtml('<a href="https://cdn.example.com/x.m3u8?a=1&amp;b=2">'))
      .toEqual(['https://cdn.example.com/x.m3u8?a=1&b=2'])
  })

  it('JS/JSON 转义斜杠形态（https:\\/\\/...）还原后提取', () => {
    expect(extractStreamUrlsFromHtml(`{"url":"https:\\/\\/cdn.example.com\\/vod\\/x.m3u8"}`))
      .toEqual(['https://cdn.example.com/vod/x.m3u8'])
  })

  it('站点相对地址按 baseUrl 解析；无 baseUrl 时跳过', () => {
    const html = "url: '/hls/813/x/index.m3u8',"
    expect(extractStreamUrlsFromHtml(html, 'https://vv.jisuzyv.com/play/aOYlyyrd'))
      .toEqual(['https://vv.jisuzyv.com/hls/813/x/index.m3u8'])
    expect(extractStreamUrlsFromHtml(html)).toEqual([])
  })

  it('协议相对地址（//host/x.m3u8）按 baseUrl 协议解析', () => {
    expect(extractStreamUrlsFromHtml("const v = '//cdn.example.com/x.m3u8';", 'https://page.example.com/play/1'))
      .toEqual(['https://cdn.example.com/x.m3u8'])
  })

  it('内网相对地址解析后同样被守卫拒绝', () => {
    expect(extractStreamUrlsFromHtml("url: '/hls/x/index.m3u8',", 'http://192.168.1.1:8080/play/1'))
      .toEqual([])
  })

  it('非流地址后缀不误报（foo.m3u8bar 不是 m3u8）', () => {
    expect(extractStreamUrlsFromHtml("const x = 'https://cdn.example.com/foo.m3u8bak';")).toEqual([])
  })

  it('空 HTML 返回空数组', () => {
    expect(extractStreamUrlsFromHtml('')).toEqual([])
  })
})

describe('isSafeOutboundHttpUrl', () => {
  it.each([
    ['https://vv.jisuzyv.com/play/aOYlyyrd', true],
    ['http://example.com/x.m3u8', true],
    ['https://p.jisuts.com:999/hls/a/b/c/plist0.ts', true],
  ])('公网地址放行：%s', (url, expected) => {
    expect(isSafeOutboundHttpUrl(url)).toBe(expected)
  })

  it.each([
    ['http://localhost/play/x'],
    ['http://127.0.0.1:8080/x'],
    ['http://0.0.0.0/x'],
    ['http://10.1.2.3/x'],
    ['http://172.16.0.1/x'],
    ['http://172.31.255.255/x'],
    ['http://192.168.1.1/x'],
    ['http://169.254.1.1/x'],
    ['http://100.64.0.1/x'],
    ['http://224.0.0.1/x'],
    ['http://[::1]/x'],
    ['http://nas.internal/x'],
    ['http://2130706433/x'],
    ['file:///etc/passwd'],
    ['ftp://example.com/x'],
    ['not a url'],
  ])('内网/环回/保留/非 http(s) 拒绝：%s', (url) => {
    expect(isSafeOutboundHttpUrl(url)).toBe(false)
  })

  it('172.32+ 与 100.128+ 不是保留段，放行', () => {
    expect(isSafeOutboundHttpUrl('http://172.32.0.1/x')).toBe(true)
    expect(isSafeOutboundHttpUrl('http://100.128.0.1/x')).toBe(true)
  })
})

describe('resolveMediaFromPlayPage', () => {
  const okResp = (body: string, contentType = 'text/html') => ({
    ok: true,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => body,
  }) as unknown as Response

  it('已是直链 / 非公网地址：直接返回 null（不发起请求）', async () => {
    let called = false
    const spy: typeof fetch = (async () => { called = true; return okResp('') }) as unknown as typeof fetch
    await expect(resolveMediaFromPlayPage('https://cdn.example.com/a/index.m3u8', { fetchImpl: spy })).resolves.toBeNull()
    await expect(resolveMediaFromPlayPage('http://localhost/play/x', { fetchImpl: spy })).resolves.toBeNull()
    expect(called).toBe(false)
  })

  it('jisu 包装页：提取内嵌 m3u8', async () => {
    const fetchImpl: typeof fetch = (async () => okResp(JISU_PAGE_HTML)) as unknown as typeof fetch
    await expect(resolveMediaFromPlayPage('https://vv.jisuzyv.com/play/aOYlyyrd', { fetchImpl }))
      .resolves.toBe('https://vv.jisuzyv.com/play/aOYlyyrd/index.m3u8')
  })

  it('非 2xx 响应返回 null', async () => {
    const fetchImpl: typeof fetch = (async () => ({ ok: false })) as unknown as typeof fetch
    await expect(resolveMediaFromPlayPage('https://vv.jisuzyv.com/play/x', { fetchImpl })).resolves.toBeNull()
  })

  it('非文本 content-type（regex 漏判的媒体直链）不读体直接返回 null', async () => {
    let bodyRead = false
    const fetchImpl: typeof fetch = (async () => ({
      ok: true,
      headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'video/mp4' : null) },
      text: async () => { bodyRead = true; return '' },
    })) as unknown as typeof fetch
    await expect(resolveMediaFromPlayPage('https://cdn.example.com/movie.avi', { fetchImpl })).resolves.toBeNull()
    expect(bodyRead).toBe(false)
  })

  it('page 直出 m3u8（content-type mpegurl）：地址即流地址', async () => {
    const fetchImpl: typeof fetch = (async () => ({
      ok: true,
      headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/vnd.apple.mpegurl' : null) },
      text: async () => { throw new Error('不应读体') },
    })) as unknown as typeof fetch
    await expect(resolveMediaFromPlayPage('https://cdn.example.com/play/x', { fetchImpl }))
      .resolves.toBe('https://cdn.example.com/play/x')
  })

  it('JS 动态拼装页抓不到字面量：兜底探测 page + /index.m3u8（jisu 固定形态）', async () => {
    const calls: string[] = []
    const fetchImpl: typeof fetch = (async (input: unknown) => {
      const url = String(input)
      calls.push(url)
      if (calls.length === 1) return okResp('new DPlayer({video: playUrl})') // 页面无字面量
      return {
        ok: true,
        headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/vnd.apple.mpegurl' : null) },
      } as unknown as Response
    }) as unknown as typeof fetch
    await expect(resolveMediaFromPlayPage('https://vv.jisuzyv.com/play/aOYlyyrd', { fetchImpl }))
      .resolves.toBe('https://vv.jisuzyv.com/play/aOYlyyrd/index.m3u8')
    expect(calls[1]).toBe('https://vv.jisuzyv.com/play/aOYlyyrd/index.m3u8')
  })

  it('兜底探测非 mpegurl 时放弃返回 null', async () => {
    const fetchImpl: typeof fetch = (async (input: unknown) => {
      const url = String(input)
      if (url.endsWith('/index.m3u8')) {
        return { ok: true, headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'text/html' : null) } } as unknown as Response
      }
      return okResp('nothing here')
    }) as unknown as typeof fetch
    await expect(resolveMediaFromPlayPage('https://vv.jisuzyv.com/play/x', { fetchImpl })).resolves.toBeNull()
  })

  it('页面只内嵌内网流地址时拒绝（防借播放器探测内网）', async () => {
    const fetchImpl: typeof fetch = (async () => okResp("const v = 'http://192.168.1.5/live/index.m3u8';")) as unknown as typeof fetch
    await expect(resolveMediaFromPlayPage('https://evil.example.com/page', { fetchImpl })).resolves.toBeNull()
  })

  it('抓取抛错返回 null', async () => {
    const fetchImpl: typeof fetch = (async () => { throw new Error('boom') }) as unknown as typeof fetch
    await expect(resolveMediaFromPlayPage('https://vv.jisuzyv.com/play/x', { fetchImpl })).resolves.toBeNull()
  })
})
