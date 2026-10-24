// packages/shared/src/ai/client.ts
// OpenAI 兼容 Chat Completions 客户端（非流式 + 流式 SSE）。
// 走 @zplayer/shared/core 的 HttpClient 注入点：mobile H5 自动经 /__proxy/ 绕 CORS、APP 直连，desktop 直连。
// 流式优先走 PlatformHttp.streamRequest（各端增量传输层），未注入时自动降级为非流式一次性返回。

import { getPlatformHttp, proxyUrl, useHttpClient } from '../core'
import type { HttpStreamHandlers, HttpStreamRequestOptions } from '../core'
import type { AiChatMessage, AiChatOptions, AiChatResult, AiConfig, AiStreamOptions, AiVisionMessage } from './types'

/** 请求体消息：纯文本（聊天/会话）或多模态分段（视觉模型识图） */
export type AiRequestMessage = AiChatMessage | AiVisionMessage

export class AiError extends Error {
  statusCode?: number
  body?: unknown

  constructor(message: string, opts?: { statusCode?: number; body?: unknown }) {
    super(message)
    this.name = 'AiError'
    this.statusCode = opts?.statusCode
    this.body = opts?.body
  }
}

/** 本地服务（Ollama 等）可省略 API Key */
function isLocalBaseURL(baseURL: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(baseURL)
}

function extractErrorMessage(body: any): { message: string, code?: unknown } {
  if (body && typeof body === 'object') {
    if (typeof body.error === 'string') return { message: body.error }
    if (body.error && typeof body.error.message === 'string') {
      return { message: body.error.message, code: (body.error as any).code }
    }
    if (typeof body.message === 'string') return { message: body.message }
  }
  return { message: '' }
}

function normalizeUsage(usage: any) {
  if (!usage || typeof usage !== 'object') return undefined
  return {
    promptTokens: typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : undefined,
    completionTokens: typeof usage.completion_tokens === 'number' ? usage.completion_tokens : undefined,
    totalTokens: typeof usage.total_tokens === 'number' ? usage.total_tokens : undefined,
  }
}

/** 校验配置并构造请求（非流式 / 流式共用）。 */
function validateAndBuildRequest(
  config: AiConfig,
  messages: readonly AiRequestMessage[],
  options: AiChatOptions,
  stream: boolean,
): { url: string; headers: Record<string, string>; body: Record<string, any> } {
  const baseURL = config.baseURL.trim().replace(/\/+$/, '')
  if (!baseURL) throw new AiError('未配置 AI 服务地址（baseURL）')
  // 兼容误粘贴：用户把响应示例里的「Bearer xxx」整段当 key 存进来时剥掉前缀
  const apiKey = config.apiKey.trim().replace(/^bearer\s+/i, '')
  if (!apiKey && !isLocalBaseURL(baseURL)) throw new AiError('未配置 API Key，请先在设置中填写')
  const model = config.model.trim()
  if (!model) throw new AiError('未配置模型 ID（model）')

  const url = `${baseURL}/chat/completions`
  const body: Record<string, any> = {
    model,
    messages,
    stream,
  }
  if (options.temperature !== undefined) body.temperature = options.temperature
  if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens
  if (options.extraBody) Object.assign(body, options.extraBody)

  return {
    url,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body,
  }
}

/**
 * 发起一次非流式对话补全。
 * @throws AiError 网络错误 / 非 2xx / 返回格式异常时
 */
export async function chatCompletion(
  config: AiConfig,
  messages: readonly AiRequestMessage[],
  options: AiChatOptions = {},
): Promise<AiChatResult> {
  const { url, headers, body } = validateAndBuildRequest(config, messages, options, false)

  let res
  try {
    res = await useHttpClient().request<any>({
      url: proxyUrl(url),
      method: 'POST',
      headers,
      data: body,
      timeout: options.timeout ?? 120000,
    })
  }
  catch (err) {
    throw new AiError(err instanceof Error ? err.message : 'AI 请求失败', { body: err })
  }

  const status = res.statusCode
  if (status < 200 || status >= 300) {
    const { message: apiMsg, code } = extractErrorMessage(res.data)
    throw new AiError(
      apiMsg
        ? `${apiMsg}${code != null ? `（错误码 ${code}）` : ''}`
        : `AI 请求失败（HTTP ${status}）`,
      { statusCode: status, body: res.data },
    )
  }

  const content = res.data?.choices?.[0]?.message?.content
  if (typeof content !== 'string') {
    throw new AiError('AI 返回内容格式异常', { statusCode: status, body: res.data })
  }

  return {
    content,
    model: typeof res.data?.model === 'string' ? res.data.model : undefined,
    usage: normalizeUsage(res.data?.usage),
  }
}

/**
 * 发起流式对话补全（SSE，OpenAI 兼容）。
 * 每个内容增量通过 options.onDelta 回调；Promise resolve 时返回完整结果。
 * 平台未注入 streamRequest 时自动降级：先完整拿到结果，再把全文作为单次 onDelta 回调。
 * @throws AiError 网络错误 / 非 2xx / 解析失败 / 被 signal 中断时
 */
export function chatCompletionStream(
  config: AiConfig,
  messages: AiChatMessage[],
  options: AiStreamOptions,
): Promise<AiChatResult> {
  const platform = getPlatformHttp()
  const streamRequest = platform?.streamRequest

  // 平台不支持流式 → 降级为非流式一次性返回
  if (!streamRequest) {
    return chatCompletion(config, messages, options).then((result) => {
      if (result.content) options.onDelta(result.content)
      return result
    })
  }

  const { url, headers, body } = validateAndBuildRequest(config, messages, options, true)
  const requestOptions: HttpStreamRequestOptions = {
    url: proxyUrl(url),
    method: 'POST',
    headers,
    data: body,
    timeout: options.timeout ?? 120000,
    signal: options.signal,
  }

  return new Promise<AiChatResult>((resolve, reject) => {
    let settled = false
    let content = ''
    let model: string | undefined
    let buffer = ''
    let done = false
    // 主动中断监听器（settle 后移除，避免请求已结束后 listener 泄漏）
    let removeAbortListener: (() => void) | undefined

    const finish = (result: AiChatResult) => {
      if (settled) return
      settled = true
      removeAbortListener?.()
      resolve(result)
    }
    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      removeAbortListener?.()
      if (err instanceof AiError) reject(err)
      else reject(new AiError(err instanceof Error ? err.message : 'AI 流式请求失败', { body: err }))
    }

    const handleSseLine = (line: string) => {
      if (done || settled) return
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith(':')) return // 空行 / 注释（keep-alive）
      if (trimmed.startsWith('data:')) {
        const data = trimmed.slice(5).trim()
        if (data === '[DONE]') {
          done = true
          finish({ content, model })
          return
        }
        if (!data) return
        try {
          const parsed = JSON.parse(data)
          const delta = parsed?.choices?.[0]?.delta?.content
          if (typeof delta === 'string' && delta) {
            content += delta
            try {
              options.onDelta(delta)
            }
            catch (err) {
              fail(err)
              return
            }
          }
          if (typeof parsed?.model === 'string' && !model) model = parsed.model
        }
        catch {
          // 个别网关会发非 JSON 的 data 行，忽略即可
        }
      }
      else if (trimmed.startsWith('error:')) {
        const message = trimmed.slice(6).trim()
        if (message) fail(new AiError(message))
      }
    }

    const processBuffer = () => {
      let newlineIndex: number
      while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newlineIndex)
        buffer = buffer.slice(newlineIndex + 1)
        handleSseLine(line)
        if (settled) return
      }
    }

    let req: { abort(): void } | undefined
    try {
      req = streamRequest(requestOptions, {
        onChunk: (chunk) => {
          if (settled) return
          buffer += chunk
          processBuffer()
        },
        onDone: () => {
          if (settled) return
          // 处理未换行结尾的残留数据
          if (buffer.trim()) {
            const rest = buffer
            buffer = ''
            handleSseLine(rest)
          }
          if (!settled) finish({ content, model })
        },
        onError: (err) => {
          fail(new AiError(err instanceof Error ? err.message : 'AI 流式请求失败', { body: err }))
        },
      })
    }
    catch (err) {
      fail(err)
      return
    }

    // 平台 transport 存在但返回 undefined（如小程序端未实现）-> 主动失败，避免 Promise 永不 settle
    if (!req) {
      fail(new AiError('当前平台不支持流式请求'))
      return
    }

    // 主动中断：transport 不保证 abort 后还会回调，这里兜底 settle
    if (options.signal) {
      const onAbort = () => {
        req?.abort()
        fail(new AiError('已取消'))
      }
      if (options.signal.aborted) {
        onAbort()
      }
      else {
        options.signal.addEventListener('abort', onAbort, { once: true })
        removeAbortListener = () => options.signal!.removeEventListener('abort', onAbort)
      }
    }
  })
}
