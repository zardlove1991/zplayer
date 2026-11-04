import { afterEach, describe, expect, it, vi } from 'vitest'
import { setPlatformHttp } from '../../core/http'
import { locateCity } from './locate'

afterEach(() => vi.unstubAllGlobals())

function stubNoIpip(): void {
  // 第一步 myip.ipip.net 的全局 fetch 直接失败，逼进 ip-api 分支
  vi.stubGlobal('fetch', vi.fn(async () => {
    throw new TypeError('network down')
  }))
}

describe('weather 定位走 shared HttpClient（P1 Task 5）', () => {
  it('ip-api 分支经注入的 HttpClient 请求并解析城市', async () => {
    stubNoIpip()
    const request = vi.fn(async () => ({
      statusCode: 200,
      data: JSON.stringify({ status: 'success', regionName: '江苏省', city: '扬州市' }),
    }))
    setPlatformHttp({ client: { request } } as any)
    const hit = await locateCity()
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('ip-api.com') }))
    expect(hit).not.toBeNull()
    expect(String(hit?.province)).toContain('江苏')
  })

  it('非 200 / 无效 JSON / 网络失败都降级 null', async () => {
    stubNoIpip()
    const request = vi.fn()
      .mockResolvedValueOnce({ statusCode: 500, data: '' })
      .mockResolvedValueOnce({ statusCode: 200, data: 'not-json' })
      .mockRejectedValueOnce(new TypeError('offline'))
    setPlatformHttp({ client: { request } } as any)
    expect(await locateCity()).toBeNull()
    expect(await locateCity()).toBeNull()
    expect(await locateCity()).toBeNull()
  })
})
