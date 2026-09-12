/**
 * Audio adapter factory —— lazy 注册 RSS / iTunes / LRTS / 网易云电台 / 喜马拉雅五路发现。
 *
 * 与 music factory 同款：模块顶层避免 top-level new，避免 main.ts 注入 PlatformHttp 之前
 * 触发 useHttpClient 抛错。首次 getAdapter 调用时再实例化。
 *
 * 内置 adapter（LRTS / 网易云电台 / 喜马拉雅等）的启用受 aggregate-plugin 的 audioBuiltins 控制：
 * - 默认启用（DEFAULT_ENABLED_KEYS）：lrts、netease、ximalaya —— 公开 API 型源不依赖 plugin 推 key
 * - enableBuiltinKeys(['key']) / pruneBuiltinKeys(manifestKeys) 由 aggregate-plugin 调用
 */

import type { AudioSourceKind, IAudioAdapter, ITunesDiscovery, ILrtsAdapter, INeteaseRadioAdapter, IXimalayaAdapter } from '../types'
import { ITunesDiscoveryAdapter } from './itunes'
import { RssAdapter } from './rss'
import { LrtsAdapter } from './lrts'
import { NeteaseRadioAdapter } from './netease-radio'
import { XimalayaAdapter } from './ximalaya'

let rss: RssAdapter | null = null
let itunes: ITunesDiscoveryAdapter | null = null
let lrts: LrtsAdapter | null = null
let neteaseRadio: NeteaseRadioAdapter | null = null
let ximalaya: XimalayaAdapter | null = null

/** 内置 adapter 启用状态（按 key）。aggregate-plugin 的 audioBuiltins 数组控制。
 *
 * 设计取舍（与 musicBuiltins 的差异）：
 * - music 内置源（netease / kuwo / bilibili 等）涉及版权/资源方约束，plugin 必须显式推 key 才启用。
 * - LRTS 是公开有声书资源，无版权约束，且是 audio 模块 P1 主入口（AudioHome 顶部推荐区），
 *   应该**默认启用**避免依赖聚合插件加载；plugin audioBuiltins 数组仅作"声明性记录"
 *   （用于 UI 显示"懒人听书已启用"标签），不推 key 也不会禁用。
 *
 * 后续接更多公开 API 型听书源（喜马拉雅 / 得到）按相同默认启用模式。
 *
 * netease（网易云电台）同属公开 API 型（weapi 免登录可调，付费节目走 isVip 门禁不做解锁），
 * 默认启用；plugin audioBuiltins 数组仅作声明性记录。
 *
 * ximalaya（喜马拉雅）免费内容全量：曲目列表免签匿名、播放地址走 xm-sign 签名链
 * （ximalaya-sign.ts），付费单集走 isVip 门禁不做解锁，默认启用。
 */
const builtinsEnabled = new Set<string>(['lrts', 'netease', 'ximalaya'])

/** 始终启用的内置 adapter key（plugin 不推 key 也不会禁用） */
const DEFAULT_ENABLED_KEYS = ['lrts', 'netease', 'ximalaya'] as const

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
  if (kind === 'lrts') {
    if (!builtinsEnabled.has('lrts')) return undefined
    if (!lrts) lrts = new LrtsAdapter()
    return lrts
  }
  if (kind === 'netease') {
    if (!builtinsEnabled.has('netease')) return undefined
    if (!neteaseRadio) neteaseRadio = new NeteaseRadioAdapter()
    return neteaseRadio
  }
  if (kind === 'ximalaya') {
    if (!builtinsEnabled.has('ximalaya')) return undefined
    if (!ximalaya) ximalaya = new XimalayaAdapter()
    return ximalaya
  }
  return undefined
}

/** 通过 duck-type 检查 adapter 是否实现了 ILrtsAdapter（LRTS 专用方法）。 */
export function getLrtsAdapter(): ILrtsAdapter | undefined {
  if (!builtinsEnabled.has('lrts')) return undefined
  if (!lrts) lrts = new LrtsAdapter()
  return lrts
}

/** 通过 duck-type 检查 adapter 是否实现了 INeteaseRadioAdapter（网易云电台专用方法）。 */
export function getNeteaseRadioAdapter(): INeteaseRadioAdapter | undefined {
  if (!builtinsEnabled.has('netease')) return undefined
  if (!neteaseRadio) neteaseRadio = new NeteaseRadioAdapter()
  return neteaseRadio
}

/** 通过 duck-type 检查 adapter 是否实现了 IXimalayaAdapter（喜马拉雅专用方法）。 */
export function getXimalayaAdapter(): IXimalayaAdapter | undefined {
  if (!builtinsEnabled.has('ximalaya')) return undefined
  if (!ximalaya) ximalaya = new XimalayaAdapter()
  return ximalaya
}

export function getItunesDiscovery(): ITunesDiscovery | undefined {
  if (!itunes) itunes = new ITunesDiscoveryAdapter()
  return itunes
}

/**
  批量启用内置 adapter key（幂等）。aggregate-plugin audioBuiltins 分发用。
  返回**新增启用**的数量（已启用的不计）。
*/
export function enableBuiltinKeys(keys: string[]): number {
  let added = 0
  for (const key of keys) {
    if (!builtinsEnabled.has(key)) {
      builtinsEnabled.add(key)
      added++
    }
  }
  return added
}

/**
  卸载清单不再下发的内置 adapter key。manifest 是内置源开关的唯一来源。
  **默认启用的 adapter 不被 prune 删掉**（LRTS 等公开资源默认开启，plugin 不推 key 也不会禁用）。
*/
export function pruneBuiltinKeys(manifestKeys: string[]): void {
  const validKeys = new Set(manifestKeys)
  for (const enabledKey of [...builtinsEnabled]) {
    if ((DEFAULT_ENABLED_KEYS as readonly string[]).includes(enabledKey)) continue // 默认启用项永不被 prune
    if (!validKeys.has(enabledKey)) {
      builtinsEnabled.delete(enabledKey)
      // 释放实例（lazy 缓存清空，下次 get 时按 enabled 状态决定要不要 new）
      if (enabledKey === 'lrts') lrts = null
      if (enabledKey === 'netease') neteaseRadio = null
      if (enabledKey === 'ximalaya') ximalaya = null
    }
  }
}

/** 测试用：重置缓存（重新实例化）。built-ins 默认含 lrts / netease / ximalaya；调用方按需 setup。 */
export function resetAudioFactory(): void {
  rss = null
  itunes = null
  lrts = null
  neteaseRadio = null
  ximalaya = null
  builtinsEnabled.clear()
  builtinsEnabled.add('lrts') // 与模块初始化保持一致
  builtinsEnabled.add('netease')
  builtinsEnabled.add('ximalaya')
}

/** 测试 / 状态查看：当前启用的内置 key 列表。 */
export function listEnabledBuiltinKeys(): string[] {
  return [...builtinsEnabled]
}