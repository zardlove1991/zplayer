// apps/desktop/src/subtitle/overlay.ts
// 自管字幕渲染层（设计 §1.2 D2）：不用 DPlayer 的 subtitle 选项（构造期一次性、无运行时
// 切换 API），自绘 overlay div 挂进 .dplayer-video-wrap（全屏可见；类名运行时探测，
// 找不到降级挂容器根并提示）。渲染只依赖 video.currentTime，由 Player.vue 的
// onTimeUpdate 驱动 tick()。

import type { VttCue } from './convert'

export class SubtitleOverlay {
  private el: HTMLDivElement | null = null
  private attachedTo: HTMLElement | null = null
  private cues: VttCue[] = []
  private delayMs = 0
  private fontSize = 22
  private lastText = ''
  /** 最近一次 attach 是否全屏可见（未知=未 attach 时，消费方不要据此警告） */
  private lastFullscreenOk = true

  get fullscreenOk(): boolean {
    return this.lastFullscreenOk
  }

  /** 挂载：优先放 .dplayer-video-wrap（全屏可见），找不到降级挂容器根。返回是否全屏可用。 */
  attach(container: HTMLElement): boolean {
    this.detach()
    const host = container.querySelector('.dplayer-video-wrap') ?? container
    if (!host) return false
    const el = document.createElement('div')
    el.className = 'zplayer-subtitle-overlay'
    el.style.cssText = [
      'position: absolute',
      'left: 0',
      'right: 0',
      'bottom: 8%',
      'text-align: center',
      'pointer-events: none',
      'z-index: 5',
      'color: #fff',
      'text-shadow: 0 0 2px rgba(0,0,0,0.9), 0 1px 3px rgba(0,0,0,0.8)',
      'white-space: pre-wrap',
      'padding: 0 6%',
      'box-sizing: border-box',
      `font-size: ${this.fontSize}px`,
    ].join(';')
    host.appendChild(el)
    this.el = el
    this.attachedTo = host as HTMLElement
    // 全屏可见性：宿主在 .dplayer 根内部（Chromium 全屏元素是 .dplayer），子元素随全屏显示
    const inDplayer = !!(host as HTMLElement).closest?.('.dplayer')
    this.lastFullscreenOk = inDplayer
    return inDplayer
  }

  detach(): void {
    this.el?.remove()
    this.el = null
    this.attachedTo = null
    this.lastText = ''
  }

  get isAttached(): boolean {
    return this.el !== null
  }

  setCues(cues: VttCue[]): void {
    this.cues = cues
    this.lastText = ''
    if (this.el) this.el.textContent = ''
  }

  setDelay(ms: number): void {
    this.delayMs = ms
  }

  setFontSize(px: number): void {
    // 无条件更新字段：attach 时要带出最新偏好（未 attach 时 setFontSize 是为 attach 备忘）
    this.fontSize = px
    if (this.el) this.el.style.fontSize = `${px}px`
  }

  /** 每次视频 timeupdate 调用：t_render = t_video - delayMs/1000 */
  tick(videoTimeSec: number): void {
    if (!this.el) return
    const t = videoTimeSec - this.delayMs / 1000
    const active = this.cues.find(c => t >= c.start && t < c.end)
    const text = active?.text ?? ''
    if (text !== this.lastText) {
      this.el.textContent = text
      this.lastText = text
    }
  }
}
