// usePlayerCrop —— 画面顶部裁剪（desktop 播放页专属，2026-10-12）。
//
// 用途：广告横幅烧录在视频帧里（正片同时在播、广告盖在画面顶部一条），m3u8 广告
// 过滤对它无解，唯一出路是显示层裁剪——视频等比放大并上移，让顶部 p 比例超出可视区。
// transform 只作用在 <video> 本身；弹幕/字幕/控制器是 video 的兄弟节点（DPlayer DOM
// 结构已核实），不会跟着跑。
//
// 数学（必须相对「实际画面」算，不是元素盒）：video 是 width/height:100% + 默认
// contain，容器比例不匹配时画面在元素盒内有黑边。设元素盒 W×H（clientWidth/Height，
// 不受 transform 影响；getBoundingClientRect 会返回 transform 后的盒子，不能用）、
// 视频内在尺寸 vw×vh：
//   实际画面高 dh = min(W·vh/vw, H)
//   裁顶 p·dh 后撑满盒高：s = H/(dh·(1-p))（等比，宽同步放大 → 左右各裁 (s·dw-W)/2）
//   origin center + scale(s) 下画面 p·dh 点位于 H/2 - s·dh/2 + s·p·dh，
//   对齐盒顶需 translateY = s·dh·(1/2 - p) - H/2
// p=0 时必须清空早退，绝不让裁剪开关「顺带」消除黑边放大画面（用户没裁剪时黑边是
// contain 的正常呈现）。
//
// 换集时 DPlayer destroy 执行 container.innerHTML='' 整树销毁重建——video 上的内联
// transform 必丢，initPlayer 里 videoEl 重新赋值后必须再 attach()。
import { watch } from 'vue'

export interface PlayerCropOptions {
  /** 当前顶部裁剪比例 getter（0~0.15，0 = 不裁；Player.vue 从 player store 按站点读） */
  cropTop: () => number
}

/** 顶部裁剪比例上限（再大左右损失明显：0.15 时左右各裁 ~8.8%） */
export const CROP_TOP_MAX = 0.15

export function usePlayerCrop(opts: PlayerCropOptions) {
  let video: HTMLVideoElement | null = null
  let observer: ResizeObserver | null = null

  function applyCrop() {
    const v = video
    if (!v) return
    const p = Math.min(Math.max(opts.cropTop() || 0, 0), CROP_TOP_MAX)
    if (p <= 0 || !v.videoWidth || !v.videoHeight) {
      v.style.transform = ''
      return
    }
    const W = v.clientWidth
    const H = v.clientHeight
    if (!W || !H) return
    const dh = Math.min(W * v.videoHeight / v.videoWidth, H)
    const s = H / (dh * (1 - p))
    const translateY = s * dh * (1 / 2 - p) - H / 2
    v.style.transformOrigin = 'center center'
    v.style.transform = `scale(${s}) translateY(${translateY}px)`
  }

  /** 挂到当前 video 元素（每次 initPlayer 重建后都要重新调用）；重复 attach 自动换绑 */
  function attach(v: HTMLVideoElement) {
    dispose()
    video = v
    v.addEventListener('loadedmetadata', applyCrop)
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => applyCrop())
      observer.observe(v)
    }
    // 兜底：窗口拉伸/全屏切换即使 RO 因环境怪癖未报告，resize 事件仍触发重算
    window.addEventListener('resize', applyCrop)
    applyCrop()
  }

  function dispose() {
    observer?.disconnect()
    observer = null
    window.removeEventListener('resize', applyCrop)
    if (video) video.removeEventListener('loadedmetadata', applyCrop)
    video = null
  }

  // 滑杆直写 store 后立即生效（composable 内自 watch，Player.vue 无需接线）
  watch(() => opts.cropTop(), applyCrop)

  return { attach, dispose, reapply: applyCrop }
}
