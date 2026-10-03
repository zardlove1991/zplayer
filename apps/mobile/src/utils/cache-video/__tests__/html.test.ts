import { describe, expect, it } from 'vitest'
import { extractResourceRefs, rewriteHtmlRefs } from '@zplayer/shared/video-cache'

const SAMPLE_HTML = `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="https://cdn.example.com/style.css">
  <script src="https://cdn.example.com/player.js"></script>
  <style>body { background: url("https://img.example.com/bg.png"); }</style>
</head>
<body>
  <img src="https://img.example.com/poster.jpg" />
  <video src="https://cdn.example.com/master.m3u8" poster="https://img.example.com/p.jpg"></video>
  <iframe src="https://embed.other.com/x?id=1"></iframe>
  <a href="https://www.example.com/about">About</a>
</body>
</html>`

describe('cache-video/html::extractResourceRefs', () => {
  it('extracts script/link/img/video/iframe refs', () => {
    const refs = extractResourceRefs(SAMPLE_HTML, 'https://cdn.example.com/page.html')
    const kinds = refs.map(r => r.kind).sort()
    expect(kinds).toContain('script')
    expect(kinds).toContain('style')
    expect(kinds).toContain('image')
    expect(kinds).toContain('media')
    expect(kinds).toContain('iframe')
  })

  it('does not extract anchor hrefs', () => {
    const refs = extractResourceRefs(SAMPLE_HTML, 'https://cdn.example.com/page.html')
    const about = refs.find(r => r.rawUrl.includes('about'))
    expect(about).toBeUndefined()
  })

  it('extracts inline-style url()', () => {
    const refs = extractResourceRefs(SAMPLE_HTML, 'https://cdn.example.com/page.html')
    const bg = refs.find(r => r.attr === 'inline-url' && r.rawUrl.includes('bg.png'))
    expect(bg).toBeDefined()
    expect(bg!.absoluteUrl).toBe('https://img.example.com/bg.png')
  })

  it('resolves relative URLs against baseUrl', () => {
    const html = `<img src="../img/foo.png">`
    const refs = extractResourceRefs(html, 'https://cdn.example.com/sub/page.html')
    const img = refs.find(r => r.kind === 'image')!
    expect(img.absoluteUrl).toBe('https://cdn.example.com/img/foo.png')
  })

  it('skips javascript: / data: / mailto: / #anchor', () => {
    const html = `<a href="javascript:void(0)">x</a><a href="data:text/plain,abc">y</a><a href="mailto:a@b.com">z</a><a href="#sec">w</a>`
    const refs = extractResourceRefs(html, 'https://cdn.example.com/page.html')
    expect(refs).toHaveLength(0)
  })
})

describe('cache-video/html::rewriteHtmlRefs', () => {
  it('rewrites known URLs to relative paths and leaves others alone', () => {
    const map: Record<string, string> = {
      'https://cdn.example.com/player.js': './_assets/aaaa1111',
      'https://cdn.example.com/style.css': './_assets/bbbb2222',
      'https://img.example.com/poster.jpg': './_assets/cccc3333',
    }
    const out = rewriteHtmlRefs(SAMPLE_HTML, map, 'https://cdn.example.com/page.html')
    expect(out).toContain('src="./_assets/aaaa1111"')
    expect(out).toContain('href="./_assets/bbbb2222"')
    expect(out).toContain('src="./_assets/cccc3333"')
    // 未在 map 中的跨域 iframe 保留原样
    expect(out).toContain('iframe src="https://embed.other.com/x?id=1"')
  })

  it('does not rewrite links in the map', () => {
    const map: Record<string, string> = {
      'https://www.example.com/about': './_assets/deadbeef',
    }
    const out = rewriteHtmlRefs(SAMPLE_HTML, map, 'https://cdn.example.com/page.html')
    expect(out).toContain('href="https://www.example.com/about"')
  })
})