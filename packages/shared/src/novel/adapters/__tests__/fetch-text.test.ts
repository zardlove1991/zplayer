/**
 * fetchText HTTP 状态码语义单元测试：
 * ≥400 直接抛（死路径/反爬/限流不再被当数据静默解析成 0 结果），<400 原样返回文本。
 * 平台 http 用 setPlatformHttp 桩注入，按 URL 映射状态码。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { setPlatformHttp } from '../../../core/http'
import { fetchText } from '../utils'

const statusByUrl: Record<string, number> = {}
const callCount: Record<string, number> = {}

setPlatformHttp({
  client: {
    async request(options: any) {
      callCount[options.url] = (callCount[options.url] || 0) + 1
      const status = statusByUrl[options.url] ?? 200
      return {
        data: status >= 400 ? `<html>${status}</html>` : `<html>ok content</html>`,
        statusCode: status,
        headers: {},
      }
    },
  },
  proxyUrl: (u: string) => u,
  proxyResourceUrl: (u: string) => u,
} as any)

afterEach(() => {
  for (const key of Object.keys(statusByUrl)) delete statusByUrl[key]
  for (const key of Object.keys(callCount)) delete callCount[key]
})

describe('fetchText HTTP 状态处理', () => {
  it('≥400 抛 HTTP <code>；404 不可重试（默认 retries=2 也只发一次）', async () => {
    statusByUrl['http://test/404'] = 404
    await expect(fetchText('http://test/404')).rejects.toThrow('HTTP 404')
    statusByUrl['http://test/403'] = 403
    await expect(fetchText('http://test/403')).rejects.toThrow('HTTP 403')
    statusByUrl['http://test/502'] = 502
    await expect(fetchText('http://test/502')).rejects.toThrow('HTTP 502')
    expect(callCount['http://test/404']).toBe(1) // HTTP 错误不在 isRetryableError 词表 → 不重试
  })

  it('200 正常返回文本（不抛）', async () => {
    expect(await fetchText('http://test/ok')).toContain('ok content')
  })
})
