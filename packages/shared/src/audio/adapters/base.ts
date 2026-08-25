/**
 * Audio adapter 基类，复用 @zplayer/shared/core 的 HttpClient。
 *
 * 设计原则与 music/adapters/base.ts 一致：
 * - HTTP 走注入的 HttpClient（mobile UniHttpClient / desktop FetchHttpClient），
 *   adapter 不直接 import @/api/http。
 * - 子类负责源特定字段解析（RSS 命名空间、itunes JSON 字段）。
 * - fetchText 返回字符串，调用方负责 XML/JSON 解析。
 */

import type { HttpClient } from '@zplayer/shared/core'
import { useHttpClient } from '@zplayer/shared/core'

export abstract class AudioAdapterBase {
  protected http: HttpClient

  constructor(http?: HttpClient) {
    this.http = http ?? useHttpClient()
  }

  /** 默认 20s 超时：RSS feed 一般 100KB 内，2s 就够；网络差放宽到 20s。 */
  protected async fetchText(url: string, headers?: Record<string, string>): Promise<string> {
    // RSS 站点偶尔需要桌面 UA（Cloudflare/某些 CDN），adapter 内统一补上
    const merged: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
      ...(headers || {}),
    }
    const res = await this.http.request<unknown>({
      url,
      method: 'GET',
      headers: merged,
      timeout: 20000,
    })
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`HTTP ${res.statusCode}`)
    }
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
  }
}
