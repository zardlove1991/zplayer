/**
 * hls.js 自定义 loader（ad-strip + URI rewrite），desktop / tv 共用（期 1 下沉）。
 *
 * 广告过滤开关 (2026-08-24): playerStore.adStripEnabled, 默认 false。
 *   - false → 只走 URI 重写, 不 strip (避免 ffzy 资源 strip 后 hls.js 跨边界偶发画面冻结)。
 *   - true  → 跑完整 stripM3u8Ads + URI 重写 (白名单域 ffzy/feifei/量子资源 命中时长模式签名)。
 * 开关读取走 Pinia store (reactive), 兜底走 localStorage (persisted state 镜像)。
 * 见底部 readAdStripEnabled() 注释。
 *
 * hls.js 请求 playlist (master/variant) 时走本 loader, 即时处理。
 * 段请求 (.ts / .aac, responseType=arraybuffer) 走默认 loader 兜底。
 *
 * 两端传输差异（loader 内部无感知，URI 重写均只做相对→绝对）:
 *   - desktop: Electron 完整 Chromium, 无 /__proxy/, 直连。
 *   - tv: Capacitor WebView, 原生态走 CapacitorHttp (见 apps/tv/src/api/http.ts);
 *     浏览器 dev 态 playlist 由 vite /__proxy/ 中间件先行处理, 不经过本 loader。
 *
 * hls.js 1.x loader 接口: load(context, config, callbacks) / abort() / destroy()。
 * 回调签名与 0.7.6 不同 (见 makeLoadStats / 各回调调用处的注释):
 *   onSuccess(response, stats, context, networkDetails) —— 会写 stats.parsing.start,
 *      stats 必须是完整 LoadStats 结构, 传 {} 会抛 "Cannot set properties of undefined (setting 'start')"
 *   onError(response, context, networkDetails, stats)  —— 第二参是 context
 *   onTimeout(stats, context, networkDetails)         —— 第一参是 stats
 * playlist 的 responseType 是 '' (空串), 段请求是 'arraybuffer'。
 */

import Hls, { type PlaylistLoaderConstructor } from 'hls.js'
import { stripM3u8Ads, defaultRewriteUri, extractHostname } from '@zplayer/m3u8-strip'
import { usePlayerStore } from '@zplayer/shared/video'

/**
 * 构造完整 LoadStats 结构 (与 hls.js 1.x 内部 new LoadStats() 一致)。
 * PlaylistLoader 的 onSuccess 回调会写 stats.parsing.start,
 * 事件下游 (AbrController 等) 会读 stats.loading / stats.parsing / stats.buffering。
 * 0.7.6 传 {} 没事, 1.x 必须传完整结构, 否则 onSuccess 内直接抛 TypeError。
 * loading.start 填当前时间戳, 避免下游带宽计算读到全 0 / 负数。
 */

/**
 * 读广告过滤开关 (playerStore.adStripEnabled)。
 *
 * 优先走 Pinia store (reactive, 用户改了立即生效), 兜底读 localStorage (persisted state
 * 镜像, Pinia 未激活场景用, 如 main 进程 boot 阶段)。返回 boolean, 默认 false。
 *
 * 不抛错: load() 是 hot path, 开关读不到就当关闭, 不影响播放。
 */
function readAdStripEnabled(): boolean {
  try {
    return !!(usePlayerStore() as any)?.adStripEnabled
  } catch {
    try {
      const raw = localStorage.getItem('player')
      if (!raw) return false
      const parsed = JSON.parse(raw)
      return !!parsed?.adStripEnabled
    } catch {
      return false
    }
  }
}

/**
 * 实验性:通用广告过滤 (批次 C, playerStore.adStripGenericEnabled, 默认 false)。
 * 读法与 readAdStripEnabled 同款 (store → localStorage 兜底)。仅对非白名单域生效
 * (新广告域自动覆盖);白名单域仍走精确签名链。依赖 adStripEnabled 总开关 (loader
 * 层总开关关闭时根本不会调 stripM3u8Ads)。
 */
function readAdStripGenericEnabled(): boolean {
  try {
    return !!(usePlayerStore() as any)?.adStripGenericEnabled
  } catch {
    try {
      const raw = localStorage.getItem('player')
      if (!raw) return false
      const parsed = JSON.parse(raw)
      return !!parsed?.adStripGenericEnabled
    } catch {
      return false
    }
  }
}

function makeLoadStats(): any {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: now, first: now, end: now },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  }
}

export function createAdStripLoader(): PlaylistLoaderConstructor | undefined {
  // 用默认 XHR loader 做段请求兜底 (hls.js 自带的 XhrLoader)
  const DefaultLoader = (Hls.DefaultConfig && Hls.DefaultConfig.loader) as any
  return class AdStripLoader {
    private _xhr: XMLHttpRequest | null = null
    private _cfg: any
    /** 段请求回退 loader 实例;seek/换台时 hls.js 会调 abort(),必须能终止 in-flight 段请求 */
    private _fb: any = null

    constructor(config: any) {
      this._cfg = config
    }

    load(context: any, config: any, callbacks: any) {
      // 段请求 (.ts / .aac / .mp4): responseType=arraybuffer, 走默认 loader 兜底
      if (context.responseType === 'arraybuffer') {
        if (DefaultLoader) {
          const fb = new DefaultLoader(this._cfg || config)
          this._fb = fb
          fb.load(context, config, callbacks)
          return
        }
        // onError 签名: (response, context, networkDetails, stats)
        callbacks.onError({ code: 0, text: 'ad-strip: no default loader for segments' }, context, null, makeLoadStats())
        return
      }

      console.debug('[ad-strip loader] load playlist:', context.url.slice(0, 160))
      const xhr = new XMLHttpRequest()
      this._xhr = xhr
      try {
        xhr.open('GET', context.url, true)
        xhr.responseType = ''  // 拿 string responseText (hls.js 1.x playlist 要 string/arraybuffer)
        // 透传 hls.js 的 xhrSetup（bilibili 等需注入 Referer 的源）。失败按默认头继续。
        const xhrSetup = (this._cfg as any)?.xhrSetup
        if (typeof xhrSetup === 'function') {
          try { xhrSetup(xhr, context.url) } catch (e) { console.log('[ad-strip loader] xhrSetup err:', String(e)) }
        }
      } catch (err) {
        // onError 签名: (response, context, networkDetails, stats)
        callbacks.onError({ code: 0, text: 'xhr.open failed: ' + String(err) }, context, null, makeLoadStats())
        return
      }

      xhr.onload = () => {
        if (xhr.readyState !== 4) return
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const text = xhr.responseText
            const realUrl = context.url
            const hostname = extractHostname(realUrl)
            const adStripEnabled = readAdStripEnabled()
            const stripped = adStripEnabled
              ? stripM3u8Ads(text, {
                  baseUrl: realUrl,
                  hostname,
                  rewriteUri: (l: string) => defaultRewriteUri(l, realUrl, (u: string) => u),
                  logTag: 'ad-strip',
                  // 批次 C 实验开关:非白名单域的通用 DISC 分组层 (主导性守卫, 默认关)
                  genericGroups: readAdStripGenericEnabled(),
                })
              : // 关闭: 只做 URI 重写 (等价 stripM3u8Ads 非 ad-CDN fallback)
                text.split('\n').map((l: string) => defaultRewriteUri(l, realUrl, (u: string) => u)).join('\n')
            // onSuccess 签名: (response, stats, context, networkDetails) —— stats 必须完整
            callbacks.onSuccess({ url: context.url, data: stripped }, makeLoadStats(), context)
          } catch (err) {
            console.log('[ad-strip loader] parse err:', String(err))
            // onError 签名: (response, context, networkDetails, stats)
            callbacks.onError({ code: 0, text: 'parse err: ' + String(err) }, context, null, makeLoadStats())
          }
        } else {
          callbacks.onError({ code: xhr.status || 0, text: 'HTTP ' + xhr.status }, context, null, makeLoadStats())
        }
      }
      xhr.onerror = () => {
        // onError 签名: (response, context, networkDetails, stats)
        callbacks.onError({ code: 0, text: 'xhr network error' }, context, null, makeLoadStats())
      }
      xhr.ontimeout = () => {
        // onTimeout 签名: (stats, context, networkDetails)
        if (typeof callbacks.onTimeout === 'function') {
          callbacks.onTimeout(makeLoadStats(), context, null)
        } else {
          callbacks.onError({ code: 0, text: 'xhr timeout' }, context, null, makeLoadStats())
        }
      }
      try {
        xhr.send()
      } catch (err) {
        // onError 签名: (response, context, networkDetails, stats)
        callbacks.onError({ code: 0, text: 'xhr.send failed: ' + String(err) }, context, null, makeLoadStats())
      }
    }

    abort() {
      if (this._xhr) {
        try { this._xhr.abort() } catch {}
        this._xhr = null
      }
      if (this._fb) {
        try { this._fb.abort?.() } catch {}
        this._fb = null
      }
    }

    destroy() {
      this.abort()
    }
  } as any
}
