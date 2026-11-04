// apps/desktop/src/subtitle/providers/index.ts
// provider 注册表：key 配了才出现（searchableProviders），绝不 mock 空数据。
// 生产 transport：Electron 渲染层原生 fetch 直连（字幕 API 均非受限域，无需 IPC；
// 真 Chromium TLS 对 CF 站点友好）。测试可经 createXxxProvider(opts) 注入假 transport。

import { usePlayerStore } from '@zplayer/shared/video'
import type { SubtitleProvider } from './types'
import { createAssrtProvider } from './assrt'
import { createOpensubtitlesProvider, type Transport } from './opensubtitles'

/** 渲染层生产 transport：fetch + 文本响应（JSON 解析失败保持文本，供错误信息展示）。
 * 日志对 token 做脱敏（ASSRT 的 token 走 query），不打印完整凭据。 */
const defaultTransport: Transport = async (options) => {
  const logUrl = options.url.replace(/([?&])(token=)[^&]+/gi, '$1$2***')
  const resp = await fetch(options.url, {
    method: options.method || 'GET',
    headers: options.headers,
    body: options.data !== undefined ? JSON.stringify(options.data) : undefined,
  })
  const text = await resp.text()
  let data: any = text
  try {
    data = JSON.parse(text)
  } catch {
    // 非 JSON（错误页等）保持文本
  }
  console.debug(`[subtitle] ${options.method || 'GET'} ${logUrl} → ${resp.status}`, data)
  return { data, statusCode: resp.status }
}

/** playerStore 惰性取用（provider 模块加载时 pinia 可能尚未激活） */
const player = () => usePlayerStore()

const providers: SubtitleProvider[] = [
  createOpensubtitlesProvider({
    getApiKey: () => player().opensubtitlesApiKey,
    transport: defaultTransport,
  }),
  createAssrtProvider({
    getToken: () => player().assrtToken,
    transport: defaultTransport,
  }),
]

/** 只返回已配置 key 的源（未配置 = 该源对用户不存在） */
export function searchableProviders(): SubtitleProvider[] {
  return providers.filter(p => p.isConfigured())
}

export function allProviders(): SubtitleProvider[] {
  return providers
}

export type { SubtitleProvider, SubtitleQuery, SubtitleItem, SubtitleFile } from './types'
