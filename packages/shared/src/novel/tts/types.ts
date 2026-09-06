/**
 * 听书（TTS）引擎抽象。
 * 已实现：EdgeTtsEngine（Edge TTS 在线合成）+ WebSpeechTtsEngine（本地 Web Speech API），
 * 后续新增引擎实现同一接口即可插拔。
 */

/** 引擎可用语音 */
export interface NovelTtsVoice {
  /** 引擎内唯一 id（Web Speech 用 voice.name 作 id） */
  id: string
  name: string
  lang: string
  /** 是否为本地（离线）语音服务 */
  localService: boolean
  default: boolean
}

export interface NovelTtsEngineCallbacks {
  /** 一段文本朗读完毕 */
  onEnded?: () => void
  /** 朗读出错（message 为错误描述） */
  onError?: (message: string) => void
  /** 语音列表异步刷新完成（如 Web Speech 的 voiceschanged） */
  onVoicesChanged?: () => void
}

export interface NovelTtsEngine {
  /** 可用语音列表（可能异步加载，配合 onVoicesChanged 使用） */
  getVoices(): NovelTtsVoice[]
  /** 选择语音；id 为空串则用引擎默认 */
  setVoice(id: string): void
  /** 语速 0.1 ~ 10（Web Speech 范围），引擎负责限制 */
  setRate(rate: number): void
  /** 朗读一段文本（引擎内部取消上一段） */
  speak(text: string): void
  /**
   * 预取一段文本（可选实现）：当前段播放期间后台合成下一段，
   * speak() 到这段时直接命中缓存，消除段间「等连接+合成」的停顿。
   */
  prefetch?(text: string): void
  pause(): void
  resume(): void
  stop(): void
  destroy(): void
}
