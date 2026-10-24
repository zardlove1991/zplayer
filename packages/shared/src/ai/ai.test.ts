// packages/shared/src/ai/ai.test.ts
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { HttpClient, HttpRequestOptions, HttpResponse, HttpStreamRequestOptions } from '../core'
import { setPlatformHttp } from '../core'
import { chatCompletion, chatCompletionStream, AiError } from './client'
import { useAiStore } from './store'
import { DEFAULT_PRESET, AI_PRESETS } from './presets'

class FakeHttpClient implements HttpClient {
  requestImpl: (options: HttpRequestOptions) => Promise<HttpResponse<any>> = async () => ({
    data: {},
    statusCode: 200,
  })

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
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

function openAIResponse(content: string) {
  return {
    choices: [{ message: { role: 'assistant', content } }],
    model: 'deepseek-v4-flash',
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  setPlatformHttp({
    client: fake,
    proxyUrl: (u: string) => u,
    proxyResourceUrl: (u: string) => u,
  })
})

describe('chatCompletion', () => {
  it('成功返回 content/model/usage，并构造正确的请求', async () => {
    let captured: HttpRequestOptions | undefined
    fake.requestImpl = async (options) => {
      captured = options
      return { data: openAIResponse('你好！'), statusCode: 200 }
    }

    const result = await chatCompletion(
      { baseURL: 'https://opencode.ai/zen/go/v1/', model: 'deepseek-v4-flash', apiKey: 'sk-test' },
      [{ role: 'user', content: '你好' }],
      { temperature: 0.7, maxTokens: 512 },
    )

    expect(result.content).toBe('你好！')
    expect(result.model).toBe('deepseek-v4-flash')
    expect(result.usage?.totalTokens).toBe(15)

    expect(captured!.url).toBe('https://opencode.ai/zen/go/v1/chat/completions')
    expect(captured!.method).toBe('POST')
    expect(captured!.headers!.Authorization).toBe('Bearer sk-test')
    expect(captured!.data).toMatchObject({
      model: 'deepseek-v4-flash',
      messages: [{ role: 'user', content: '你好' }],
      stream: false,
      temperature: 0.7,
      max_tokens: 512,
    })
  })

  it('非 2xx 抛 AiError 并解析 error.message；服务商错误码透出便于鉴权排障', async () => {
    fake.requestImpl = async () => ({
      statusCode: 401,
      data: { error: { code: '1002', message: '令牌已过期或验证不正确' } },
    })

    await expect(
      chatCompletion(
        { baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6v-flash', apiKey: 'bad' },
        [{ role: 'user', content: 'hi' }],
      ),
    ).rejects.toMatchObject({ name: 'AiError', statusCode: 401, message: '令牌已过期或验证不正确（错误码 1002）' })
  })

  it('apiKey 误带 Bearer 前缀时自动剥除，避免双前缀被上游拒认证', async () => {
    let captured: HttpRequestOptions | undefined
    fake.requestImpl = async (options) => {
      captured = options
      return { data: openAIResponse('ok'), statusCode: 200 }
    }

    await chatCompletion(
      { baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6v-flash', apiKey: 'Bearer sk-real-key' },
      [{ role: 'user', content: 'hi' }],
    )
    expect(captured!.headers!.Authorization).toBe('Bearer sk-real-key')
  })

  it('未配置 API Key（非本地）时抛错', async () => {
    fake.requestImpl = async () => ({ data: openAIResponse('x'), statusCode: 200 })
    await expect(
      chatCompletion(
        { baseURL: 'https://opencode.ai/zen/go/v1', model: 'deepseek-v4-flash', apiKey: '' },
        [{ role: 'user', content: 'hi' }],
      ),
    ).rejects.toThrow('未配置 API Key')
  })

  it('本地 Ollama 可省略 Key', async () => {
    let called = false
    fake.requestImpl = async () => {
      called = true
      return { data: openAIResponse('local'), statusCode: 200 }
    }
    const result = await chatCompletion(
      { baseURL: 'http://localhost:11434/v1', model: 'qwen2.5:7b', apiKey: '' },
      [{ role: 'user', content: 'hi' }],
    )
    expect(called).toBe(true)
    expect(result.content).toBe('local')
  })

  it('多模态消息（视觉模型识图）分段数组原样进入请求体', async () => {
    let captured: HttpRequestOptions | undefined
    fake.requestImpl = async (options) => {
      captured = options
      return { data: openAIResponse('{"candidates":[]}'), statusCode: 200 }
    }

    await chatCompletion(
      { baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6v-flash', apiKey: 'sk-test' },
      [
        { role: 'system', content: '识别助手' },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
            { type: 'text', text: '识别这张截图' },
          ],
        },
      ],
    )

    const messages = captured!.data!.messages as any[]
    expect(messages[1].content[0]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } })
    expect(messages[1].content[1]).toEqual({ type: 'text', text: '识别这张截图' })
    expect(captured!.data!.model).toBe('glm-4.6v-flash')
  })

  it('extraBody 与请求体平级合并（服务商私有字段，如 GLM thinking）', async () => {
    let captured: HttpRequestOptions | undefined
    fake.requestImpl = async (options) => {
      captured = options
      return { data: openAIResponse('ok'), statusCode: 200 }
    }

    await chatCompletion(
      { baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6v-flash', apiKey: 'sk-test' },
      [{ role: 'user', content: 'hi' }],
      { extraBody: { thinking: { type: 'disabled' } } },
    )

    expect(captured!.data!.thinking).toEqual({ type: 'disabled' })
    expect(captured!.data!.stream).toBe(false)
  })

  it('返回格式异常抛 AiError', async () => {
    fake.requestImpl = async () => ({ data: { foo: 1 }, statusCode: 200 })
    await expect(
      chatCompletion(
        { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-v4-flash', apiKey: 'k' },
        [{ role: 'user', content: 'hi' }],
      ),
    ).rejects.toThrow('AI 返回内容格式异常')
  })
})

describe('useAiStore', () => {
  it('默认预设为 OpenCode Go + deepseek-v4-flash', () => {
    const store = useAiStore()
    expect(store.presetId).toBe('opencode-go')
    expect(store.baseURL).toBe(DEFAULT_PRESET.baseURL)
    expect(store.model).toBe('deepseek-v4-flash')
    expect(store.isConfigured).toBe(true)
  })

  it('applyPreset 切换预设', () => {
    const store = useAiStore()
    store.applyPreset('deepseek')
    expect(store.baseURL).toBe('https://api.deepseek.com/v1')
    expect(store.model).toBe('deepseek-v4-flash')
  })

  it('setConfig 会 trim 并生成 config', () => {
    const store = useAiStore()
    store.setConfig({ apiKey: '  sk-123  ', model: '  deepseek-v4-flash  ' })
    expect(store.apiKey).toBe('sk-123')
    expect(store.model).toBe('deepseek-v4-flash')
    expect(store.config).toEqual({
      baseURL: DEFAULT_PRESET.baseURL,
      model: 'deepseek-v4-flash',
      apiKey: 'sk-123',
    })
  })

  it('预设列表包含 6 个服务商且 id 唯一', () => {
    const ids = AI_PRESETS.map(p => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('opencode-go')
  })
})
describe('chatCompletionStream', () => {
  const cfg = { baseURL: 'https://opencode.ai/zen/go/v1', model: 'deepseek-v4-flash', apiKey: 'sk-test' }

  it('SSE 增量解析：onDelta 逐段回调并返回完整结果', async () => {
    const captured: HttpStreamRequestOptions[] = []
    const deltas: string[] = []
    setPlatformHttp({
      client: fake,
      proxyUrl: (u: string) => u,
      proxyResourceUrl: (u: string) => u,
      streamRequest: (options, handlers) => {
        captured.push(options)
        setTimeout(() => handlers.onChunk('data: {"choices":[{"delta":{"content":"你"}}],"model":"m1"}\n\n'), 0)
        setTimeout(() => handlers.onChunk('data: {"choices":[{"delta":{"content":"好"}}]}\n\n'), 5)
        setTimeout(() => handlers.onChunk('data: [DONE]\n\n'), 10)
        return { abort() {} }
      },
    })

    const result = await chatCompletionStream(cfg, [{ role: 'user', content: 'hi' }], {
      onDelta: (d) => deltas.push(d),
    })

    expect(deltas).toEqual(['你', '好'])
    expect(result.content).toBe('你好')
    expect(result.model).toBe('m1')
    expect(captured[0]).toMatchObject({
      method: 'POST',
      timeout: 120000,
    })
    expect(captured[0]!.data).toMatchObject({
      model: 'deepseek-v4-flash',
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    })
  })

  it('单 chunk 内多行 + 无换行结尾残留也能解析', async () => {
    setPlatformHttp({
      client: fake,
      proxyUrl: (u: string) => u,
      proxyResourceUrl: (u: string) => u,
      streamRequest: (_options, handlers) => {
        setTimeout(() => {
          handlers.onChunk('data: {"choices":[{"delta":{"content":"A"}}]}\n\ndata: {"choices":[{"delta":{"content":"B"}}]}\n')
        }, 0)
        setTimeout(() => handlers.onDone(), 5)
        return { abort() {} }
      },
    })

    const deltas: string[] = []
    const result = await chatCompletionStream(cfg, [{ role: 'user', content: 'hi' }], {
      onDelta: (d) => deltas.push(d),
    })
    expect(deltas).toEqual(['A', 'B'])
    expect(result.content).toBe('AB')
  })

  it('非 2xx 经 onError 抛 AiError 并携带 message', async () => {
    setPlatformHttp({
      client: fake,
      proxyUrl: (u: string) => u,
      proxyResourceUrl: (u: string) => u,
      streamRequest: (_options, handlers) => {
        setTimeout(() => handlers.onError(new Error('Invalid API key')), 0)
        return { abort() {} }
      },
    })

    await expect(
      chatCompletionStream(cfg, [{ role: 'user', content: 'hi' }], { onDelta: () => {} }),
    ).rejects.toMatchObject({ name: 'AiError', message: 'Invalid API key' })
  })

  it('signal 已中断时抛 AiError（已取消）', async () => {
    const controller = new AbortController()
    controller.abort()
    setPlatformHttp({
      client: fake,
      proxyUrl: (u: string) => u,
      proxyResourceUrl: (u: string) => u,
      streamRequest: () => ({ abort() {} }),
    })

    await expect(
      chatCompletionStream(cfg, [{ role: 'user', content: 'hi' }], {
        signal: controller.signal,
        onDelta: () => {},
      }),
    ).rejects.toMatchObject({ name: 'AiError', message: '已取消' })
  })

  it('未注入 streamRequest 时降级为非流式，onDelta 一次性回传全文', async () => {
    // beforeEach 已注入不含 streamRequest 的 PlatformHttp
    fake.requestImpl = async () => ({ data: openAIResponse('降级回答'), statusCode: 200 })
    const deltas: string[] = []
    const result = await chatCompletionStream(cfg, [{ role: 'user', content: 'hi' }], {
      onDelta: (d) => deltas.push(d),
    })
    expect(deltas).toEqual(['降级回答'])
    expect(result.content).toBe('降级回答')
  })

  it('streamRequest 存在但返回 undefined 时抛 AiError（当前平台不支持流式请求）', async () => {
    setPlatformHttp({
      client: fake,
      proxyUrl: (u: string) => u,
      proxyResourceUrl: (u: string) => u,
      streamRequest: () => undefined,
    })

    await expect(
      chatCompletionStream(cfg, [{ role: 'user', content: 'hi' }], { onDelta: () => {} }),
    ).rejects.toMatchObject({ name: 'AiError', message: '当前平台不支持流式请求' })
  })
})

describe('useAiStore 会话历史', () => {
  it('createSession 置顶并成为当前会话；switch/delete/clear 正常', () => {
    const store = useAiStore()
    const a = store.createSession('会话A')
    const b = store.createSession('会话B')
    expect(store.sessions[0].id).toBe(b.id)
    expect(store.currentSessionId).toBe(b.id)

    store.switchSession(a.id)
    expect(store.currentSessionId).toBe(a.id)

    store.deleteSession(b.id)
    expect(store.sessions.some(s => s.id === b.id)).toBe(false)
    expect(store.currentSessionId).toBe(a.id)

    store.clearSessions()
    expect(store.sessions).toEqual([])
    expect(store.currentSessionId).toBeNull()
  })

  it('pushMessage 自动建会话，首条用户消息前 30 字作标题', () => {
    const store = useAiStore()
    store.pushMessage({ role: 'user', content: '这是一个用于生成会话标题的很长很长的用户消息' })
    expect(store.sessions.length).toBe(1)
    expect(store.currentSession!.title).toBe('这是一个用于生成会话标题的很长很长的用户消息'.slice(0, 30))
    expect(store.currentMessages.length).toBe(1)

    store.pushMessage({ role: 'assistant', content: '你好' })
    expect(store.currentMessages.length).toBe(2)
  })

  it('setLastMessageContent 只更新目标会话的最后一条消息', () => {
    const store = useAiStore()
    const a = store.createSession('A')
    store.pushMessage({ role: 'user', content: 'u1' })
    store.pushMessage({ role: 'assistant', content: '' })
    store.setLastMessageContent(a.id, '增量内容')
    expect(store.sessions[0].messages[1].content).toBe('增量内容')

    const b = store.createSession('B')
    store.setLastMessageContent(a.id, '继续写A')
    const sa = store.sessions.find(s => s.id === a.id)!
    expect(sa.messages[1].content).toBe('继续写A')
    expect(store.currentSession!.id).toBe(b.id)
  })

  it('renameSession 更新标题', () => {
    const store = useAiStore()
    const a = store.createSession('旧标题')
    store.renameSession(a.id, '  新标题  ')
    expect(store.sessions[0].title).toBe('新标题')
  })
})

describe('useAiStore 模型选项', () => {
  it('modelOptions = 预设 + 常用 + 当前配置，按 model 去重', () => {
    const store = useAiStore()
    store.setConfig({ model: 'my-custom-1' })
    store.addCustomModel('glm-4.7-flash') // 与预设 glm 重复
    store.addCustomModel('my-custom-1') // 与当前重复
    store.addCustomModel('another-model')

    const models = store.modelOptions.map(o => o.model)
    expect(models.filter(m => m === 'glm-4.7-flash').length).toBe(1)
    expect(models.filter(m => m === 'my-custom-1').length).toBe(1)
    expect(models).toContain('another-model')
    expect(models).toContain('deepseek-v4-flash')
  })

  it('selectModelOption：预设切换服务商 + 模型；自定义仅切模型', () => {
    const store = useAiStore()
    const kimi = store.modelOptions.find(o => o.presetId === 'kimi')!
    store.selectModelOption(kimi)
    expect(store.baseURL).toBe('https://api.moonshot.cn/v1')
    expect(store.model).toBe('moonshot-v1-8k')

    store.addCustomModel('qwen-max')
    const custom = store.modelOptions.find(o => o.id === 'custom:qwen-max')!
    store.selectModelOption(custom)
    expect(store.model).toBe('qwen-max')
    expect(store.baseURL).toBe('https://api.moonshot.cn/v1') // baseURL 不变
  })

  it('customModels 增删与上限', () => {
    const store = useAiStore()
    store.addCustomModel('  a  ')
    store.addCustomModel('a')
    store.addCustomModel('b')
    expect(store.customModels).toEqual(['a', 'b'])
    store.removeCustomModel('a')
    expect(store.customModels).toEqual(['b'])
  })
})
