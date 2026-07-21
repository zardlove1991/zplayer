<template>
  <view class="player-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <!-- Video Area：用 padding-top 56.25% 实现 16:9 aspect-ratio，比 aspect-ratio 在 flex 容器上更稳 -->
    <view class="player-area">
      <view class="video-wrap">
        <!-- #ifdef H5 -->
        <yb-video
          v-if="preparedSrc"
          ref="videoRef"
          :src="preparedSrc"
          :title="filmName"
          :type="videoType"
          :initial-time="seekTime"
          height="inherit"
          render-type="web"
          autoplay
          :muted="hlsMuted"
          header
          controls
          :playback-rate="playerStore.defaultPlaybackRate"
          :poster="filmPic"
          :hls-config="hlsConfig"
          @loadedmetadata="handleLoaded"
          @timeupdate="handleTimeUpdate"
          @ended="handleEnded"
        />
        <!-- #endif -->
        <!-- #ifdef APP-VUE -->
        <yb-video
          v-if="preparedSrc"
          ref="videoRef"
          :src="preparedSrc"
          :title="filmName"
          :type="videoType"
          :initial-time="seekTime"
          height="inherit"
          render-type="renderjs"
          autoplay
          :muted="hlsMuted"
          header
          controls
          :playback-rate="playerStore.defaultPlaybackRate"
          :poster="filmPic"
          :hls-config="hlsConfig"
          @loadedmetadata="handleLoaded"
          @timeupdate="handleTimeUpdate"
          @ended="handleEnded"
        />
        <!-- #endif -->

        <view v-if="loading" class="loading-mask">
          <view class="loading-spinner" />
          <text class="loading-text">加载中...</text>
        </view>

        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <!-- Info Panel -->
    <view class="info-panel">
      <view class="info-card">
        <image v-if="filmPic" class="info-poster" :src="proxyResourceUrl(filmPic)" mode="aspectFill" />
        <view class="info-body">
          <text class="info-title">{{ filmName }}</text>
          <text class="info-ep">{{ getEpisodeName(currentIndex) }}</text>
          <text v-if="currentSource === 'cache'" class="info-source">本地缓存</text>
        </view>
        <!-- #ifdef APP-PLUS -->
        <view class="cache-btn" @tap="onCacheCurrent">
          <wd-icon :name="cacheCurrentIcon" size="20px" :color="cacheCurrentColor" />
          <text class="cache-btn-label">{{ cacheCurrentLabel }}</text>
        </view>
        <!-- #endif -->
      </view>

      <!-- 缓存进度条：仅当前剧集在 downloading 时显示 -->
      <view v-if="cacheProgress" class="cache-progress">
        <view class="cache-progress-header">
          <text class="cache-progress-label">下载中</text>
          <text class="cache-progress-stats">
            {{ cacheProgress.done }}/{{ cacheProgress.total }} · {{ cacheProgress.percent }}% · {{ formatBytes(cacheProgress.bytes) }}
          </text>
          <view class="cache-progress-cancel" @tap="onCacheCancel">
            <wd-icon name="close" size="14px" color="var(--zy-text-dim)" />
          </view>
        </view>
        <view class="cache-progress-bar">
          <view class="cache-progress-fill" :style="{ width: `${cacheProgress.percent}%` }" />
        </view>
      </view>

      <!-- Quick Nav -->
      <view class="quick-nav">
        <view class="nav-item prev" :class="{ disabled: currentIndex === 0 }" @tap="prevEpisode">
          <wd-icon name="arrow-left" size="16px" color="var(--zy-text-secondary)" />
          <text class="nav-label">上一集</text>
        </view>
        <view class="nav-item center" @tap="toggleEpisodes">
          <text class="nav-label-main">{{ showEpisodes ? '收起' : '选集' }}</text>
          <text class="nav-count">{{ currentIndex + 1 }}/{{ playUrls.length }}</text>
        </view>
        <view class="nav-item next" :class="{ disabled: currentIndex >= playUrls.length - 1 }" @tap="nextEpisode">
          <text class="nav-label">下一集</text>
          <wd-icon name="arrow-right" size="16px" color="var(--zy-text-secondary)" />
        </view>
      </view>

      <!-- Episode List -->
      <scroll-view v-if="showEpisodes" scroll-y class="ep-list">
        <view class="ep-grid">
          <view
            v-for="(_, i) in playUrls"
            :key="i"
            class="ep"
            :class="{ active: i === currentIndex }"
            @tap="switchEpisode(i)"
          >
            <text class="ep-name">{{ getEpisodeName(i) }}</text>
          </view>
        </view>
      </scroll-view>
    </view>
  </view>
</template>
<script setup lang="ts">
definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
});
import { createAdapter } from '@/adapters/factory';
import { useHistoryStore } from '@/stores/history';
import { usePlayerStore } from '@/stores/player';
import { useSiteStore } from '@/stores/site';
import { proxyResourceUrl, proxyUrl } from '@/api/http';
import { stripM3u8Ads, defaultRewriteUri, decodeProxyUrl, isAdCdn, resolveRelativeUrl } from '@/utils/m3u8-ad-strip';

/**
 * 把 m3u8 工具函数挂到 window, 供 yb-video 同 webview 的子 iframe 调用。
 *
 * 注意: APP 走 `render-type="renderjs"`, renderjs 是独立 V8 isolate,
 * 父页 window 与 renderjs 的 window 不是同一个对象 — 此函数对 APP 实际
 * 是死代码。H5 走 `render-type="web"` 真 iframe 时, 同源 iframe 与
 * 父页共享 window, 此时才有用。两侧都做 typeof 守卫, 避免在 worker
 * / isolate 等无 window 上下文里炸。
 *
 * 仅挂一次 (幂等), 避免覆盖 hls.js 已经写入的 runtime 状态。
 */
function ensureM3u8ToolsShared() {
  if (typeof window === 'undefined') return
  const w = window as any
  if (w.__zplayerM3u8Tools) return
  w.__zplayerM3u8Tools = {
    stripM3u8Ads,
    defaultRewriteUri,
    resolveRelativeUrl,
    isAdCdn,
    extractHostname,
    proxyUrl,
  }
}
import YbVideo from '@/uni_modules/yingbing-video/components/yb-video/yb-video.vue';
import { useVideoCache } from '@/composables/useVideoCache';
import { useVideoCacheStore } from '@/stores/video-cache';
import { useCachedVideoPlayer } from '@/composables/useCachedVideoPlayer';
import { deriveEpisodeKey } from '@/utils/cache-video';
import { formatBytes } from '@/utils/cache';

const siteStore = useSiteStore();
const historyStore = useHistoryStore();
const playerStore = usePlayerStore();
const cache = useVideoCache();
const cacheStore = useVideoCacheStore();
const cachedPlayer = useCachedVideoPlayer();
const currentSource = ref<'cache' | 'online'>('online');

/**
 * m3u8 客户端 ad-strip — 仅 feifei / ffzy 系 CDN 跑 prep (去广告 + URI 重写)。
 *
 * 其他 CDN (.mp4 / .flv / blob: / file: / 非 feifei-ffzy 的 m3u8) 直接透传
 * originalUrl 给 yb-video, 不做 fetch / strip。理由:
 *   - vite.config.ts::rewriteM3U8Text 对非白名单域也是 no-op, H5 dev 行为一致
 *   - 上游不一定稳定 (vip.ffzy / kuaichezy / 等小 CDN 经常换源), 走 prep
 *     多一次 fetch / 中间环节, 万一 Referer / 鉴权漏了反而报错
 *
 * 链路 (仅 feifei/ffzy):
 *   resolveAndPlay() 设 playUrl (proxyResourceUrl 后的 URL)
 *     → watch(playUrl) 触发 prepareSrc()
 *     → H5: fetch(proxyUrl(m3u8)) → 拿 m3u8 文本 → stripM3u8Ads → Blob URL
 *     → APP: 不再走 _doc/m3u8/ 写文件 (2026-06-30 起, plus.io FileWriter.onwrite
 *             在大 variant 文件上有 race condition, 5s 超时 fire 后整个 prep fail)
 *     → APP 改用 yb-video :hls-config="hlsConfig" 注入 custom pLoader, hls.js
 *             fetch playlist 时即时 stripM3u8Ads + URI rewrite, 零文件写入
 *   yb-video :src = preparedSrc (APP: 直接是 upstream URL, H5: Blob URL)
 */
const preparedSrc = ref('')
let currentBlobUrl = ''
let variantBlobUrls: string[] = []

// 共享工具到 window (H5 同源 iframe 可用; APP 走 renderjs 是死代码, 但
// typeof 守卫确保不炸 — 见函数注释)
ensureM3u8ToolsShared()

// #ifdef APP-VUE
/**
 * 自定义 HLS.js pLoader 字符串类定义。
 *
 * yb-video 的 renderjs 模块与 player page 共享同一个 webview (renderjs 跑在
 * webview 的 JS 上下文里, hls.js 也在这里)。renderjs 收到 hlsConfig 后,
 * parseHlsConfig 用 (new Function(`return ${str}`))() 求值得到真正的 class,
 * hls.js 在 playlist 请求时实例化并调用 load()。
 *
 * 行为:
 *   - text responseType (master / variant) → fetch + stripM3u8Ads + URI rewrite
 *   - 其他 responseType (fragment .ts / .aac) → super.load() 走默认 XHR loader
 *   - abort() 转发到 AbortController (fetch) + super.abort() (XHR 清理)
 *
 * 解决 plus.io.FileWriter.onwrite 在大 variant 文件 (~107KB) 上的 race condition
 * (2026-06-30 实测, _doc/m3u8/<hash>/v0_xxx.m3u8 写文件 5s 超时 fire, 整个 prep fail)。
 * 此方案零文件写入, ad-strip 在 hls.js 请求 playlist 时即时跑。
 *
 * === 必须自包含, 不能依赖 window.__zplayerM3u8Tools ===
 * player page 的 <script setup> 跑在 uni-app 的"逻辑层"(JSCore/V8 isolate),
 * 没有 window 全局; ensureM3u8ToolsShared() 在 APP 端 typeof window === 'undefined'
 * 直接 return, 永远不会把工具挂到 webview 的 window 上。
 * pLoader 字符串被 renderjs (new Function) 求值后在 webview 里跑, 它看到的
 * window.__zplayerM3u8Tools 永远是 undefined → 走 super.load() → ad-strip 失效。
 * 所以这里把 stripM3u8Ads / resolveRelativeUrl / defaultRewriteUri / isAdCdn /
 * extractHostname 全部内联, pLoader 完全自给自足, 不读外部全局。
 * (算法与 src/utils/m3u8-ad-strip/index.ts 保持一致, 改那边记得同步改这里。)
 *
 * === onSuccess 的 data 必须是 string, 不能是 ArrayBuffer ===
 * 项目锁定 hls.js 0.7.6, playlist loadsuccess 直接 `e.data.indexOf("#EXTM3U")`,
 * ArrayBuffer 没 indexOf → TypeError → .catch → onError → hls.js 静默回退默认
 * XHR loader 拉到带广告的原 playlist → "视频能放但广告照播"。
 * 直接传 string 即可 (见 [[app-ploader-hls-0-7-6-data-string]] memory)。
 */
const APP_PLOADER_STRING = `(function () {
  function extractHostname(url) {
    if (!url) return ''
    var m = url.match(/^[a-z][a-z0-9+.-]*:\\/\\/([^/?#]*)/i)
    if (!m) return ''
    var authority = m[1]
    var atIdx = authority.lastIndexOf('@')
    var hostPart = atIdx >= 0 ? authority.slice(atIdx + 1) : authority
    var colonIdx = hostPart.indexOf(':')
    return colonIdx >= 0 ? hostPart.slice(0, colonIdx) : hostPart
  }
  function isAdCdn(hostname) {
    return /feifei|ffzy/.test(hostname)
  }
  // WHATWG URL Parser 不继承 base 的 query (与 RFC 3986 §5.3 不同),
  // ffzy 系 master 的 sign= 等鉴权 token 在 variant m3u8 / segment 上必须显式合并。
  // webview 有 URL / URLSearchParams 全局, 直接用, 不需要字符串降级。
  function resolveRelativeUrl(ref, baseUrl) {
    var trimmedRef = (ref || '').trim()
    if (!trimmedRef) return ref
    var absolute
    try { absolute = new URL(trimmedRef, baseUrl).toString() }
    catch (e) { return ref }
    var masterQsIdx = baseUrl.indexOf('?')
    if (masterQsIdx === -1) return absolute
    var masterQs = baseUrl.slice(masterQsIdx + 1).split('#')[0]
    if (!masterQs) return absolute
    var queryIdx = absolute.indexOf('?')
    var hashIdx = absolute.indexOf('#')
    var absolutePath, variantQs, absHash
    if (queryIdx >= 0 && (hashIdx < 0 || queryIdx < hashIdx)) {
      absolutePath = absolute.slice(0, queryIdx)
      if (hashIdx > queryIdx) { variantQs = absolute.slice(queryIdx + 1, hashIdx); absHash = absolute.slice(hashIdx) }
      else { variantQs = absolute.slice(queryIdx + 1); absHash = '' }
    } else if (hashIdx >= 0) {
      absolutePath = absolute.slice(0, hashIdx); variantQs = ''; absHash = absolute.slice(hashIdx)
    } else {
      absolutePath = absolute; variantQs = ''; absHash = ''
    }
    var merged = new URLSearchParams(masterQs)
    if (variantQs) {
      new URLSearchParams(variantQs).forEach(function (v, k) {
        if (!merged.has(k)) merged.set(k, v)
      })
    }
    var qs = merged.toString()
    return qs ? absolutePath + '?' + qs + absHash : absolutePath + absHash
  }
  // APP webview 不走 /__proxy/ (proxyUrl 在 APP 端原样返回), rewriteUri 只做绝对化。
  function defaultRewriteUri(line, baseUrl) {
    var t = (line || '').trim()
    if (!t || t.charAt(0) === '#') return line
    return resolveRelativeUrl(t, baseUrl)
  }
  function stripM3u8Ads(text, opts) {
    var baseUrl = opts.baseUrl
    var hostname = opts.hostname
    var rewriteUri = opts.rewriteUri
    var logTag = opts.logTag || 'm3u8-ad-strip'
    if (!isAdCdn(hostname)) {
      return text.split('\\n').map(rewriteUri).join('\\n')
    }
    var lines = text.split('\\n')
    var out = []
    var firstDiscSeen = false
    var pendingAd = false
    var adBuffer = []
    var adDur = 0
    var strippedTotal = 0
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i]
      var trimmed = line.trim()
      if (trimmed === '#EXT-X-DISCONTINUITY') {
        if (!firstDiscSeen) { firstDiscSeen = true; out.push(line); continue }
        if (!pendingAd) { pendingAd = true; adBuffer = []; adDur = 0 }
        else {
          var segCount = 0
          for (var j = 0; j < adBuffer.length; j++) {
            var b = adBuffer[j].trim()
            if (b && b.charAt(0) !== '#') segCount++
          }
          if (segCount > 0 && segCount <= 10 && adDur <= 60) strippedTotal += segCount
          else for (var k = 0; k < adBuffer.length; k++) out.push(adBuffer[k])
          pendingAd = false; adBuffer = []
        }
        continue
      }
      if (pendingAd) {
        adBuffer.push(line)
        var em = trimmed.match(/^#EXTINF:([0-9.]+)/)
        if (em) adDur += parseFloat(em[1])
        continue
      }
      out.push(rewriteUri(line))
    }
    if (pendingAd) {
      console.log('[' + logTag + '] unpaired #EXT-X-DISCONTINUITY at end of ' + baseUrl.split('/').pop() + ', skipping strip')
      return lines.map(rewriteUri).join('\\n')
    }
    if (strippedTotal > 0) {
      var short = baseUrl.split('?')[0].split('/').pop() || 'm3u8'
      console.log('[' + logTag + '] removed ' + strippedTotal + ' ad segments from ' + short)
    }
    return out.join('\\n')
  }
  // hls.js 0.7.6 通过 new a.pLoader(a) / new a.loader(a) 实例化 loader, 实际
  // 只调用实例的 load() / abort() 两个方法 (源码 grep loader.prototype 0 次, 无
  // instanceof 检查), 所以不强制继承 Hls.DefaultConfig.loader。
  //
  // 写普通类: 完全避开 class extends Hls.DefaultConfig.loader 求值时 Hls 在
  // renderjs new Function 作用域里的潜在 ReferenceError。fallback 用 default loader
  // 实例化兜底非 playlist 请求 (.ts 段)。
  var DefaultLoader = (typeof Hls !== 'undefined' && Hls.DefaultConfig && Hls.DefaultConfig.loader)
    || (typeof window !== 'undefined' && window.Hls && window.Hls.DefaultConfig && window.Hls.DefaultConfig.loader)
  return class {
    constructor(config) {
      this._xhr = null
      this._cfg = config
    }
    load(context, config, callbacks) {
      // hls.js 0.7.6 playlist load 时 context.responseType 是 "" (空字符串),
      // 段请求 (.ts / .aac) 才是 "arraybuffer"。这里只把 arraybuffer (明确非文本)
      // 当成段请求兜底, 其他 ('', 'text', undefined) 全部走 fetch + strip。
      if (context.responseType === 'arraybuffer') {
        console.log('[app-pLoader] non-playlist passthrough:', context.url)
        if (DefaultLoader) {
          var fb = new DefaultLoader(this._cfg || config)
          fb.load(context, config, callbacks)
          return
        }
        callbacks.onError({
          code: 0,
          text: 'app-pLoader: no default loader available for non-playlist',
        }, {}, context)
        return
      }
      console.log('[app-pLoader] load playlist:', context.url)
      var self = this
      // 用 XHR 而不是 fetch: APP 老 webview (尤其 Android 5/6 系统 webview)
      // 不一定有 fetch, fetch 不存在时调 fetch(url) 直接抛 ReferenceError,
      // .catch → onError → hls.js startLoad() 重试同一个 pLoader → 死循环
      // (用户日志表现为 "卡着不动")。XHR 是 APP webview 100% 可用的。
      var xhr = new XMLHttpRequest()
      self._xhr = xhr
      try {
        xhr.open('GET', context.url, true)
        // responseType 必须 '' 或 'text' 才能拿到 responseText (string);
        // hls.js 0.7.6 loadsuccess 直接 e.data.indexOf("#EXTM3U"),
        // 必须 string (见 [[app-ploader-hls-0-7-6-data-string]])。
        xhr.responseType = ''
      } catch (openErr) {
        console.log('[app-pLoader] xhr.open failed:', String(openErr && openErr.message || openErr))
        callbacks.onError({
          code: 0,
          text: 'xhr.open failed: ' + String(openErr && openErr.message || openErr),
        }, {}, context)
        return
      }
      xhr.onload = function () {
        if (xhr.readyState !== 4) return
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            var text = xhr.responseText
            var hostname = extractHostname(context.url)
            var stripped = stripM3u8Ads(text, {
              baseUrl: context.url,
              hostname: hostname,
              rewriteUri: function (l) { return defaultRewriteUri(l, context.url) },
              logTag: 'app-pLoader',
            })
            // hls.js 0.7.6 XhrLoader 调 callbacks.onSuccess(event, stats, context)
            // (源码: callbacks.onSuccess(d,i,a)), loadsuccess 内部读 r.frag + a.type,
            // 第三个参数必须是 loader context, 传 null 会抛 "Cannot read property
            // 'frag' / 'type' of null"。
            callbacks.onSuccess({ url: context.url, data: stripped }, {}, context)
          } catch (parseErr) {
            console.log('[app-pLoader] parse err:', String(parseErr && parseErr.message || parseErr))
            callbacks.onError({
              code: 0,
              text: 'parse err: ' + String(parseErr && parseErr.message || parseErr),
            }, {}, context)
          }
        } else {
          console.log('[app-pLoader] HTTP', xhr.status, context.url)
          callbacks.onError({
            code: xhr.status || 0,
            text: 'HTTP ' + xhr.status,
          }, {}, context)
        }
      }
      xhr.onerror = function () {
        console.log('[app-pLoader] xhr onerror', context.url)
        callbacks.onError({
          code: 0,
          text: 'xhr network error',
        }, {}, context)
      }
      xhr.ontimeout = function () {
        console.log('[app-pLoader] xhr ontimeout', context.url)
        callbacks.onError({
          code: 0,
          text: 'xhr timeout',
        }, {}, context)
      }
      try {
        xhr.send()
      } catch (sendErr) {
        console.log('[app-pLoader] xhr.send failed:', String(sendErr && sendErr.message || sendErr))
        callbacks.onError({
          code: 0,
          text: 'xhr.send failed: ' + String(sendErr && sendErr.message || sendErr),
        }, {}, context)
      }
    }
    abort() {
      if (this._xhr) {
        try { this._xhr.abort() } catch (e) {}
        this._xhr = null
      }
    }
    destroy() {
      this.abort()
    }
  }
})()`
// #endif

/**
 * yb-video :hls-config 绑定。APP 端传 custom pLoader, H5 端不需要 (H5 prep
 * 已经在 player page 里 fetch + strip + Blob URL, hls.js 拿到的是 pre-stripped content)。
 */
const hlsConfig = computed(() => {
  // #ifdef APP-VUE
  return { pLoader: APP_PLOADER_STRING }
  // #endif
  // #ifndef APP-VUE
  return {}
  // #endif
})

function revokeAllBlobs() {
  if (currentBlobUrl) {
    try { URL.revokeObjectURL(currentBlobUrl) } catch (e) {}
    currentBlobUrl = ''
  }
  for (const url of variantBlobUrls) {
    try { URL.revokeObjectURL(url) } catch (e) {}
  }
  variantBlobUrls = []
}

/**
 * 处理 master playlist: 递归抓每个 variant、strip、用 blob URL 替换 variant URL。
 * 返回新的 master 文本 (variant URL 已替换为 blob URL)。
 *
 * 仅 H5 有效 (APP 端要走 file://, 路径不同)。feifei/ffzy 实际场景: master
 * 通常列出 1080k/720k/480k 多个 variant, 真正的广告 segment 在 variant 里。
 * 主条 strip (只处理 master) 摸不到 variant → ads 照播, 必须递归。
 */
async function stripMasterPlaylistH5(masterText: string, baseUrl: string): Promise<string> {
  const lines = masterText.split('\n')

  // 1. 找出所有 variant (lineIdx, url) 对。
  //    master 结构: #EXT-X-STREAM-INF:BANDWIDTH=... \n variant_url \n
  const variantPositions: Array<{ lineIdx: number; url: string }> = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith('#EXT-X-STREAM-INF')) {
      const nextLine = lines[i + 1]
      if (nextLine !== undefined) {
        const nextTrimmed = nextLine.trim()
        if (nextTrimmed && !nextTrimmed.startsWith('#')) {
          // 关键: 用 resolveRelativeUrl 替代 new URL(ref, base).toString(),
          // 否则 variant m3u8 URL 会丢 base 的 query (ffzy 的 sign= 等鉴权),
          // WHATWG 不继承 base query, 上游返回 403/401。
          const url = resolveRelativeUrl(nextTrimmed, baseUrl)
          variantPositions.push({ lineIdx: i + 1, url })
          i++  // skip next iteration (variant URL 行已被处理)
        }
      }
    }
  }

  // 2. 并发抓 + strip 每个 variant。失败 fallback 到 proxyUrl(variant)。
  const variantResults = await Promise.all(variantPositions.map(async (vp) => {
    try {
      const resp = await fetch(proxyUrl(vp.url))
      if (!resp.ok) throw new Error('HTTP ' + resp.status)
      const text = await resp.text()
      let hostname = ''
      try { hostname = new URL(vp.url).hostname } catch {}
      const stripped = stripM3u8Ads(text, {
        baseUrl: vp.url,
        hostname,
        rewriteUri: (l) => defaultRewriteUri(l, vp.url, proxyUrl),
        logTag: 'player ad-strip (variant)',
      })
      const blob = new Blob([stripped], { type: 'application/vnd.apple.mpegurl' })
      const blobUrl = URL.createObjectURL(blob)
      variantBlobUrls.push(blobUrl)  // 跟踪, onUnmounted 一并 revoke
      return { lineIdx: vp.lineIdx, blobUrl, ok: true }
    }
    catch (e: any) {
      console.log('[player ad-strip][variant 抓失败]', e?.message || e)
      return { lineIdx: vp.lineIdx, blobUrl: proxyUrl(vp.url), ok: false }
    }
  }))

  // 3. 替换 master 中的 variant URL
  const blobUrlMap = new Map(variantResults.map(r => [r.lineIdx, r.blobUrl]))
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    out.push(blobUrlMap.get(i) ?? lines[i])
  }

  const okCount = variantResults.filter(r => r.ok).length
  if (variantResults.length > 0) {
    console.log(`[player ad-strip][H5 stripped ${okCount}/${variantResults.length} variants]`)
  }
  return out.join('\n')
}

function isAdCdnHostname(url: string): boolean {
  if (!url) return false
  // 先尝试 new URL(), 失败时用正则兜底抓 hostname (处理 APP 拿到的奇怪 URL)
  let hostname = ''
  try { hostname = new URL(url).hostname } catch { /* fall through */ }
  if (!hostname) {
    const m = url.match(/^(?:https?:)?\/\/([^\/\?#:]+)/i)
    if (m) hostname = m[1]
  }
  if (!hostname) return false
  return isAdCdn(hostname)
}

async function prepareSrc(originalUrl: string) {
  // 0. 入口检测 — 第一次 immediate:true 调用 originalUrl 是空, 跳过。
  //    第二次 (resolveAndPlay 设置 playUrl 后) 才显示。
  if (originalUrl) {
    console.log('[m3u8][prep]', originalUrl)
  }

  // 1. 清旧 Blob (master + 所有 variant)
  revokeAllBlobs()
  preparedSrc.value = ''

  if (!originalUrl) return

  // 2. APP 端偶尔拿到 URL-encoded 字符串 (uni-app onLoad options / 一些 navigation
  //    链路会二次编码), 直接 new URL() 会抛。先 decode 一次再处理。
  //    H5 拿到的 /__proxy/<encoded> 是合法的相对路径, 不能动, 走 decodeProxyUrl。
  let decodedUrl = originalUrl
  try { decodedUrl = decodeURIComponent(originalUrl) } catch { /* 已经是 decoded, 保留 */ }

  const upstreamUrl = decodedUrl.startsWith('/__proxy/')
    ? decodeProxyUrl(decodedUrl)
    : decodedUrl

  // 3. **仅 feifei / ffzy 系 CDN 跑 prep**。其他资源 (.mp4 / .flv / blob: / file: /
  //    非 feifei-ffzy 的 m3u8) 直接透传 originalUrl 给 yb-video。
  if (!isAdCdnHostname(upstreamUrl)) {
    let host = ''
    try { host = new URL(upstreamUrl).hostname } catch { /* fall through */ }
    if (!host) {
      const m = upstreamUrl.match(/^(?:https?:)?\/\/([^\/\?#:]+)/i)
      if (m) host = m[1]
    }
    console.log('[m3u8][非ffzy]', host || upstreamUrl.slice(0, 35))
    preparedSrc.value = originalUrl
    return
  }

  // 4. 非 m3u8 (理论上 feifei / ffzy 只发 m3u8, 但兜底) → 透传
  if (!/\.m3u8($|\?)/i.test(originalUrl)) {
    console.log('[m3u8][非m3u8]', originalUrl.slice(0, 40))
    preparedSrc.value = originalUrl
    return
  }

  // 5. H5: fetch + strip + Blob URL
  // #ifdef H5
  try {
    const fetchUrl = proxyUrl(upstreamUrl)
    const resp = await fetch(fetchUrl)
    if (!resp.ok) throw new Error('HTTP ' + resp.status)
    const text = await resp.text()

    let hostname = ''
    try { hostname = new URL(upstreamUrl).hostname } catch (e) {}

    // 检测 master playlist: feifei/ffzy 系典型 `mixed.m3u8` 是 master,
    // 里面 #EXT-X-STREAM-INF 列多个 variant, 真正的广告 segment 在 variant 里。
    // 主条 strip 摸不到 variant, 必须递归抓每个 variant → strip → blob URL。
    let cleaned: string
    if (/#EXT-X-STREAM-INF/m.test(text)) {
      cleaned = await stripMasterPlaylistH5(text, upstreamUrl)
    }
    else {
      cleaned = stripM3u8Ads(text, {
        baseUrl: upstreamUrl,
        hostname,
        rewriteUri: (line) => defaultRewriteUri(line, upstreamUrl, proxyUrl),
        logTag: 'player ad-strip (feifei/ffzy)',
      })
    }

    const blob = new Blob([cleaned], { type: 'application/vnd.apple.mpegurl' })
    currentBlobUrl = URL.createObjectURL(blob)
    preparedSrc.value = currentBlobUrl
  }
  catch (e: any) {
    console.log('[player ad-strip][H5 prep 失败]', e?.message || e)
    preparedSrc.value = originalUrl
  }
  // #endif

  // 6. APP: 不再做 prep (2026-06-30 改)
  //    旧方案: uni.request → stripM3u8Ads → plus.io 写 _doc/m3u8/<hash>/{master,v*}.m3u8
  //      → plus.io.FileWriter.onwrite 在大 variant 文件 (~107KB, URI rewrite 后
  //         段从相对展开为绝对) 上有 race condition, 5s 超时 fire, 整个 prep fail
  //      → master.m3u8 引用不存在的 variant 文件 → hls.js 拿不到流 → 黑屏
  //    新方案: 直接把 upstreamUrl 给 yb-video, custom pLoader (见 hlsConfig) 在 hls.js
  //      请求 master/variant playlist 时即时 fetch + strip + URI rewrite, 零文件写入。
  //    段请求 (.ts) responseType=arraybuffer → 走 super.load() 默认 XHR loader,
  //      直接打上游 CDN (APP webview 无 CORS 限制), 不需要 prep。
  // #ifdef APP-VUE
  console.log('[m3u8][app pass-through]', upstreamUrl)
  preparedSrc.value = upstreamUrl
  // #endif
}

/**
 * 从 URL 字符串抽 hostname, 不依赖 URL 全局。
 * APP 老 webview 缺 URL 全局, new URL(url).hostname 抛错被 catch 吞掉返回空串,
 * 导致 stripM3u8Ads 走"非 ad-CDN"分支不做广告过滤(文件 3x 大)。字符串切兜底。
 * 模式: scheme://authority/path → authority 部分 = userinfo@host:port
 * 我们只取 host, 用 : 分隔去掉 port, 用 @ 去掉 userinfo。
 *
 * 通过 window.__zplayerM3u8Tools 暴露给 iframe (yb-video 内的 HLS.js pLoader)。
 */
function extractHostname(url: string): string {
  if (!url) return ''
  const m = url.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i)
  if (!m) return ''
  const authority = m[1]
  const atIdx = authority.lastIndexOf('@')
  const hostPart = atIdx >= 0 ? authority.slice(atIdx + 1) : authority
  const colonIdx = hostPart.indexOf(':')
  return colonIdx >= 0 ? hostPart.slice(0, colonIdx) : hostPart
}

const filmId = ref('');
const filmName = ref('');
const filmPic = ref('');
const playFlag = ref('');
const playUrls = ref<string[]>([]);
const playUrlNames = ref<string[]>([]);
const currentIndex = ref(0);
const playUrl = ref('');
const videoType = ref('auto');
const seekTime = ref(0);
const hasResumed = ref(false);
const loading = ref(true);
const showEpisodes = ref(false);
const videoRef = ref<any>(null);
const videoReady = ref(false);
const hlsMuted = ref(false);
// 状态栏高度：custom 导航栏模式下需要手动给 .player-page 顶部留出 status bar 空间
const { statusBarHeight } = useStatusBar();

// playUrl → preparedSrc 联动: feifei/ffzy 跑 prep, 其他透传 (见 prepareSrc 注释)
// (注意: watch + onUnmounted 必须在 playUrl 声明之后, 避免 TDZ 报 ReferenceError)
watch(() => playUrl.value, (newUrl) => {
  prepareSrc(newUrl)
}, { immediate: true })

onUnmounted(() => {
  revokeAllBlobs()
})

let lastSaveTime = 0;

async function detectVideoType(url: string): Promise<string> {
  if (url.includes('.m3u8')) return 'hls';
  if (url.includes('.flv')) return 'flv';
  if (/\.(?:mp4|webm|mkv|ogg)/.test(url)) return 'video';

  // Probe content type to avoid yingbing-video auto-detection noise
  // (auto-detection creates temp FLV player that produces audio artifacts)
  try {
    const proxyUrl = `/__proxy/${encodeURIComponent(url)}`;
    const resp = await fetch(proxyUrl, { method: 'HEAD' });
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('mpegurl') || ct.includes('m3u8')) return 'hls';
    if (ct.includes('flv')) return 'flv';
    if (ct.includes('video/') || ct.includes('octet-stream')) return 'video';
  } catch {}

  return 'video';
}

function getEpisodeName(index: number): string {
  if (playUrlNames.value[index]) return playUrlNames.value[index];
  const raw = playUrls.value[index] || '';
  const parts = raw.split('$');
  return parts.length > 1 ? parts[0] : `第${index + 1}集`;
}

onLoad((options: any) => {
  filmId.value = options.id || '';
  filmName.value = decodeURIComponent(options.name || '');
  filmPic.value = decodeURIComponent(options.pic || '');
  playFlag.value = decodeURIComponent(options.flag || '');
  currentIndex.value = Number(options.index || 0);
  try {
    const raw = JSON.parse(decodeURIComponent(options.urls || '[]'));
    playUrls.value = raw;
    playUrlNames.value = raw.map((u: string) => {
      const parts = u.split('$');
      return parts.length > 1 ? parts[0] : '';
    });
  } catch {
    playUrls.value = [];
  }

  if (playUrls.value.length) {
    const saved = historyStore.getProgress(filmId.value, siteStore.currentSiteId, playFlag.value, currentIndex.value);
    resolveAndPlay(currentIndex.value, saved > 5 ? saved : 0);
  }
});

onUnmounted(() => {
  saveProgress();
});

async function resolveAndPlay(index: number, seek: number = 0) {
  loading.value = true;
  seekTime.value = seek;
  hasResumed.value = false;
  hlsMuted.value = false;

  const rawUrl = playUrls.value[index];
  if (!rawUrl) return;

  const urlPart = rawUrl.includes('$') ? rawUrl.split('$').pop()! : rawUrl;

  if (/\.(?:m3u8|mp4|flv|mkv|webm)/.test(urlPart)) {
    videoType.value = await detectVideoType(urlPart);
    // 补丁 #2:接入本地缓存 — 命中则用 file:// 路径,未命中用在线 URL
    const epKey = deriveEpisodeKey({ epIndex: index, playFlag: playFlag.value });
    const playSource = cachedPlayer.resolve(
      siteStore.currentSiteId || '',
      filmId.value,
      epKey,
      urlPart,
    );
    // H5 端走 /__proxy/(vite dev server 中间件),让 m3u8 改写器(含 ad-strip)+ URI 重写生效;
    // APP 端 proxyResourceUrl 原样返回 URL(uni.request 不经 vite),零影响
    playUrl.value = proxyResourceUrl(playSource.url);
    currentSource.value = playSource.source;
    if (videoType.value === 'hls') hlsMuted.value = true;
    return;
  }

  if (!siteStore.currentSite) {
    loading.value = false;
    return;
  }

  try {
    const adapter = createAdapter(siteStore.currentSite);
    const results = await adapter.getPlayUrl(playFlag.value, urlPart);
    if (results.length) {
      const resolved = results[0];
      // H5 端统一走 /__proxy/(vite dev server 中间件),让 m3u8 改写器(含 ad-strip)
      // + 自定义 header(B 站等)统一通过 proxy 注入。APP 端 proxyResourceUrl 原样返回
      const finalUrl = proxyResourceUrl(resolved.url);
      // detectVideoType 内部会再包一层 /__proxy/ 做 HEAD 探测,必须传原始 URL 避免双重前缀
      videoType.value = await detectVideoType(resolved.url);
      // 补丁 #2:接入本地缓存 — 命中则用 file:// 路径,未命中用在线 URL
      const epKey = deriveEpisodeKey({ epIndex: index, playFlag: playFlag.value });
      const playSource = cachedPlayer.resolve(
        siteStore.currentSiteId || '',
        filmId.value,
        epKey,
        finalUrl,
      );
      playUrl.value = playSource.url;
      currentSource.value = playSource.source;
      if (videoType.value === 'hls') hlsMuted.value = true;
    }
  } catch (e) {
    console.error('Failed to resolve play URL:', e);
    uni.showToast({ title: '解析失败', icon: 'none' });
  } finally {
    loading.value = false;
  }
}

function handleLoaded(_e: any) {
  loading.value = false;
  videoReady.value = true;
  if (hlsMuted.value) {
    setTimeout(() => { hlsMuted.value = false }, 500);
  }
}

function handleTimeUpdate(e: any) {
  const time = typeof e === 'number' ? e : e?.currentTime || 0;
  if (time <= 0) return;

  if (seekTime.value > 0 && !hasResumed.value) {
    if (time >= seekTime.value * 0.5) {
      hasResumed.value = true;
    }
    return;
  }

  const now = Date.now();
  if (now - lastSaveTime < 5000) return;
  lastSaveTime = now;
  const dur = videoRef.value?.getDuration?.() || 0;
  historyStore.upsert({
    id: filmId.value,
    name: filmName.value,
    pic: filmPic.value,
    siteId: siteStore.currentSiteId,
    playFlag: playFlag.value,
    episodeIndex: currentIndex.value,
    episodeName: getEpisodeName(currentIndex.value),
    playUrls: playUrls.value,
    progress: time,
    duration: dur,
    updatedAt: now,
  });
}

function handleEnded() {
  saveProgress();
  if (playerStore.autoPlayNext && currentIndex.value < playUrls.value.length - 1) {
    switchEpisode(currentIndex.value + 1);
  }
}

function saveProgress() {
  if (!filmId.value || !videoRef.value) return;
  try {
    const currentTime = videoRef.value.getCurrentTime?.() || 0;
    const duration = videoRef.value.getDuration?.() || 0;
    if (currentTime > 0) {
      historyStore.upsert({
        id: filmId.value,
        name: filmName.value,
        pic: filmPic.value,
        siteId: siteStore.currentSiteId,
        playFlag: playFlag.value,
        episodeIndex: currentIndex.value,
        episodeName: getEpisodeName(currentIndex.value),
        playUrls: playUrls.value,
        progress: currentTime,
        duration,
        updatedAt: Date.now(),
      });
    }
  } catch {
    // video ref might not be available
  }
}

function switchEpisode(index: number) {
  if (index === currentIndex.value) return;
  saveProgress();
  currentIndex.value = index;
  videoReady.value = false;
  resolveAndPlay(index);
}

function goBack() {
  saveProgress();
  uni.navigateBack();
}

function toggleEpisodes() {
  showEpisodes.value = !showEpisodes.value;
}

function prevEpisode() {
  if (currentIndex.value > 0) switchEpisode(currentIndex.value - 1);
}

function nextEpisode() {
  if (currentIndex.value < playUrls.value.length - 1) switchEpisode(currentIndex.value + 1);
}

watch(
  () => playerStore.defaultPlaybackRate,
  (rate) => {
    if (videoRef.value) videoRef.value.setVideo('playbackRate', rate);
  },
);

// 视频缓存:info-card 右上角按钮 + 缓存当前集
function currentEpKey(): string {
  return deriveEpisodeKey({ epIndex: currentIndex.value, playFlag: playFlag.value })
}

function cacheCurrentEntry() {
  return cacheStore.lookup(siteStore.currentSiteId || '', filmId.value, currentEpKey())
}

const cacheCurrentIcon = computed(() => {
  const e = cacheCurrentEntry()
  if (!e) return 'download'
  if (e.status === 'downloading') return 'refresh'
  if (e.status === 'completed') return 'check'
  return 'download'
})

const cacheCurrentColor = computed(() => {
  const e = cacheCurrentEntry()
  if (e?.status === 'completed' || e?.status === 'downloading') return 'var(--zy-accent)'
  return 'var(--zy-text-secondary)'
})

const cacheCurrentLabel = computed(() => {
  if (currentSource.value === 'cache') return '本地缓存播放'
  const e = cacheCurrentEntry()
  if (!e) return '缓存此集'
  if (e.status === 'downloading') return '下载中…'
  if (e.status === 'completed') return '已缓存'
  return '缓存此集'
})

async function onCacheCurrent() {
  const rawUrl = playUrls.value[currentIndex.value]
  if (!rawUrl) return
  if (!cache.isSupported()) {
    uni.showToast({ title: '仅 APP 端支持', icon: 'none' })
    return
  }
  const urlPart = rawUrl.includes('$') ? rawUrl.split('$').pop()! : rawUrl
  let finalPlayUrl = urlPart
  if (!/\.(?:m3u8|mp4|flv|mkv|webm)/.test(urlPart) && siteStore.currentSite) {
    try {
      const adapter = createAdapter(siteStore.currentSite)
      const results = await adapter.getPlayUrl(playFlag.value, urlPart)
      if (results.length) finalPlayUrl = results[0].url
    } catch {
      uni.showToast({ title: '获取链接失败', icon: 'none' })
      return
    }
  }
  const result = await cache.download({
    siteId: siteStore.currentSiteId || '',
    videoId: filmId.value,
    videoName: filmName.value,
    epIndex: currentIndex.value,
    epName: getEpisodeName(currentIndex.value),
    epKey: currentEpKey(),
    playFlag: playFlag.value,
    playUrl: finalPlayUrl,
  })
  if (result.ok) {
    uni.showToast({ title: '已加入下载', icon: 'success' })
  }
  else {
    uni.showToast({ title: result.reason, icon: 'none' })
  }
}

// 实时进度：当前剧集 entry 处于 downloading 时显示，completed/partial/failed 隐藏
// useVideoCache 在每个分片完成时直接 mutate entry 的 cachedBytes / downloadedSegments / segmentCount
// （entries.value 内部 reactive proxy，computed 通过 cacheCurrentEntry() 自动 track 这些属性）
const cacheProgress = computed(() => {
  const e = cacheCurrentEntry()
  if (!e || e.status !== 'downloading') return null
  const total = e.segmentCount || 0
  const done = e.downloadedSegments || 0
  if (total === 0) return null
  // 0~100 整数百分比。done 可能短暂超过 total（master playlist 解析前后 segmentCount 更新），
  // Math.min 兜底防止进度条溢出
  const percent = Math.min(100, Math.floor((done / total) * 100))
  return {
    percent,
    done,
    total,
    bytes: e.cachedBytes,
  }
})

function onCacheCancel() {
  cache.cancel(siteStore.currentSiteId || '', filmId.value, currentEpKey())
}
</script>
<style lang="scss" scoped>
.player-page {
  min-height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

/* Video */
.player-area {
  position: relative;
  width: 100%;
  // padding-top: 56.25% 实现 16:9 aspect-ratio，比 CSS aspect-ratio 在 flex 容器 + 安卓 webview 上更稳定
  padding-top: 56.25%;
  background: #000;
}

.video-wrap {
  position: absolute;
  inset: 0;
}

.loading-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20rpx;
  background: rgba(0, 0, 0, 0.85);
  z-index: 5;
}

.loading-spinner {
  width: 48rpx;
  height: 48rpx;
  border: 4rpx solid rgba(var(--zy-accent-rgb), 0.2);
  border-top-color: var(--zy-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.loading-text {
  font-size: 24rpx;
  color: rgba(255, 255, 255, 0.5);
}

.back-btn {
  position: absolute;
  top: 24rpx;
  left: 24rpx;
  width: 68rpx;
  height: 68rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.9);
  border: 1rpx solid var(--zy-border);
  border-radius: 50%;
  box-shadow: 0 2rpx 12rpx rgba(0, 0, 0, 0.08);
  backdrop-filter: blur(16px);
  z-index: 10;
}

/* Info Panel */
.info-panel {
  flex: 1;
  padding: 28rpx 32rpx 48rpx;
  background: var(--zy-bg);
}

.info-card {
  display: flex;
  gap: 24rpx;
  margin-bottom: 28rpx;
}

.info-poster {
  width: 100rpx;
  height: 140rpx;
  border-radius: 12rpx;
  flex-shrink: 0;
  border: 1rpx solid rgba(var(--zy-accent-rgb), 0.1);
  background: var(--zy-bg-card-hover);
}

.info-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8rpx;
  overflow: hidden;
}

.info-title {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.info-source {
  font-size: 22rpx;
  color: var(--zy-accent);
  font-family: 'SF Mono', monospace;
  letter-spacing: 0.5rpx;
}

/* Cache button (info-card right side) */
.cache-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4rpx;
  padding: 12rpx 16rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
  flex-shrink: 0;
  align-self: center;

  &:active {
    background: rgba(var(--zy-accent-rgb), 0.08);
    border-color: rgba(var(--zy-accent-rgb), 0.2);
  }
}

.cache-btn-label {
  font-size: 20rpx;
  color: var(--zy-text-secondary);
  font-family: 'SF Mono', monospace;
  white-space: nowrap;
}

/* 缓存实时进度条：当前剧集在 downloading 时显示在 info-card 下方 */
.cache-progress {
  margin-bottom: 28rpx;
  padding: 16rpx 20rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
}
.cache-progress-header {
  display: flex;
  align-items: center;
  gap: 12rpx;
  margin-bottom: 10rpx;
}
.cache-progress-label {
  font-size: 22rpx;
  color: var(--zy-accent);
  font-weight: 600;
  flex: 1;
}
.cache-progress-stats {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  font-family: 'SF Mono', monospace;
}
.cache-progress-cancel {
  padding: 4rpx 8rpx;
  margin-right: -8rpx;
}
.cache-progress-bar {
  height: 6rpx;
  background: var(--zy-border);
  border-radius: 3rpx;
  overflow: hidden;
}
.cache-progress-fill {
  height: 100%;
  background: var(--zy-accent);
  border-radius: 3rpx;
  // width 用 :style 动态绑定，CSS transition 让分片完成时的跳变更平滑
  transition: width 0.3s ease;
}

.info-ep {
  font-size: 24rpx;
  color: var(--zy-accent);
  font-weight: 500;
}

/* Quick Nav */
.quick-nav {
  display: flex;
  align-items: center;
  margin-bottom: 24rpx;
  padding: 0 8rpx;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 16rpx 24rpx;
  border-radius: 12rpx;
  transition: all 0.15s;

  &.disabled {
    opacity: 0.3;
    pointer-events: none;
  }

  &:active:not(.disabled):not(.center) {
    background: rgba(0, 0, 0, 0.04);
  }

  &.center {
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4rpx;
    margin: 0 12rpx;
    background: var(--zy-bg-card);
    border: 1rpx solid var(--zy-border);
    border-radius: 14rpx;

    &:active {
      background: rgba(var(--zy-accent-rgb), 0.08);
      border-color: rgba(var(--zy-accent-rgb), 0.15);
    }
  }
}

.nav-label {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.nav-label-main {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.nav-count {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

/* Episode List */
.ep-list {
  max-height: 420rpx;
}

.ep-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160rpx, 1fr));
  gap: 14rpx;
}

.ep {
  padding: 20rpx 0;
  text-align: center;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  border: 1rpx solid var(--zy-border);
  transition: all 0.15s;

  &.active {
    background: rgba(var(--zy-accent-rgb), 0.12);
    border-color: rgba(var(--zy-accent-rgb), 0.3);

    .ep-name {
      color: var(--zy-accent);
      font-weight: 600;
    }
  }

  &:active:not(.active) {
    background: rgba(0, 0, 0, 0.04);
    transform: scale(0.96);
  }
}

.ep-name {
  font-size: 24rpx;
  color: var(--zy-text);
  line-height: 1.3;
}
</style>
