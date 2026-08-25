/**
 * Audio adapter factory —— lazy 注册 RSS / iTunes 两路发现。
 *
 * 与 music factory 同款：模块顶层避免 top-level new，避免 main.ts 注入 PlatformHttp 之前
 * 触发 useHttpClient 抛错。首次 getAdapter 调用时再实例化。
 */

import type { AudioSourceKind, IAudioAdapter, ITunesDiscovery } from '../types'
import { ITunesDiscoveryAdapter } from './itunes'
import { RssAdapter } from './rss'

let rss: RssAdapter | null = null
let itunes: ITunesDiscoveryAdapter | null = null

export function getAudioAdapter(kind: AudioSourceKind): IAudioAdapter | undefined {
  if (kind === 'rss') {
    if (!rss) rss = new RssAdapter()
    return rss
  }
  if (kind === 'itunes') {
    if (!itunes) itunes = new ITunesDiscoveryAdapter()
    // itunes adapter 同时实现了 ITunesDiscovery，这里通过 duck-type 暴露
    return itunes as unknown as IAudioAdapter
  }
  return undefined
}

export function getItunesDiscovery(): ITunesDiscovery | undefined {
  if (!itunes) itunes = new ITunesDiscoveryAdapter()
  return itunes
}

/** 测试 / hot-reload 时重置缓存（重新实例化）。 */
export function resetAudioFactory(): void {
  rss = null
  itunes = null
}
