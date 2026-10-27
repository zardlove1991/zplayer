// packages/shared/src/tvbox/client.ts
// TVBox 配置拉取客户端（照 pan/client.ts 惯例：useHttpClient 注入点 + proxyUrl，
// desktop 直连；mobile H5 经 /__proxy/）。解析在 parse.ts（纯函数），本文件只管传输。
import { proxyUrl, useHttpClient } from '../core/http'
import { TvboxParseError } from './parse'

export type TvboxFetchErrorKind = 'network' | 'http' | 'parse'

export class TvboxFetchError extends Error {
  kind: TvboxFetchErrorKind
  statusCode?: number

  constructor(message: string, kind: TvboxFetchErrorKind, opts?: { statusCode?: number }) {
    super(message)
    this.name = 'TvboxFetchError'
    this.kind = kind
    this.statusCode = opts?.statusCode
  }
}

/** 配置仓库多托管在 GitHub raw / 静态站，15s 覆盖慢镜像 */
export const TVBOX_FETCH_TIMEOUT = 15_000

/**
 * 拉取配置原文（不做 JSON 解析——解析在 parse.ts，单测/复用各自独立）。
 * 非 2xx 或空响应直接报错，不把错误页文本漏给解析层。
 *
 * 注意：desktop FetchHttpClient（apps/desktop/src/api/http.ts）对 JSON 响应会**预 parse 成对象**
 * （content-type 含 application/json、或 body 以 {/[ 开头都走 JSON.parse），所以这里必须把
 * 对象回转成文本——String(obj) 会得到 "[object Object]"。真实桌面链路上 data 几乎总是对象。
 */
export async function fetchTvboxConfig(url: string, timeout = TVBOX_FETCH_TIMEOUT): Promise<string> {
  let res: { data: unknown; statusCode: number }
  try {
    res = await useHttpClient().request<string>({ url: proxyUrl(url), method: 'GET', timeout })
  } catch (err) {
    throw new TvboxFetchError(
      `配置拉取失败：${err instanceof Error ? err.message : '网络错误'}`,
      'network',
    )
  }
  if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
    throw new TvboxFetchError(`配置拉取失败：HTTP ${res.statusCode}`, 'http', { statusCode: res.statusCode })
  }
  const raw = res.data
  const text = typeof raw === 'string'
    ? raw
    : raw == null
      ? ''
      : typeof raw === 'object' ? JSON.stringify(raw) : String(raw)
  if (!text.trim() || text.trim() === '[object Object]') {
    throw new TvboxFetchError('配置内容为空或不可读', 'parse')
  }
  return text
}

export { TvboxParseError }
