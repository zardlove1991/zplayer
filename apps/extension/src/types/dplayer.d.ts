// DPlayer 1.27.1 无官方类型（dist 只有 UMD JS），桌面端同款声明从 app-core 复制裁剪：
// 只保留扩展覆盖层用到的成员，其余（弹幕 api 等）删除。
declare module 'dplayer' {
  export interface DPlayerVideoOptions {
    url?: string
    pic?: string
    type?: string
    customType?: Record<string, (video: HTMLVideoElement, player: DPlayer) => void>
  }

  export interface DPlayerOptions {
    container?: Element | null
    live?: boolean
    autoplay?: boolean
    theme?: string
    loop?: boolean
    lang?: string
    screenshot?: boolean
    hotkey?: boolean
    preload?: string
    volume?: number
    playbackSpeed?: number[]
    video: DPlayerVideoOptions
    mutex?: boolean
    preventClickToggle?: boolean
  }

  export default class DPlayer {
    static version: string
    video: HTMLVideoElement
    options: DPlayerOptions

    constructor(options: DPlayerOptions)
    on(name: string, callback: (...args: unknown[]) => void): void
    play(): void
    pause(): void
    seek(time: number): void
    destroy(): void
    notice(text: string, time?: number, opacity?: number, id?: string): void
    speed(rate: number): void
    resize(): void
    toggle(): void
    volume(value?: number, user?: boolean): number
  }
}
