import { describe, it, expect, vi, afterEach } from 'vitest'
import { classifyUniRequestError, UniHttpClient } from '../http'
import { HttpError, isHttpError } from '@zplayer/shared/core'

describe('classifyUniRequestError（uni.request fail 分类）', () => {
  it('errMsg 含 timeout → timeout（全平台可靠）', () => {
    expect(classifyUniRequestError('request:fail timeout', 'https://a.com', true).kind).toBe('timeout')
    expect(classifyUniRequestError('request:fail timeout', 'http://a.com', false).kind).toBe('timeout')
  })

  it('app 构建 + request:fail + http:// 明文 → cleartext-blocked（ATS 拦截高置信）', () => {
    const shape = classifyUniRequestError('request:fail', 'http://api.example.com/api.php', true)
    expect(shape.kind).toBe('cleartext-blocked')
    expect(shape.url).toBe('http://api.example.com/api.php')
    expect(shape.raw).toBe('request:fail')
  })

  it('h5 构建不产出 cleartext-blocked（CORS/DNS 与明文拦截不可区分，诚实归 network）', () => {
    expect(classifyUniRequestError('request:fail', 'http://api.example.com', false).kind).toBe('network')
    expect(classifyUniRequestError('request:fail', 'http://api.example.com', false).raw).toBe('request:fail')
  })

  it('app + https:// 的 request:fail → network（原因不可辨，不猜）', () => {
    expect(classifyUniRequestError('request:fail', 'https://a.com', true).kind).toBe('network')
  })

  it('空 errMsg 兜底 request:fail 原文', () => {
    const shape = classifyUniRequestError('', 'https://a.com', true)
    expect(shape.kind).toBe('network')
    expect(shape.raw).toBe('request:fail')
  })
})

describe('uni 客户端 reject 包装 HttpError（instanceof Error 兼容现存 catch）', () => {
  it('httpError 是 Error 实例且 message 非空（adapter 的 (e as Error).message 路径零破坏）', () => {
    const e = new HttpError(classifyUniRequestError('request:fail', 'http://a.com', true))
    expect(e).toBeInstanceOf(Error)
    expect(e.message).toContain('cleartext-blocked')
    expect(e.message).toContain('http://a.com')
    expect(e.message.length).toBeGreaterThan(0)
  })
})

describe('uniHttpClient 端到端（stub 全局 uni.request，锁死「不新增 reject 行为」）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('success + 非 2xx：仍然 resolve（绝不为 HTTP 状态新增 reject）', async () => {
    vi.stubGlobal('uni', {
      request: (options: any) => options.success({ statusCode: 404, data: 'not found' }),
    })
    const client = new UniHttpClient()
    const res = await client.request({ url: 'https://a.com/api' })
    expect(res.statusCode).toBe(404)
  })

  it('fail + request:fail timeout：以 HttpError reject 且 kind=timeout', async () => {
    vi.stubGlobal('uni', {
      request: (options: any) => options.fail({ errMsg: 'request:fail timeout' }),
    })
    const client = new UniHttpClient()
    await expect(client.request({ url: 'https://a.com/api' })).rejects.toSatisfy((e: unknown) => {
      return isHttpError(e) && e.kind === 'timeout'
    })
  })

  it('fail + request:fail（vitest 视为 H5 构建）：reject HttpError kind=network', async () => {
    vi.stubGlobal('uni', {
      request: (options: any) => options.fail({ errMsg: 'request:fail' }),
    })
    const client = new UniHttpClient()
    await expect(client.request({ url: 'https://a.com/api' })).rejects.toSatisfy((e: unknown) => {
      return isHttpError(e) && (e as HttpError).kind === 'network'
    })
  })
})
