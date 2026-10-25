// 覆盖层播放器生命周期（深 seam）：DPlayer 1.27.1 + hls.js customType + 广告剥离 loader
// + 静音自启 + 倍速记忆。接口只有 play(url) / destroy()——调用方不感知 DPlayer 内部。
// HLS 走 DPlayer video.customType 自定义驱动（DPlayer 1.27.1 对 pluginOptions.hls 浅合并
// 会丢 pLoader——desktop Player.vue 同款教训），pLoader 即 m3u8 广告剥离。
// DPlayer 样式打包在 UMD JS 里由 style-loader 注入 document.head，进不了 shadow DOM——
// 从 head 镜像一份 .dplayer 规则进 shadow root（幂等）。
import Hls from 'hls.js'
import DPlayer from 'dplayer'
import type { DPlayerOptions } from 'dplayer'
import { createAdStripLoader } from './ad-strip-loader'

const NATIVE_MEDIA_RE = /\.(mp4|mkv|webm|flv)(?:[?#]|$)/i
// DPlayer 设置齿轮内置倍速面板，档位对齐桌面端常用集
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]

/** DPlayer 样式从 document.head 镜像进 shadow root（style-loader 注入 head，shadow 内不可见） */
export function mirrorDPlayerCss(shadow: ShadowRoot): boolean {
  if (shadow.querySelector('style[data-zp-dplayer]')) return true
  const src = Array.from(document.head.querySelectorAll('style'))
    .find(s => (s.textContent || '').includes('.dplayer'))
  if (!src?.textContent) return false
  const st = document.createElement('style')
  st.dataset.zpDplayer = '1'
  st.textContent = src.textContent
  shadow.appendChild(st)
  return true
}

export interface OverlayPlayer {
  /** 播放新地址：native 直链走 DPlayer 原生，其余走 customHls + 广告剥离 */
  play(url: string): void
  destroy(): void
  /** 当前播放位置/时长（收藏落进度用；未开播为 0） */
  readonly currentProgress: number
  readonly currentDuration: number
}

export function createOverlayPlayer(
  container: HTMLElement,
  opts: { onFatal: (msg: string) => void, shadow?: ShadowRoot | null, onProgress?: (progress: number, duration: number) => void },
): OverlayPlayer {
  let player: DPlayer | null = null
  let hls: Hls | null = null
  let currentRate = 1
  let currentProgress = 0
  let currentDuration = 0
  // onProgress 10s 一拍的拍号（-1 = 下一拍必出）；收藏即时取值走 currentProgress 不经它
  let lastTick = -1
  // shadow 上下文（覆盖层）才需要镜像 DPlayer 样式；扩展全页播放器样式在 head 原生生效
  const shadow = opts.shadow ?? null

  function destroyPlayer() {
    if (hls) {
      try { hls.destroy() }
      catch { /* 已断 */ }
      hls = null
    }
    if (player) {
      try { player.destroy() }
      catch { /* 已断 */ }
      player = null
    }
  }

  function play(url: string) {
    destroyPlayer()
    currentProgress = 0
    currentDuration = 0
    if (shadow) mirrorDPlayerCss(shadow) // 镜像兜底：极端时序下挂载时 head 还没有
    if (!url) {
      opts.onFatal('无可播地址')
      return
    }
    // mp4/mkv/webm/flv 直链走 DPlayer 原生；其余（m3u8/未知扩展名）走 customHls + ad-strip
    const useHls = !NATIVE_MEDIA_RE.test(url) && Hls.isSupported()
    const options: DPlayerOptions = {
      container,
      lang: 'zh-cn',
      theme: '#56d4ff',
      autoplay: false,
      volume: 1,
      hotkey: true,
      playbackSpeed: SPEEDS,
      video: { url, type: useHls ? 'customHls' : 'normal' },
    }
    if (useHls) {
      options.video!.customType = {
        customHls: (video: HTMLVideoElement) => {
          if (hls) {
            try { hls.destroy() }
            catch { /* 已断 */ }
          }
          // loader 三字段全接 relay（P0-1）：pLoader=playlist / fLoader=ts 段 / loader=兜底
          // （AES key 等）——content script 的任何直连（XHR/fetch）都以宿主页 origin 发出，
          // 跨域 CDN 会被 CORS 拦（host_permissions 不豁免），只漏一个字段就是半个黑屏。
          // 同一工厂按 responseType 分流（playlist text + strip / 段 arraybuffer 透传）。
          const inst = new Hls({
            pLoader: createAdStripLoader(),
            // fLoader 期望 FragmentLoader 构造器——工厂签名标的是 Playlist 型（hls.js 类型
            // 对三字段实际同构，运行时同一类按 responseType 分流），此处断言收窄
            fLoader: createAdStripLoader() as unknown as Hls['config']['fLoader'],
            loader: createAdStripLoader(),
          })
          hls = inst
          inst.loadSource(url)
          inst.attachMedia(video)
          // 静音启动过自动播放策略，500ms 后出声（desktop 同款）
          inst.on(Hls.Events.MANIFEST_PARSED, () => {
            video.muted = true
            video.play().catch(() => { /* 等用户点播放 */ })
            setTimeout(() => { video.muted = false }, 500)
          })
          inst.on(Hls.Events.ERROR, (_e, data) => {
            if (data.fatal && hls === inst) opts.onFatal(`播放失败：${data.details || data.type}`)
          })
        },
      }
    }
    player = new DPlayer(options)
    const video = player.video
    video.playbackRate = currentRate
    video.onratechange = () => { currentRate = video.playbackRate }
    // 观看进度节流回调（10s 一拍，供观看记录/同步用；duration 未知时不出拍）
    // 同时持续刷新 currentProgress/currentDuration 供收藏时即时取值
    video.addEventListener('timeupdate', () => {
      currentProgress = video.currentTime
      if (video.duration > 0) currentDuration = video.duration
      if (opts.onProgress) {
        const tick = Math.floor(video.currentTime / 10)
        if (tick !== lastTick && video.duration > 0) {
          lastTick = tick
          opts.onProgress(video.currentTime, video.duration)
        }
      }
    })
    // 直链没有 customHls 里的静音自启链路，这里补一拍（接管动作自带 user activation）
    if (!useHls) video.play().catch(() => { /* 等用户点播放 */ })
  }

  return {
    play,
    destroy: destroyPlayer,
    get currentProgress() { return currentProgress },
    get currentDuration() { return currentDuration },
  }
}
