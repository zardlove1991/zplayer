// hls.js 自定义 pLoader（content script 版）：SW 流转发（relay-fetch）+ m3u8-strip 广告剥离。
// P0-1 CORS 修复（spec docs/EXT-CORS-STREAM-RELAY-SPEC.md）：content script 的 fetch/XHR
// 以宿主页 origin 发出（host_permissions 不豁免），无 CORS 头的 CDN / http:// 源直接被拦——
// 每个拉流请求经 chrome.runtime.sendMessage 转发 SW fetch（豁免 CORS + mixed content）。
// playlist（text）转发后先 strip 再喂 hls.js；段/密钥（arraybuffer）透传——
// 不再回退 DefaultLoader（它同样是 content script 的 fetch，照样被拦，spec 硬约定不留双路径）。
// 无 Pinia：开关经 setAdStripEnabled() 在覆盖层初始化时从 chrome.storage 异步读好缓存进
// 模块变量（load() 是同步热路径）；hls.js 1.x 回调签名照搬（onSuccess 第二参必须完整
// LoadStats 结构，传 {} 会抛 "Cannot set properties of undefined (setting 'start')"）。
import type { PlaylistLoaderConstructor } from 'hls.js'
import { base64ToBytes } from '@zplayer/shared/core'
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

interface RelayFetchResponse {
  ok?: boolean
  status?: number
  error?: string
  /** text 形态为响应体字符串；arraybuffer 形态为 base64（MV3 通道 JSON 序列化，ArrayBuffer 会化成 {}） */
  data?: string
}

export function createAdStripLoader(): PlaylistLoaderConstructor | undefined {
  return class RelayLoader {
    /**
     * hls.js 包装层契约（FragmentLoader/PlaylistLoader 的 get stats()/get context()
     * 透传实例属性）：abr 的 abandon 检查在加载进行中读 stats.loading.start、
     * loaded/total、aborted——缺实例属性会 TypeError 炸掉整个管线。与 XhrLoader
     * 行为对齐：load 时重置并记 start，成功时补 end/loaded/total，abort 置 aborted。
     */
    stats: any = makeLoadStats()
    context: any = null

    /** 消息通道无 per-request cancel 面：abort 只置标记，迟到回调落地时丢弃 */
    private _aborted = false

    load(context: any, _config: any, callbacks: any) {
      // hls.js 1.x：段/密钥请求 responseType='arraybuffer'，playlist 是空串——按此分流转发形态
      const wantBytes = context.responseType === 'arraybuffer'
      this.context = context
      this._aborted = false
      this.stats = makeLoadStats()
      this.stats.loading.start = typeof performance !== 'undefined' ? performance.now() : Date.now()

      const settleStats = () => {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        this.stats.loading.end = now
        this.stats.loading.first = this.stats.loading.first || now
        if (!this.stats.total) this.stats.total = this.stats.loaded
      }

      const fail = (code: number, text: string) => {
        if (this._aborted) return
        // onError 签名: (response, context, networkDetails, stats)
        callbacks.onError({ code, text }, context, null, this.stats)
      }

      let relay: Promise<RelayFetchResponse | undefined>
      try {
        relay = chrome.runtime.sendMessage({
          type: 'relay-fetch',
          url: context.url,
          responseType: wantBytes ? 'arraybuffer' : 'text',
        })
      }
      catch (err) {
        fail(0, 'relay send failed: ' + String(err))
        return
      }

      relay.then((resp) => {
        if (this._aborted) return
        if (!resp || resp.ok !== true) {
          const status = resp?.status || 0
          fail(status, `relay: ${resp?.error || 'SW no response'}`)
          return
        }
        // 真实字节量进 stats（abandon 检查用 loaded===total 退出 timer）
        this.stats.loaded = typeof resp.data === 'string' ? resp.data.length : 0
        if (wantBytes) {
          // base64 过通道（MV3 JSON 序列化）→ 字节 → ArrayBuffer 还原透传；
          // 不进 strip（m3u8 之外的二进制无剥离语义）
          const bytes = base64ToBytes(String(resp.data))
          this.stats.loaded = bytes.byteLength
          settleStats()
          callbacks.onSuccess({ url: context.url, data: bytes.buffer }, this.stats, context)
          return
        }
        try {
          const text = String(resp.data)
          const hostname = extractHostname(context.url)
          const stripped = adStripEnabled
            ? stripM3u8Ads(text, {
                baseUrl: context.url,
                hostname,
                rewriteUri: (l: string) => defaultRewriteUri(l, context.url, (u: string) => u),
                logTag: 'zp-ext relay ad-strip',
              })
            : text.split('\n').map((l: string) => defaultRewriteUri(l, context.url, (u: string) => u)).join('\n')
          this.stats.loaded = stripped.length
          settleStats()
          // onSuccess 签名: (response, stats, context, networkDetails) —— stats 必须完整
          callbacks.onSuccess({ url: context.url, data: stripped }, this.stats, context)
        }
        catch (err) {
          fail(0, 'relay parse err: ' + String(err))
        }
      }).catch((err: any) => {
        fail(0, 'relay failed: ' + String(err?.message || err))
      })
    }

    abort() {
      this._aborted = true
      this.stats.aborted = true
    }

    destroy() {
      this.abort()
    }
  } as any
}
