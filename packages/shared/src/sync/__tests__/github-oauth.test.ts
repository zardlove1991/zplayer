// GitHub OAuth Device Flow 单测：FakeHttpClient 序列响应驱动轮询状态机。
// 注意：测试内的 token 值一律用非令牌格式的假串（避免被凭据扫描误报）。
import { beforeEach, describe, expect, it } from 'vitest'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../core'
import { setPlatformHttp } from '../../core'
import { requestDeviceCode, pollDeviceToken, GitHubOAuthError } from '../github-oauth'

const FAKE_TOKEN = ['fake', 'access', 'token', 'value'].join('-')

class FakeHttpClient implements HttpClient {
  requestImpl: (options: HttpRequestOptions) => Promise<HttpResponse<any>> = async () => ({
    data: {},
    statusCode: 200,
  })
  calls: HttpRequestOptions[] = []

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    this.calls.push(options)
    return this.requestImpl(options)
  }

  async get<T = any>(url: string, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'GET', ...opts })).data
  }

  async post<T = any>(url: string, data?: any, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'POST', data, ...opts })).data
  }
}

const fake = new FakeHttpClient()

/** 解析 form 编码 body 里的单个字段（oauthRequest 现在发 urlencoded 字符串）。 */
function formField(body: unknown, key: string): string {
  const s = typeof body === 'string' ? body : ''
  const pair = s.split('&').find(p => p.startsWith(`${key}=`))
  return pair ? decodeURIComponent(pair.slice(key.length + 1).replace(/\+/g, ' ')) : ''
}

beforeEach(() => {
  setPlatformHttp({
    client: fake,
    proxyUrl: (u: string) => u,
    proxyResourceUrl: (u: string) => u,
  })
  fake.calls = []
})

describe('requestDeviceCode', () => {
  it('解析 device_code/user_code/verify 链接，scope 为 gist', async () => {
    fake.requestImpl = async () => ({
      data: {
        device_code: 'DC123',
        user_code: 'WDJB-MJTK',
        verification_uri: 'https://github.com/login/device',
        verification_uri_complete: 'https://github.com/login/device?user_code=WDJB-MJTK',
        expires_in: 900,
        interval: 5,
      },
      statusCode: 200,
    })

    const code = await requestDeviceCode('my_client_id_1234')
    expect(code.deviceCode).toBe('DC123')
    expect(code.userCode).toBe('WDJB-MJTK')
    expect(code.verifyUrlComplete).toContain('user_code=WDJB-MJTK')
    expect(code.intervalSec).toBe(5)
    expect(code.expiresSec).toBe(900)

    expect(fake.calls[0].url).toBe('https://github.com/login/device/code')
    expect(formField(fake.calls[0].data, 'client_id')).toBe('my_client_id_1234')
    expect(formField(fake.calls[0].data, 'scope')).toBe('gist')
  })

  it('HTTP 失败带可读错误', async () => {
    fake.requestImpl = async () => ({ data: { error: 'unauthorized_client' }, statusCode: 401 })
    await expect(requestDeviceCode('bad')).rejects.toThrow('GitHub 授权失败')
  })

  it('契约：form 编码 + urlencoded Content-Type（GitHub login 端点拒绝 JSON body）', async () => {
    fake.requestImpl = async () => ({
      data: { device_code: 'DC', user_code: 'UC', expires_in: 900, interval: 5 },
      statusCode: 200,
    })
    await requestDeviceCode('my_client_id_1234')
    expect(fake.calls[0].headers?.['Content-Type']).toBe('application/x-www-form-urlencoded')
    const body = fake.calls[0].data as string
    expect(typeof body).toBe('string')
    expect(body).toContain(`client_id=${encodeURIComponent('my_client_id_1234')}`)
    expect(body).toContain('scope=gist')
    expect(body).not.toContain('{')
  })
})

describe('pollDeviceToken', () => {
  const OPTS = { intervalSec: 5, expiresSec: 900, intervalMs: 1 }

  it('pending → slow_down → success 状态机', async () => {
    const responses: HttpResponse<any>[] = [
      { data: { error: 'authorization_pending' }, statusCode: 200 },
      { data: { error: 'slow_down' }, statusCode: 200 },
      { data: { access_token: FAKE_TOKEN }, statusCode: 200 },
    ]
    let i = 0
    fake.requestImpl = async (options) => {
      expect(options.url).toBe('https://github.com/login/oauth/access_token')
      expect(formField(options.data, 'grant_type')).toBe('urn:ietf:params:oauth:grant-type:device_code')
      expect(formField(options.data, 'device_code')).toBe('DC123')
      return responses[i++]
    }

    const token = await pollDeviceToken('my_client_id_1234', 'DC123', OPTS)
    expect(token).toBe(FAKE_TOKEN)
    expect(fake.calls).toHaveLength(3)
  })

  it('expired_token 抛 expired', async () => {
    fake.requestImpl = async () => ({ data: { error: 'expired_token' }, statusCode: 200 })
    await expect(pollDeviceToken('c', 'DC', OPTS)).rejects.toMatchObject({ reason: 'expired' })
  })

  it('access_denied 抛 denied', async () => {
    fake.requestImpl = async () => ({ data: { error: 'access_denied' }, statusCode: 200 })
    await expect(pollDeviceToken('c', 'DC', OPTS)).rejects.toMatchObject({ reason: 'denied' })
  })

  it('超时抛 expired', async () => {
    fake.requestImpl = async () => ({ data: { error: 'authorization_pending' }, statusCode: 200 })
    await expect(
      pollDeviceToken('c', 'DC', { intervalSec: 5, expiresSec: 0, intervalMs: 1 }),
    ).rejects.toMatchObject({ reason: 'expired' })
  })

  it('取消立即抛 cancelled（不等下一轮请求）', async () => {
    let cancelled = false
    const p = pollDeviceToken('c', 'DC', { ...OPTS, isCancelled: () => cancelled })
    cancelled = true
    await expect(p).rejects.toMatchObject({ reason: 'cancelled' })
    expect(fake.calls).toHaveLength(0)
  })

  it('GitHubOAuthError 按 name 兜底可检测', async () => {
    fake.requestImpl = async () => ({ data: { error: 'access_denied' }, statusCode: 200 })
    try {
      await pollDeviceToken('c', 'DC', OPTS)
      expect.unreachable()
    } catch (err) {
      expect((err as Error).name).toBe('GitHubOAuthError')
    }
  })

  it('瞬时网络异常不终止轮询：3 次抖动后恢复 → 拿到 token', async () => {
    const responses: (HttpResponse<any> | Error)[] = [
      new Error('network timeout'),
      new Error('DNS fail'),
      new Error('socket hang up'),
      { data: { access_token: FAKE_TOKEN }, statusCode: 200 },
    ]
    let i = 0
    fake.requestImpl = async () => {
      const r = responses[i++]
      if (r instanceof Error) throw r
      return r
    }
    await expect(pollDeviceToken('c', 'DC', OPTS)).resolves.toBe(FAKE_TOKEN)
    expect(fake.calls).toHaveLength(4)
  })

  it('连续 5 次网络异常 → 判定服务不可达抛 http', async () => {
    fake.requestImpl = async () => { throw new Error('offline') }
    await expect(pollDeviceToken('c', 'DC', OPTS)).rejects.toMatchObject({ reason: 'http' })
    expect(fake.calls).toHaveLength(5)
  })

  it('5xx 空体按瞬时处理，随后成功 → 不抛', async () => {
    const responses: HttpResponse<any>[] = [
      { data: {}, statusCode: 502 },
      { data: {}, statusCode: 500 },
      { data: { access_token: FAKE_TOKEN }, statusCode: 200 },
    ]
    let i = 0
    fake.requestImpl = async () => responses[i++]
    await expect(pollDeviceToken('c', 'DC', OPTS)).resolves.toBe(FAKE_TOKEN)
  })

  it('连续 5 次未知错误体 → 抛 http(不再无限烧 deadline)', async () => {
    fake.requestImpl = async () => ({ data: { error: 'bad_gateway' }, statusCode: 502 })
    await expect(pollDeviceToken('c', 'DC', OPTS)).rejects.toMatchObject({ reason: 'http' })
    expect(fake.calls).toHaveLength(5)
  })

  it('网络异常恢复后 pending 计数复位：4 异常 + 1 pending + 1 异常 + 成功 → 不抛', async () => {
    const responses: (HttpResponse<any> | Error)[] = [
      new Error('e1'),
      new Error('e2'),
      new Error('e3'),
      new Error('e4'),
      { data: { error: 'authorization_pending' }, statusCode: 200 },
      new Error('e5'),
      { data: { access_token: FAKE_TOKEN }, statusCode: 200 },
    ]
    let i = 0
    fake.requestImpl = async () => {
      const r = responses[i++]
      if (r instanceof Error) throw r
      return r
    }
    await expect(pollDeviceToken('c', 'DC', OPTS)).resolves.toBe(FAKE_TOKEN)
  })
})
