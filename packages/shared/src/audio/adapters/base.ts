/**
 * Audio adapter 基类，复用 @zplayer/shared/core 的 HttpClient。
 *
 * 设计原则与 music/adapters/base.ts 一致：
 * - HTTP 走注入的 HttpClient（mobile UniHttpClient / desktop FetchHttpClient），
 *   adapter 不直接 import @/api/http。
 * - 子类负责源特定字段解析（RSS 命名空间、itunes JSON 字段）。
 * - fetchText 返回字符串，调用方负责 XML/JSON 解析。
 */

import type { HttpClient, HttpRequestOptions } from '@zplayer/shared/core'
import { useHttpClient } from '@zplayer/shared/core'

/**
 * 手写 query 拼接。APP 逻辑层（V8/JSCore 纯 JS 环境）没有 URLSearchParams / URL
 * 这些 Web API（H5 浏览器才有，APP 端直接 ReferenceError：URLSearchParams is not
 * defined），shared adapter 内一律用本函数。encodeURIComponent 是 ECMAScript 内置，
 * 跨端可用；与 URLSearchParams 的空格编码差异（%20 vs +）对上游接口等价。
 */
export function toQueryString(params: Record<string, string | number | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&')
}

export abstract class AudioAdapterBase {
  protected http: HttpClient

  constructor(http?: HttpClient) {
    this.http = http ?? useHttpClient()
  }

  /** 默认 20s 超时：RSS feed 一般 100KB 内，2s 就够；网络差放宽到 20s。 */
  protected async fetchText(
    url: string,
    headers?: Record<string, string>,
    opts?: { browserUa?: boolean },
  ): Promise<string> {
    // RSS 站点偶尔需要桌面 UA（Cloudflare/某些 CDN），adapter 内统一补上
    const merged: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
      ...(headers || {}),
    }
    const requestOptions: HttpRequestOptions = {
      url,
      method: 'GET',
      headers: merged,
      timeout: 20000,
    }
    // browserUa：上游强校验浏览器 UA（如 LRTS 全站，非浏览器 UA 时 AJAX 483 / SSR 404）。
    // UA 走 options.userAgent 通道——APP 端 UniHttpClient 会改走 plus.net.XMLHttpRequest
    // 显式 setRequestHeader（uni.request 安卓端自定义 UA header 有不生效的已知限制，
    // DCloud 问答 #68308）；H5 浏览器自带 UA、desktop session 本就是 Chromium，均忽略该字段。
    if (opts?.browserUa) {
      const { 'User-Agent': ua, ...rest } = merged
      requestOptions.headers = rest
      requestOptions.userAgent = ua
    }
    const res = await this.http.request<unknown>(requestOptions)
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`HTTP ${res.statusCode}`)
    }
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
  }
}
