declare module 'dplayer' {
  export interface DPlayerDanmakuItem {
    time: number
    type?: number
    color?: number
    author?: string
    text: string
  }

  export interface DPlayerApiReadOptions {
    url: string
    success: (data: DPlayerDanmakuItem[]) => void
    error?: (msg?: string) => void
  }

  export interface DPlayerApiSendData {
    token: string
    id: string
    author: string
    time: number
    text: string
    color: number
    type: number
  }

  export interface DPlayerApiSendOptions {
    url: string
    data: DPlayerApiSendData
    success: (data: unknown) => void
    error?: (msg?: string) => void
  }

  export interface DPlayerApiBackend {
    read(options: DPlayerApiReadOptions): void
    send(options: DPlayerApiSendOptions): void
  }

  export interface DPlayerDanmakuOptions {
    id?: string
    api?: string
    token?: string
    maximum?: number
    addition?: string[]
    user?: string
    speedRate?: number
    bottom?: string
  }

  export interface DPlayerVideoOptions {
    url?: string
    pic?: string
    type?: string
    customType?: Record<string, (video: HTMLVideoElement, player: DPlayer) => void>
  }

  export interface DPlayerContextmenuItem {
    text: string
    click?: (player: DPlayer) => void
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
    apiBackend?: DPlayerApiBackend
    video: DPlayerVideoOptions
    danmaku?: DPlayerDanmakuOptions
    contextmenu?: DPlayerContextmenuItem[]
    mutex?: boolean
    pluginOptions?: Record<string, unknown>
    preventClickToggle?: boolean
  }

  export default class DPlayer {
    static version: string
    video: HTMLVideoElement
    options: DPlayerOptions
    /** 元素引用集合；本工程只用 camareButton（DPlayer 源码拼写即 camare，开启 screenshot 选项后存在） */
    template: { camareButton?: HTMLDivElement }
    danmaku?: {
      draw(item: { text: string; color: number | string; type?: number; border?: string }): void
      reload(api: DPlayerDanmakuOptions): void
      seek(): void
      show(): void
      hide(): void
      clear(): void
      play(): void
      pause(): void
      speed(rate: number): void
    }

    constructor(options: DPlayerOptions)
    on(name: string, callback: (...args: unknown[]) => void): void
    off?(name: string, callback?: (...args: unknown[]) => void): void
    play(): void
    pause(): void
    seek(time: number): void
    destroy(): void
    notice(text: string, time?: number, opacity?: number, id?: string): void
    speed(rate: number): void
    switchVideo(video: DPlayerVideoOptions, danmaku?: DPlayerDanmakuOptions): void
    resize(): void
    toggle(): void
    /** 第二参数 user (是否用户触发) 由 tv 端音量调节快捷键传入;DPlayer JS 实际接受,本 .d.ts 扩展 */
    volume(value?: number, user?: boolean): number
  }
}
