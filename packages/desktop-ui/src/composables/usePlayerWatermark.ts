// usePlayerWatermark —— 一键去水印（desktop 播放页专属，2026-11-01；v2 2026-11-02 加擦除模式）。
//
// 用途：台标/二维码/广告横幅/字幕组文字烧录在视频帧里，m3u8 广告过滤无解。用户框选任意
// 水印区域，按处理方式遮盖/擦除（watermark-geometry.ts）：
//   - blur：CSS backdrop-filter 高斯模糊（GPU，零循环）——文字能量还在，留糊痕，兜底用；
//   - inpaint（默认）：调和场擦除（delogo 一次性加权插值的升级）——per-region <canvas> +
//     requestVideoFrameCallback 逐帧「drawImage → inpaintFill（warm-start）→ putImageData」，
//     文字被抠掉、背景重建，与边界 C0 连续无条纹。canvas 内尺 = 视频内在分辨率的 padded 区
//     （含 1px 真实边界环防接缝），CSS 定位到 padded 显示盒——内在分辨率数学与窗口尺寸无关，
//     窗口缩放/全屏经 renderRegions 全量重建（重建层的首帧由 startInpaintLoop 同步绘制兜底，
//     暂停态也立即生效）。截图/GIF 走 applyWatermarkPatch 同一份归一化区域 + 同一 mode
//     （见 watermark-geometry.ts 头注释）。
//
// DOM 放置（必须）：覆盖层插在 video 之后（.dplayer-video-wrap 内、弹幕/字幕之前）——
// 模糊/擦除只盖画面不盖字幕弹幕；原生/网页全屏目标是 DPlayer container（min.js 实证
// requestFullscreen(this.player.container)），放进 DPlayer 树内全屏才可见，放 .dp-wrap
// 兄弟位全屏下不可见。换集 DPlayer destroy 执行 container.innerHTML='' 整树销毁——
// initPlayer 里 videoEl 重新赋值后必须再 attach()（原 crop 同款调用点）。
//
// 框选层 z-index:2 的原因：.dplayer-mask 是 video-wrap 的兄弟节点且 z-index:1——右键菜单/
// 设置面板/弹幕发送框等面板打开时它 display 出来接住面板外点击（min.js 实证，控制器显隐
// 走独立路径与它无关），框选层必须压过它，面板打开时拖拽才不丢事件；z-index:2 同时盖过
// z-auto 的控制条区域，代价是框选期间控制条不可点（Esc 退出，提示已写明）。遮盖层刻意
// 不带 z-index（DOM 序自然在 video 上、弹幕字幕下）。样式全部内联：注入的 DOM 没有
// Vue scope 属性，且 video-wrap 是 font-size:0，hint 必须自带字号。
import { ref, watch } from 'vue'
import type { WatermarkPatchMode, WatermarkRegion } from '@zplayer/shared/video'
import {
  contentRect,
  inpaintFill,
  pointToNormalized,
  regionFromPoints,
  regionToBoxPx,
  regionToIntrinsic,
  blurRadiusPx,
} from '@/utils/watermark-geometry'

/** 屏幕拖拽距离小于该值视为误触（点击），忽略且留在框选模式 */
const MIN_DRAG_PX = 8

export interface PlayerWatermarkOptions {
  /** 当前站点的区域列表 getter（Player.vue 从 store 按 siteId 读） */
  regions: () => WatermarkRegion[]
  /** 写回 store（Player.vue 写当前站点键，整体替换数组） */
  setRegions: (regions: WatermarkRegion[]) => void
  /** 处理方式 getter（全局偏好，Player.vue 从 store 读） */
  patchMode: () => WatermarkPatchMode
  /** 过程性提示（框选完成等），缺省静默 */
  notify?: (msg: string) => void
}

/** 擦除模式的逐帧工作层：一个 region 一个 canvas（内尺=内在分辨率 padded 区） */
interface InpaintLayer {
  ctx: CanvasRenderingContext2D
  /** video 源上的 padded 采样矩形（px0/py0 已钳到帧内） */
  px0: number
  py0: number
  bw: number
  bh: number
  /** 内区在 padded 缓冲里的偏移与尺寸（inpaintFill 的目标矩形） */
  ox: number
  oy: number
  iw: number
  ih: number
  /** 上一帧内区解（iw*ih*4 RGBA）——warm-start 逐帧复用，运动背景平滑重收敛 */
  warm: Uint8ClampedArray
}

export function usePlayerWatermark(opts: PlayerWatermarkOptions) {
  const selecting = ref(false)

  let video: HTMLVideoElement | null = null
  let layer: HTMLDivElement | null = null
  let selector: HTMLDivElement | null = null
  let selectorDraft: HTMLDivElement | null = null
  let observer: ResizeObserver | null = null
  let inpaintLayers: InpaintLayer[] = []
  let stopLoop: (() => void) | null = null
  /** 拖拽会话：client 起点（误触判定）+ layer 内 local 起点（草稿框/归一化起点） */
  let drag: { cx: number, cy: number, lx: number, ly: number } | null = null

  /** 层盒对齐 video 盒（同父同 offsetParent，offset* 直接可用），并重画区域 */
  function layout() {
    const v = video
    if (!v || !layer) return
    applyBox(layer, v)
    if (selector) applyBox(selector, v)
    renderRegions()
  }

  function applyBox(el: HTMLElement, v: HTMLVideoElement) {
    el.style.left = `${v.offsetLeft}px`
    el.style.top = `${v.offsetTop}px`
    el.style.width = `${v.offsetWidth}px`
    el.style.height = `${v.offsetHeight}px`
  }

  /** 逐帧处理所有擦除层：drawImage 采样 → inpaintFill 擦除 → putImageData 写回 */
  function processInpaintFrame(v: HTMLVideoElement) {
    if (v.readyState < 2) return
    for (const l of inpaintLayers) {
      l.ctx.drawImage(v, l.px0, l.py0, l.bw, l.bh, 0, 0, l.bw, l.bh)
      const img = l.ctx.getImageData(0, 0, l.bw, l.bh)
      inpaintFill(img.data, l.bw, l.bh, l.ox, l.oy, l.iw, l.ih, { warm: l.warm })
      l.ctx.putImageData(img, 0, 0)
    }
  }

  /** 单个逐帧循环驱动所有擦除层；rVFC = 视频每出新帧一次、暂停自动停（Electron/Chromium 原生）。
   *  暂停期间重建的层（框选/切模式/删区域/resize）由开头的首帧同步绘制立即生效——rVFC
   *  在暂停态不会触发，没有首帧兜底的话画布会一直空白到下次播放。 */
  function startInpaintLoop(v: HTMLVideoElement) {
    stopLoop?.()
    stopLoop = null
    if (!inpaintLayers.length) return
    processInpaintFrame(v)
    const vv = v as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number
      cancelVideoFrameCallback?: (handle: number) => void
    }
    if (typeof vv.requestVideoFrameCallback === 'function') {
      let handle = 0
      const tick = () => {
        // 单帧异常吞掉不终止循环（区域数据守卫在 regionToIntrinsic 源头，此处防 canvas 运行时异常）
        try {
          processInpaintFrame(v)
        }
        catch { /* 保持上一帧结果 */ }
        handle = vv.requestVideoFrameCallback!(tick)
      }
      handle = vv.requestVideoFrameCallback(tick)
      stopLoop = () => vv.cancelVideoFrameCallback?.(handle)
    }
    else {
      // 防御兜底（Electron 恒有 rVFC）；页面隐藏时 rAF 自动节流
      let raf = 0
      const tick = () => {
        try {
          processInpaintFrame(v)
        }
        catch { /* 保持上一帧结果 */ }
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
      stopLoop = () => cancelAnimationFrame(raf)
    }
  }

  function renderRegions() {
    const v = video
    if (!v || !layer) return
    // 重建前先停旧逐帧循环、清层（模式切换/区域增删/resize 都走这里）
    stopLoop?.()
    stopLoop = null
    inpaintLayers = []
    layer.textContent = ''
    // 视频未就绪（无内在尺寸）或盒尺寸为 0（display:none 窗口期）直接留空，
    // loadedmetadata / canplay / ResizeObserver 会再触发重画
    if (!v.videoWidth || !v.videoHeight || !v.offsetWidth || !v.offsetHeight) return
    const rect = contentRect(v.videoWidth, v.videoHeight, v.offsetWidth, v.offsetHeight)
    if (!rect.width || !rect.height) return
    const regions = opts.regions()
    if (!regions.length) return

    if (opts.patchMode() === 'blur') {
      const r = blurRadiusPx(rect.height)
      for (const region of regions) {
        const box = regionToBoxPx(rect, region)
        const div = document.createElement('div')
        div.style.cssText = `position:absolute;left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px;backdrop-filter:blur(${r}px);`
        layer.appendChild(div)
      }
      return
    }

    // inpaint：每区域一个 canvas（内尺=内在 padded 区），CSS 盒=显示空间 padded 盒
    const scaleDx = rect.width / v.videoWidth
    const scaleDy = rect.height / v.videoHeight
    for (const region of regions) {
      const { sx, sy, sw, sh } = regionToIntrinsic(region, v.videoWidth, v.videoHeight)
      if (sw <= 0 || sh <= 0) continue
      const px0 = Math.max(0, sx - 1)
      const py0 = Math.max(0, sy - 1)
      const bw = Math.min(v.videoWidth - px0, sw + 1 + (sx - px0))
      const bh = Math.min(v.videoHeight - py0, sh + 1 + (sy - py0))
      if (bw <= 0 || bh <= 0) continue
      const canvas = document.createElement('canvas')
      canvas.width = bw
      canvas.height = bh
      const cctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!cctx) continue
      const box = regionToBoxPx(rect, region)
      canvas.style.cssText = `position:absolute;left:${box.x - (sx - px0) * scaleDx}px;top:${box.y - (sy - py0) * scaleDy}px;width:${bw * scaleDx}px;height:${bh * scaleDy}px;`
      layer.appendChild(canvas)
      inpaintLayers.push({ ctx: cctx, px0, py0, bw, bh, ox: sx - px0, oy: sy - py0, iw: sw, ih: sh, warm: new Uint8ClampedArray(sw * sh * 4) })
    }
    startInpaintLoop(v)
  }

  // ─── 框选模式 ───

  function startSelect() {
    const v = video
    if (!v || !layer || selecting.value) return
    if (!v.videoWidth || !v.videoHeight) {
      opts.notify?.('视频尚未就绪，等画面出来再框选')
      return
    }
    selecting.value = true
    const sel = document.createElement('div')
    sel.style.cssText = 'position:absolute;z-index:2;cursor:crosshair;'
    const draft = document.createElement('div')
    draft.style.cssText = 'position:absolute;display:none;border:1px dashed rgba(255,255,255,.9);background:rgba(0,0,0,.25);box-sizing:border-box;pointer-events:none;'
    const hint = document.createElement('div')
    hint.style.cssText = 'position:absolute;top:14px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,.72);color:#fff;font-size:12px;line-height:1;padding:6px 12px;border-radius:4px;pointer-events:none;white-space:nowrap;'
    hint.textContent = '拖拽框选水印区域，松手生效 · Esc 取消'
    sel.appendChild(draft)
    sel.appendChild(hint)
    // 加在 video-wrap 末尾 + z-index:2：压过 .dplayer-mask（z-index:1 的兄弟拦截层）
    v.parentElement?.appendChild(sel)
    selector = sel
    selectorDraft = draft
    sel.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('keydown', onEscKey)
    applyBox(sel, v)
  }

  function exitSelect() {
    if (!selecting.value) return
    selecting.value = false
    selector?.remove()
    selector = null
    selectorDraft = null
    drag = null
    window.removeEventListener('mousemove', onMouseMove)
    window.removeEventListener('mouseup', onMouseUp)
    window.removeEventListener('keydown', onEscKey)
  }

  /** 事件坐标 → layer 内 local px（经 getBoundingClientRect，页面缩放下也正确） */
  function toLocal(e: MouseEvent): { x: number, y: number } | null {
    if (!layer) return null
    const lr = layer.getBoundingClientRect()
    return { x: e.clientX - lr.left, y: e.clientY - lr.top }
  }

  /** layer 内 local px → 归一化画面坐标（黑边钳位） */
  function toNormalizedLocal(p: { x: number, y: number }): { x: number, y: number } {
    const v = video
    if (!v || !layer) return { x: 0, y: 0 }
    const rect = contentRect(v.videoWidth, v.videoHeight, layer.clientWidth, layer.clientHeight)
    return pointToNormalized(rect, p.x, p.y)
  }

  function onMouseDown(e: MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    const local = toLocal(e)
    if (!local) return
    drag = { cx: e.clientX, cy: e.clientY, lx: local.x, ly: local.y }
  }

  function onMouseMove(e: MouseEvent) {
    if (!drag || !selectorDraft) return
    const local = toLocal(e)
    if (!local) return
    const x = Math.min(drag.lx, local.x)
    const y = Math.min(drag.ly, local.y)
    const w = Math.abs(drag.lx - local.x)
    const h = Math.abs(drag.ly - local.y)
    selectorDraft.style.display = 'block'
    selectorDraft.style.left = `${x}px`
    selectorDraft.style.top = `${y}px`
    selectorDraft.style.width = `${w}px`
    selectorDraft.style.height = `${h}px`
  }

  function onMouseUp(e: MouseEvent) {
    if (!drag) return
    const moved = Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy)
    const start = { x: drag.lx, y: drag.ly }
    drag = null
    if (selectorDraft) selectorDraft.style.display = 'none'
    if (moved < MIN_DRAG_PX) return // 误触点击：留在框选模式
    const region = regionFromPoints(toNormalizedLocal(start), toNormalizedLocal(toLocal(e) ?? start))
    // 整段拖拽落在同一条黑边里会被钳成零面积线段，视同误触
    if (region.w <= 0 || region.h <= 0) return
    opts.setRegions([...opts.regions(), region])
    opts.notify?.('已框选水印区域（按站点记忆），截图 / GIF 同步生效')
    exitSelect()
  }

  function onEscKey(e: KeyboardEvent) {
    if (e.key === 'Escape') exitSelect()
  }

  /** 挂到当前 video 元素（每次 initPlayer 重建后都要重新调用）；重复 attach 自动换绑 */
  function attach(v: HTMLVideoElement) {
    dispose()
    video = v
    const parent = v.parentElement
    if (!parent) return
    layer = document.createElement('div')
    layer.style.cssText = 'position:absolute;pointer-events:none;'
    v.after(layer)
    v.addEventListener('loadedmetadata', layout)
    v.addEventListener('canplay', layout)
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => layout())
      observer.observe(v)
    }
    // 兜底：窗口拉伸/全屏切换即使 RO 因环境怪癖未报告，resize 事件仍触发重算
    window.addEventListener('resize', layout)
    layout()
  }

  function dispose() {
    exitSelect()
    stopLoop?.()
    stopLoop = null
    inpaintLayers = []
    observer?.disconnect()
    observer = null
    window.removeEventListener('resize', layout)
    if (video) {
      video.removeEventListener('loadedmetadata', layout)
      video.removeEventListener('canplay', layout)
    }
    layer?.remove()
    layer = null
    video = null
  }

  // store 增删区域（含换站点键切换）与处理方式切换立即重画，Player.vue 无需接线
  watch(() => opts.regions(), () => renderRegions(), { deep: true })
  watch(() => opts.patchMode(), () => renderRegions())

  return { attach, dispose, selecting, startSelect, exitSelect }
}
