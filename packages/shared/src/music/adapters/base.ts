import type { HttpClient } from '@zplayer/shared/core'
import { useHttpClient } from '@zplayer/shared/core'

/**
 * MusicAdapterBase：music adapter 的基类，集中 HTTP transport。
 *
 * 提供：
 * - protected http: HttpClient（默认单例，子类可替换以便测试）
 * - protected get<T> / post<T> 便利方法（与 HttpClient 同语义，但子类调用更简洁）
 *
 * 子类职责（保留在 adapter 内）：
 * - 源特定 URL / headers / 签名（QQ 的 sign、网易的加密、酷我的 csrf 等）
 * - 响应解析为 MusicSong / lyric string / stream URL
 *
 * 不在 base 内（避免重新发明接口）：
 * - retry / timeout / metrics — 这些是 cross-cutting 但本仓库无测试基建，先不引入
 *   （YAGNI；加时只改 HttpClient，adapter 不动）
 */
export abstract class MusicAdapterBase {
  protected http: HttpClient

  constructor(http?: HttpClient) {
    this.http = http ?? useHttpClient()
  }

  protected get<T = any>(
    url: string,
    opts?: { params?: Record<string, any>, headers?: Record<string, string> },
  ): Promise<T> {
    return this.http.get<T>(url, opts)
  }

  protected post<T = any>(
    url: string,
    data?: any,
    opts?: { params?: Record<string, any>, headers?: Record<string, string> },
  ): Promise<T> {
    return this.http.post<T>(url, data, opts)
  }
}
