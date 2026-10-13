// hls.js 自定义 pLoader（content script 版）：m3u8-strip 广告过滤 + URI 重写。
// 移植自 packages/app-core/src/utils/ad-strip-loader.ts（desktop/tv 共用样板）——
// 差异：① 无 Pinia，开关经 setAdStripEnabled() 在覆盖层初始化时从 chrome.storage
// 异步读好缓存进模块变量（loader 的 load() 是同步热路径，不能现场读异步 storage）；
// ② hls.js 1.x 回调签名/完整 LoadStats 结构照搬（onSuccess 第二参必须完整，传 {} 会抛
// "Cannot set properties of undefined (setting 'start')"）。
import Hls, { type PlaylistLoaderConstructor } from 'hls.js'
import { stripM3u8Ads, defaultRewriteUri, extractHostname } from '@zplayer/m3u8-strip'

// 扩展侧默认开（产品叙事：接管即广告过滤）；desktop 默认关是因 ffzy 跨边界冻结个案，
// 插件实测若复现可经 chrome.storage zplayer:ad-strip 关闭。
let adStripEnabled = true

export function setAdStripEnabled(enabled: boolean): void {
  adStripEnabled = enabled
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
  // 段请求（responseType=arraybuffer）回退默认 XhrLoader；seek/换集时 abort 必须能终止 in-flight 段
  const DefaultLoader = (Hls.DefaultConfig && Hls.DefaultConfig.loader) as any
  return class AdStripLoader {
    private _xhr: XMLHttpRequest | null = null
    private _cfg: any
    private _fb: any = null

    constructor(config: any) {
      this._cfg = config
    }

    load(context: any, config: any, callbacks: any) {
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

      const xhr = new XMLHttpRequest()
      this._xhr = xhr
      try {
        xhr.open('GET', context.url, true)
        xhr.responseType = '' // playlist 拿 string（hls.js 1.x 要 string/arraybuffer）
        const xhrSetup = (this._cfg as any)?.xhrSetup
        if (typeof xhrSetup === 'function') {
          try { xhrSetup(xhr, context.url) }
          catch { /* 按默认头继续 */ }
        }
      }
      catch (err) {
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
            const stripped = adStripEnabled
              ? stripM3u8Ads(text, {
                  baseUrl: realUrl,
                  hostname,
                  rewriteUri: (l: string) => defaultRewriteUri(l, realUrl, (u: string) => u),
                  logTag: 'zp-ext ad-strip',
                })
              : text.split('\n').map((l: string) => defaultRewriteUri(l, realUrl, (u: string) => u)).join('\n')
            // onSuccess 签名: (response, stats, context, networkDetails) —— stats 必须完整
            callbacks.onSuccess({ url: context.url, data: stripped }, makeLoadStats(), context)
          }
          catch (err) {
            callbacks.onError({ code: 0, text: 'parse err: ' + String(err) }, context, null, makeLoadStats())
          }
        }
        else {
          callbacks.onError({ code: xhr.status || 0, text: `HTTP ${xhr.status}` }, context, null, makeLoadStats())
        }
      }
      xhr.onerror = () => {
        callbacks.onError({ code: 0, text: 'xhr network error' }, context, null, makeLoadStats())
      }
      xhr.ontimeout = () => {
        // onTimeout 签名: (stats, context, networkDetails)
        if (typeof callbacks.onTimeout === 'function') {
          callbacks.onTimeout(makeLoadStats(), context, null)
        }
        else {
          callbacks.onError({ code: 0, text: 'xhr timeout' }, context, null, makeLoadStats())
        }
      }
      try {
        xhr.send()
      }
      catch (err) {
        callbacks.onError({ code: 0, text: 'xhr.send failed: ' + String(err) }, context, null, makeLoadStats())
      }
    }

    abort() {
      if (this._xhr) {
        try { this._xhr.abort() }
        catch { /* 已结束 */ }
        this._xhr = null
      }
      if (this._fb) {
        try { this._fb.abort?.() }
        catch { /* 已结束 */ }
        this._fb = null
      }
    }

    destroy() {
      this.abort()
    }
  } as any
}
