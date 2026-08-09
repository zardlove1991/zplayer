import type { NovelTtsEngine, NovelTtsEngineCallbacks, NovelTtsVoice } from './types'

/**
 * Web Speech API（speechSynthesis）实现，桌面端第一版引擎。
 *
 * 已知坑（实现中已处理）：
 * - getVoices() 首次调用可能为空，必须监听 voiceschanged 事件
 * - cancel() 会触发被取消 utterance 的 onend/onerror，用代数计数（gen）屏蔽
 * - Chromium 有 cancel() 后立刻 speak() 偶发静默失败的 bug，延迟 50ms 再 speak
 * - 长文本一次 speak 容易踩 Chrome 自动暂停 bug，调用方按段落逐段 speak
 */
export class WebSpeechTtsEngine implements NovelTtsEngine {
  private synth: SpeechSynthesis | null = null
  private rawVoices: SpeechSynthesisVoice[] = []
  private voices: NovelTtsVoice[] = []
  private selectedVoice: SpeechSynthesisVoice | null = null
  private rate = 1
  private gen = 0
  private callbacks: NovelTtsEngineCallbacks
  private onVoicesChanged: () => void

  constructor(callbacks: NovelTtsEngineCallbacks = {}) {
    this.callbacks = callbacks
    this.onVoicesChanged = () => this.refreshVoices()
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    this.synth = window.speechSynthesis
    this.refreshVoices(false)
    window.speechSynthesis.addEventListener('voiceschanged', this.onVoicesChanged)
  }

  private refreshVoices(notify = true): void {
    if (!this.synth) return
    this.rawVoices = this.synth.getVoices()
    this.voices = this.rawVoices.map(v => ({
      id: v.name,
      name: v.name,
      lang: v.lang,
      localService: v.localService,
      default: v.default,
    }))
    if (notify) this.callbacks.onVoicesChanged?.()
  }

  getVoices(): NovelTtsVoice[] {
    return this.voices
  }

  setVoice(id: string): void {
    this.selectedVoice = this.rawVoices.find(v => v.name === id) || null
  }

  setRate(rate: number): void {
    this.rate = Math.max(0.1, Math.min(10, rate))
  }

  speak(text: string): void {
    if (!this.synth || !text) return
    const myGen = ++this.gen
    this.synth.cancel()

    const u = new SpeechSynthesisUtterance(text)
    u.lang = this.selectedVoice?.lang || 'zh-CN'
    if (this.selectedVoice) u.voice = this.selectedVoice
    u.rate = this.rate
    u.onend = () => {
      if (myGen === this.gen) this.callbacks.onEnded?.()
    }
    u.onerror = (e) => {
      if (myGen !== this.gen) return
      if (e.error === 'canceled' || e.error === 'interrupted') return
      this.callbacks.onError?.(e.error || 'unknown')
    }

    // Chromium: cancel 后立刻 speak 偶发不发声
    setTimeout(() => {
      if (myGen === this.gen) this.synth?.speak(u)
    }, 50)
  }

  pause(): void {
    this.synth?.pause()
  }

  resume(): void {
    this.synth?.resume()
  }

  stop(): void {
    this.gen++
    this.synth?.cancel()
  }

  destroy(): void {
    this.gen++
    if (this.synth) {
      this.synth.cancel()
      this.synth.removeEventListener('voiceschanged', this.onVoicesChanged)
    }
  }
}
