// webdav-media-service 缓存语义单测：ETag/Last-Modified 回传、条件请求透传 304、缓存头分档。
// 用真实回环 HTTP 上游 + 真实代理服务（零 electron 依赖），验证的是字节级行为而不是实现细节。
import { afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { davCacheControl, registerWebDAVAccount, stopWebDAVMediaService } from './webdav-media-service.js'

const IMAGE_ETAG = '"abc123"'
const LAST_MODIFIED = 'Wed, 21 Oct 2015 07:28:00 GMT'

/** 上游：/a.jpg 带 ETag 且认 If-None-Match；/v.mp4 无校验器 */
function startUpstream() {
  const conditionalHits = []
  const srv = http.createServer((req, res) => {
    conditionalHits.push(req.headers['if-none-match'] || '')
    if (req.url === '/a.jpg') {
      if (req.headers['if-none-match'] === IMAGE_ETAG) {
        res.writeHead(304, { ETag: IMAGE_ETAG })
        res.end()
        return
      }
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        ETag: IMAGE_ETAG,
        'Last-Modified': LAST_MODIFIED,
        'Content-Length': 3,
      })
      res.end('jpg')
      return
    }
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': 4 })
    res.end('mp4!')
  })
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, conditionalHits }))
  })
}

let upstream = null
afterEach(async () => {
  stopWebDAVMediaService()
  if (upstream) await new Promise(r => upstream.srv.close(r))
  upstream = null
})

async function proxyUrl(path) {
  const acc = await registerWebDAVAccount({
    baseUrl: `http://127.0.0.1:${upstream.port}`,
    username: 'u',
    password: 'p',
  })
  return `http://127.0.0.1:${acc.port}/dav?token=${acc.token}&acc=${acc.accId}&path=${encodeURIComponent(path)}`
}

describe('dav 代理缓存语义', () => {
  it('缓存头只给图片新鲜期，媒体流不缓存', () => {
    expect(davCacheControl('image/jpeg')).toBe('private, max-age=3600, must-revalidate')
    expect(davCacheControl('IMAGE/WEBP')).toBe('private, max-age=3600, must-revalidate')
    expect(davCacheControl('video/mp4')).toBe('private, no-store')
    expect(davCacheControl(undefined)).toBe('private, no-store')
  })

  it('图片：回传上游 ETag / Last-Modified 与图片缓存头', async () => {
    upstream = await startUpstream()
    const res = await fetch(await proxyUrl('/a.jpg'))
    expect(res.status).toBe(200)
    expect(res.headers.get('etag')).toBe(IMAGE_ETAG)
    expect(res.headers.get('last-modified')).toBe(LAST_MODIFIED)
    expect(res.headers.get('cache-control')).toBe('private, max-age=3600, must-revalidate')
    expect(await res.text()).toBe('jpg')
  })

  it('带 If-None-Match 时透传上游 → 304 且无体', async () => {
    upstream = await startUpstream()
    const res = await fetch(await proxyUrl('/a.jpg'), { headers: { 'If-None-Match': IMAGE_ETAG } })
    expect(res.status).toBe(304)
    expect(res.headers.get('etag')).toBe(IMAGE_ETAG)
    expect(await res.text()).toBe('')
    expect(upstream.conditionalHits.at(-1)).toBe(IMAGE_ETAG)
  })

  it('视频：no-store，且不透传条件头（Range 请求不该被条件化）', async () => {
    upstream = await startUpstream()
    const res = await fetch(await proxyUrl('/v.mp4'), { headers: { 'If-None-Match': IMAGE_ETAG, Range: 'bytes=0-1' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(upstream.conditionalHits.at(-1)).toBe('')
  })
})
