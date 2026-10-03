import { describe, expect, it } from 'vitest'
import { resolveAbsoluteUrl } from '@zplayer/shared/video-cache'

describe('cache-video/url::resolveAbsoluteUrl', () => {
  const BASE = 'https://cdn.example.com/v/playlist.m3u8'

  describe('absolute URLs (pass through)', () => {
    it('passes http URLs through unchanged', () => {
      expect(resolveAbsoluteUrl('http://other.com/x.ts', BASE)).toBe('http://other.com/x.ts')
    })
    it('passes https URLs through unchanged', () => {
      expect(resolveAbsoluteUrl('https://cdn.example.com/v/seg0.ts', BASE)).toBe('https://cdn.example.com/v/seg0.ts')
    })
  })

  describe('relative paths', () => {
    it('resolves bare filename against base directory', () => {
      expect(resolveAbsoluteUrl('seg0.ts', BASE)).toBe('https://cdn.example.com/v/seg0.ts')
    })
    it('resolves subpath against base directory', () => {
      expect(resolveAbsoluteUrl('sub/seg.ts', BASE)).toBe('https://cdn.example.com/v/sub/seg.ts')
    })
    it('resolves ../ against base directory', () => {
      expect(resolveAbsoluteUrl('../img/foo.png', 'https://cdn.example.com/sub/page.html'))
        .toBe('https://cdn.example.com/img/foo.png')
    })
    it('collapses . segments', () => {
      expect(resolveAbsoluteUrl('./a/./b.ts', BASE)).toBe('https://cdn.example.com/v/a/b.ts')
    })
    it('collapses .. segments', () => {
      expect(resolveAbsoluteUrl('a/b/../c.ts', BASE)).toBe('https://cdn.example.com/v/a/c.ts')
    })
    it('does not escape above root with ..', () => {
      expect(resolveAbsoluteUrl('../../../x.ts', BASE)).toBe('https://cdn.example.com/x.ts')
    })
  })

  describe('absolute-path refs', () => {
    it('replaces base path with /-rooted ref', () => {
      expect(resolveAbsoluteUrl('/static/v.js', BASE)).toBe('https://cdn.example.com/static/v.js')
    })
  })

  describe('protocol-relative refs', () => {
    it('inherits base protocol for // refs', () => {
      expect(resolveAbsoluteUrl('//img.example.com/x.png', BASE))
        .toBe('https://img.example.com/x.png')
    })
  })

  /**
   * 模拟 APP 老 webview 缺 URL 全局的真实场景 —— 验证降级路径不依赖 URL 构造函数。
   * 这是修复 "URL is not defined" 报错的核心回归测试。
   */
  describe('fallback when URL global is missing (APP webview)', () => {
    it('still resolves relative URIs without URL global', async () => {
      const originalURL = (globalThis as any).URL
      // 临时移除 URL 全局，强制走字符串降级路径
      // eslint-disable-next-line ts/no-explicit-any
      delete (globalThis as any).URL
      try {
        // 重新 import 才能拿到检测后的行为；使用动态 import 拿到同一份模块的多次求值
        // （C11 收编后模块在 @zplayer/shared/video-cache，query buster 强制重新求值 HAS_URL_GLOBAL）
        const mod = await import(/* @vite-ignore */ `@zplayer/shared/video-cache?cache=${Date.now()}`)
        const resolve = mod.resolveAbsoluteUrl
        expect(resolve('seg0.ts', BASE)).toBe('https://cdn.example.com/v/seg0.ts')
        expect(resolve('../img/foo.png', 'https://cdn.example.com/sub/page.html'))
          .toBe('https://cdn.example.com/img/foo.png')
        expect(resolve('//img.example.com/x.png', BASE))
          .toBe('https://img.example.com/x.png')
        expect(resolve('/static/v.js', BASE))
          .toBe('https://cdn.example.com/static/v.js')
      }
      finally {
        ;(globalThis as any).URL = originalURL
      }
    })
  })
})