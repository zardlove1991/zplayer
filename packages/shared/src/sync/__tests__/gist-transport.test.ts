// gist transport 单测：FakeHttpClient + setPlatformHttp 注入（克隆 ai.test.ts 模式）。
// 断言请求形状（method/url/Authorization/body）、gist id 回填、自愈重建、错误分类。
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../core'
import { setPlatformHttp } from '../../core'
import { createGistTransport, testGistConnection } from '../gist'
import { RateLimitExceededError, SYNC_FILENAME } from '../transport'
import { useSettingStore } from '../../video/stores/setting'

const CONFIG = { token: 'ghp_test', gistId: '', syncPassword: 'pw' }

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

function gistBody(overrides: Record<string, any> = {}) {
  return { id: 'abc123def45678', files: { [SYNC_FILENAME]: { content: 'SNAPSHOT' } }, ...overrides }
}

beforeEach(() => {
  setActivePinia(createPinia())
  setPlatformHttp({
    client: fake,
    proxyUrl: (u: string) => u,
    proxyResourceUrl: (u: string) => u,
  })
  fake.calls = []
})

describe('gist transport：upload', () => {
  it('空 gistId → POST /gists 创建 + gist id 回填 store', async () => {
    fake.requestImpl = async () => ({ data: gistBody(), statusCode: 201 })

    await createGistTransport().upload(CONFIG, SYNC_FILENAME, 'CONTENT')

    expect(fake.calls).toHaveLength(1)
    const call = fake.calls[0]
    expect(call.method).toBe('POST')
    expect(call.url).toBe('https://api.github.com/gists')
    expect(call.headers?.Authorization).toBe('Bearer ghp_test')
    expect((call.data as any).files[SYNC_FILENAME].content).toBe('CONTENT')
    expect((call.data as any).public).toBe(false)
    expect(useSettingStore().githubConfig.gistId).toBe('abc123def45678')
  })

  it('有 gistId → PATCH /gists/:id，不发 POST', async () => {
    fake.requestImpl = async () => ({ data: gistBody(), statusCode: 200 })

    await createGistTransport().upload({ ...CONFIG, gistId: 'abc123def45678' }, SYNC_FILENAME, 'CONTENT')

    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0].method).toBe('PATCH')
    expect(fake.calls[0].url).toBe('https://api.github.com/gists/abc123def45678')
    expect(useSettingStore().githubConfig.gistId).toBe('')
  })

  it('PATCH 404（gist 被外部删除）→ 自动 POST 重建 + 回填新 id', async () => {
    fake.requestImpl = async (options) =>
      options.method === 'PATCH'
        ? { data: { message: 'Not Found' }, statusCode: 404 }
        : { data: gistBody({ id: 'newid0987654321' }), statusCode: 201 }

    await createGistTransport().upload({ ...CONFIG, gistId: 'deadbeef1234' }, SYNC_FILENAME, 'CONTENT')

    expect(fake.calls.map(c => c.method)).toEqual(['PATCH', 'POST'])
    expect(useSettingStore().githubConfig.gistId).toBe('newid0987654321')
  })

  it('恶意 gistId（路径逃逸）被本地校验拒绝，零 HTTP 调用', async () => {
    await expect(
      createGistTransport().upload({ ...CONFIG, gistId: '../../evil?x=1' }, SYNC_FILENAME, 'CONTENT'),
    ).rejects.toThrow('Gist ID 格式无效')
    expect(fake.calls).toHaveLength(0)
  })

  it('超过 1MB 本地守卫先抛，零 HTTP 调用', async () => {
    const big = 'x'.repeat(1_000_001)
    await expect(createGistTransport().upload(CONFIG, SYNC_FILENAME, big)).rejects.toThrow('1MB')
    expect(fake.calls).toHaveLength(0)
  })
})

describe('gist transport：download', () => {
  it('无 gistId → 零 HTTP 调用返回 null（远端还没有快照）', async () => {
    expect(await createGistTransport().download(CONFIG, SYNC_FILENAME)).toBeNull()
    expect(fake.calls).toHaveLength(0)
  })

  it('200 取文件内容；文件缺失返回 null；404 返回 null', async () => {
    const t = createGistTransport()
    fake.requestImpl = async () => ({ data: gistBody(), statusCode: 200 })
    expect(await t.download({ ...CONFIG, gistId: 'abc123def45678' }, SYNC_FILENAME)).toBe('SNAPSHOT')

    fake.calls = []
    fake.requestImpl = async () => ({ data: { id: 'x' , files: {} }, statusCode: 200 })
    expect(await t.download({ ...CONFIG, gistId: 'abc123def45678' }, SYNC_FILENAME)).toBeNull()

    fake.calls = []
    fake.requestImpl = async () => ({ data: { message: 'Not Found' }, statusCode: 404 })
    expect(await t.download({ ...CONFIG, gistId: 'abc123def45678' }, SYNC_FILENAME)).toBeNull()
  })

  it('truncated → 抛错（不安全，不能当正常快照合并）', async () => {
    fake.requestImpl = async () => ({
      data: gistBody({ truncated: true, files: { [SYNC_FILENAME]: { content: null, truncated: true } } }),
      statusCode: 200,
    })
    await expect(
      createGistTransport().download({ ...CONFIG, gistId: 'abc123def45678' }, SYNC_FILENAME),
    ).rejects.toThrow('截断')
  })

  it('网络异常必须 throw，不得折叠成 null', async () => {
    fake.requestImpl = async () => {
      throw new Error('timeout')
    }
    await expect(
      createGistTransport().download({ ...CONFIG, gistId: 'abc123def45678' }, SYNC_FILENAME),
    ).rejects.toThrow('下载请求失败')
  })
})

describe('gist transport：错误映射', () => {
  it.each([
    [401, { message: 'Bad credentials' }, 'token 无效或已被吊销'],
    [403, { message: 'API rate limit exceeded' }, 'rate limit'],
    [403, { message: 'Resource not accessible by integration' }, 'gist 权限'],
    [422, { message: 'Invalid request', errors: [{ message: 'content is too large' }] }, '1MB'],
    [502, { message: 'Server Error' }, 'GitHub 服务异常 HTTP 502'],
  ])('HTTP %i → %s', async (status, body, expected) => {
    fake.requestImpl = async () => ({ data: body, statusCode: status as number })
    if (status === 403 && /rate limit/i.test((body as any).message)) {
      await expect(testGistConnection(CONFIG)).rejects.toThrow(RateLimitExceededError)
    }
    else {
      await expect(testGistConnection(CONFIG)).rejects.toThrow(expected)
    }
  })

  it('403 限流抛 RateLimitExceededError（按 name 兜底可检测）', async () => {
    fake.requestImpl = async () => ({ data: { message: 'API rate limit exceeded' }, statusCode: 403 })
    try {
      await testGistConnection(CONFIG)
      expect.unreachable()
    } catch (err) {
      expect((err as Error).name).toBe('RateLimitExceededError')
    }
  })

  it('testConnection 成功：GET /user 且 login 非空', async () => {
    fake.requestImpl = async () => ({ data: { login: 'octocat' }, statusCode: 200 })
    expect(await testGistConnection(CONFIG)).toBe(true)
    expect(fake.calls[0].url).toBe('https://api.github.com/user')
  })
})

describe('gist transport：安全', () => {
  it('所有请求 URL 不含 token', async () => {
    fake.requestImpl = async () => ({ data: gistBody(), statusCode: 201 })
    await createGistTransport().upload(CONFIG, SYNC_FILENAME, 'CONTENT')
    for (const call of fake.calls) {
      expect(call.url).not.toContain('ghp_test')
      expect(JSON.stringify(call.params ?? {})).not.toContain('ghp_test')
    }
  })
})
