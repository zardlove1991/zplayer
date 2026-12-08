// apps/desktop/electron/ipc-fetch-service.test.js
// 纯函数层测试：scheme 白名单 / GBK 表单重编码 / 响应体 charset 解码 / 证书放行名单。
// 顺手锁死 host-policy 三处消费方的行为等价（IPC 分流 / 可选代理 / 缓存下载 Referer），
// host 策略表迁移（原 http.ts IPC_HOST_PATTERNS + main.js PROXY_OPTIONAL + cache-downloader
// buildResourceHeaders 的 if/else 链）不增不减。注册 IPC 通道的部分依赖 electron，不在测试范围。

import { describe, it, expect } from 'vitest'
import {
  isHttpUrl,
  encodeFormBodyCharset,
  decodeIpcFetchBody,
  shouldRelaxCert,
} from './ipc-fetch-service.js'
import { hostNeedsIpc, hostNeedsProxy, matchHeaderPolicy, HOST_POLICY } from '../../../packages/desktop-ui/src/platform/host-policy.js'
import { buildResourceHeaders } from './cache-downloader.js'

describe('isHttpUrl（scheme 白名单，2026-09 审计 3.10）', () => {
  it('http/https 放行（大小写不敏感）', () => {
    expect(isHttpUrl('http://a.com/x')).toBe(true)
    expect(isHttpUrl('https://a.com/x')).toBe(true)
    expect(isHttpUrl('HTTPS://a.com')).toBe(true)
  })

  it('其他协议 / 空值 / 非字符串全部拒绝', () => {
    expect(isHttpUrl('file:///etc/passwd')).toBe(false)
    expect(isHttpUrl('javascript:alert(1)')).toBe(false)
    expect(isHttpUrl('data:text/html,x')).toBe(false)
    expect(isHttpUrl('ftp://a.com')).toBe(false)
    expect(isHttpUrl('')).toBe(false)
    expect(isHttpUrl(undefined)).toBe(false)
    expect(isHttpUrl(null)).toBe(false)
    expect(isHttpUrl(123)).toBe(false)
  })
})

describe('encodeFormBodyCharset（GBK 表单重编码）', () => {
  it('值逐字节百分号编码（ASCII 也走 %XX），键名走 encodeURIComponent', () => {
    // 斗破苍穹 GBK = b6b7 c6c6 b2d4 f1b7（iconv-lite 实测）；ASCII '1' 同样逐字节 → %31
    const out = encodeFormBodyCharset('s=斗破苍穹&t=1', 'gbk')
    expect(out).toBe('s=%B6%B7%C6%C6%B2%D4%F1%B7&t=%31')
  })

  it('URLSearchParams 先解码再按目标 charset 重编（+ 为空格 → %20）', () => {
    const out = encodeFormBodyCharset('a=b+c&d=%E9%9B%A8', 'gbk')
    // d 的值先被 URLSearchParams 解码回「雨」（GBK D3EA），a 的值 'b c' 逐字节 → %62%20%63
    expect(out).toBe('a=%62%20%63&d=%D3%EA')
  })

  it('非法 charset 走 iconv 抛错路径 → 原文返回（不崩溃）', () => {
    const body = 'kw=斗破'
    expect(encodeFormBodyCharset(body, 'not-a-real-charset')).toBe(body)
  })
})

describe('decodeIpcFetchBody（charset 探测 + JSON 嗅探）', () => {
  it('Content-Type 带 charset=gbk → 按 GBK 解码', () => {
    // 「斗破苍穹」的 GBK 字节（iconv-lite 同源向量）
    const gbk = Buffer.from([0xb6, 0xb7, 0xc6, 0xc6, 0xb2, 0xd4, 0xf1, 0xb7])
    expect(decodeIpcFetchBody(gbk, 'text/html; charset=gbk')).toBe('斗破苍穹')
  })

  it('Content-Type 无 charset → 嗅探 HTML meta 标签', () => {
    const html = `<html><head><meta http-equiv="Content-Type" content="text/html; charset=gbk"></head><body>雨</body></html>`
    const buf = Buffer.concat([
      Buffer.from(html.split('雨')[0], 'utf-8'),
      Buffer.from([0xd3, 0xea]), // 「雨」GBK
      Buffer.from(html.split('雨')[1], 'utf-8'),
    ])
    expect(decodeIpcFetchBody(buf, 'text/html')).toContain('雨')
  })

  it('application/json → JSON.parse（失败回退原文）', () => {
    expect(decodeIpcFetchBody(Buffer.from('{"a":1}'), 'application/json')).toEqual({ a: 1 })
    expect(decodeIpcFetchBody(Buffer.from('{bad'), 'application/json')).toBe('{bad')
  })

  it('text/plain 但内容像 JSON → JSON 嗅探解析', () => {
    expect(decodeIpcFetchBody(Buffer.from('  {"x":2} '), 'text/plain')).toEqual({ x: 2 })
    expect(decodeIpcFetchBody(Buffer.from('[1,2]'), 'text/plain')).toEqual([1, 2])
    expect(decodeIpcFetchBody(Buffer.from('plain text'), 'text/plain')).toBe('plain text')
  })

  it('默认 UTF-8', () => {
    expect(decodeIpcFetchBody(Buffer.from('你好'), '')).toBe('你好')
  })
})

describe('shouldRelaxCert（酷狗 CDN 证书域名不匹配放行名单）', () => {
  it('kugou 域命中，其他域名/非法 URL 不命中', () => {
    expect(shouldRelaxCert('https://mobilecdn.kugou.com/api/v3/search')).toBe(true)
    expect(shouldRelaxCert('https://wwwapi.kugou.com/x')).toBe(true)
    expect(shouldRelaxCert('https://example.com')).toBe(false)
    expect(shouldRelaxCert('not a url')).toBe(false)
  })
})

describe('hostNeedsIpc（原 http.ts IPC_HOST_PATTERNS 语义迁移）', () => {
  it('受限域名命中（含子域）', () => {
    expect(hostNeedsIpc('quark.cn')).toBe(true)
    expect(hostNeedsIpc('vt.quark.cn')).toBe(true)
    expect(hostNeedsIpc('api.bilibili.com')).toBe(true)
    expect(hostNeedsIpc('wis.qq.com')).toBe(true)
    expect(hostNeedsIpc('mobilecdn.kugou.com')).toBe(true)
    expect(hostNeedsIpc('opencode.ai')).toBe(true)
    expect(hostNeedsIpc('api.themoviedb.org')).toBe(true)
    expect(hostNeedsIpc('image.tmdb.org')).toBe(true) // TMDB 图床：海报/演员照走主进程代取
    expect(hostNeedsIpc('m.douban.com')).toBe(true)
    expect(hostNeedsIpc('music.163.com')).toBe(true)
    expect(hostNeedsIpc('api.github.com')).toBe(true)
    expect(hostNeedsIpc('localhost')).toBe(true)
    expect(hostNeedsIpc('127.0.0.1')).toBe(true)
  })

  it('不受限域名 / 仅前缀相似不命中', () => {
    expect(hostNeedsIpc('example.com')).toBe(false)
    expect(hostNeedsIpc('notquark.cn.example.com')).toBe(false) // 锚定正则：仅按域后缀匹配
    expect(hostNeedsIpc('evil-quark.cn')).toBe(false)
  })

  it('表内 needsIpc 行数 = 22（原 20 条 + ip-api.com 天气定位行 + tmdb.org 图床行）', () => {
    expect(HOST_POLICY.filter(r => r.needsIpc).length).toBe(22)
  })
})

describe('hostNeedsProxy（原 main.js PROXY_OPTIONAL_HOST_PATTERNS 语义迁移）', () => {
  it('themoviedb.org / github.com 及其子域命中', () => {
    expect(hostNeedsProxy('themoviedb.org')).toBe(true)
    expect(hostNeedsProxy('api.themoviedb.org')).toBe(true)
    expect(hostNeedsProxy('image.tmdb.org')).toBe(true) // 2026-12-06 起图床也走代理（海报直连被墙）
    expect(hostNeedsProxy('tmdb.org')).toBe(true)
    expect(hostNeedsProxy('github.com')).toBe(true)
    expect(hostNeedsProxy('api.github.com')).toBe(true)
  })

  it('其他域名不命中', () => {
    expect(hostNeedsProxy('example.com')).toBe(false)
    expect(hostNeedsProxy('github.example.com')).toBe(false)
  })

  it('表内 needsProxy 行数 = 3（原 2 条 + tmdb.org 图床行）', () => {
    expect(HOST_POLICY.filter(r => r.needsProxy).length).toBe(3)
  })
})

describe('matchHeaderPolicy + buildResourceHeaders（原 buildResourceHeaders if/else 链迁移）', () => {
  it('B站 CDN host → www.bilibili.com Referer', () => {
    expect(matchHeaderPolicy('https://upos-sz-mirror08c.bilivideo.com/x.m4s', 'upos-sz-mirror08c.bilivideo.com')?.referer)
      .toBe('https://www.bilibili.com')
    expect(matchHeaderPolicy('https://evil-bilivideo.com/x', 'evil-bilivideo.com')?.referer)
      .toBe('https://www.bilibili.com') // includes 语义与原实现一致
  })

  it('URL 含 /upgcxcode/（路径判断）也命中 B站行', () => {
    expect(matchHeaderPolicy('https://cdn.example.com/upgcxcode/abc/x.m4s', 'cdn.example.com')?.referer)
      .toBe('https://www.bilibili.com')
  })

  it('夸克 → vt.quark.cn；豆瓣图床 → www.douban.com；其他 → origin 兜底', () => {
    expect(matchHeaderPolicy('https://drive.quark.cn/x', 'drive.quark.cn')?.referer).toBe('https://vt.quark.cn/')
    expect(matchHeaderPolicy('https://img1.doubanio.com/a.jpg', 'img1.doubanio.com')?.referer).toBe('https://www.douban.com/')
    expect(matchHeaderPolicy('https://cdn.example.com/a.jpg', 'cdn.example.com')).toBeNull()
  })

  it('buildResourceHeaders 端到端等价：默认 UA + 命中行 Referer', () => {
    const h1 = buildResourceHeaders('https://upos-sz-mirror08c.bilivideo.com/x.m4s')
    expect(h1['User-Agent']).toContain('Chrome/145')
    expect(h1['Referer']).toBe('https://www.bilibili.com')

    const h2 = buildResourceHeaders('https://vt.quark.cn/search')
    expect(h2['Referer']).toBe('https://vt.quark.cn/')

    const h3 = buildResourceHeaders('https://img2.doubanio.com/view/avatar.jpg')
    expect(h3['Referer']).toBe('https://www.douban.com/')

    const h4 = buildResourceHeaders('https://example.com/music.mp3')
    expect(h4['Referer']).toBe('https://example.com/') // origin 兜底
  })

  it('调用方已带的 UA/Referer 不被覆盖', () => {
    const h = buildResourceHeaders('https://vt.quark.cn/search', {
      'User-Agent': 'custom-ua',
      Referer: 'https://custom.referer/',
    })
    expect(h['User-Agent']).toBe('custom-ua')
    expect(h['Referer']).toBe('https://custom.referer/')
  })

  it('非法 URL：UA 照补，Referer 不设（原 try/catch 语义）', () => {
    const h = buildResourceHeaders('::::not-a-url')
    expect(h['User-Agent']).toContain('Chrome/145')
    expect(h['Referer']).toBeUndefined()
  })
})
