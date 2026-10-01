/**
 * 听书（TTS）composable —— 桌面端 + 移动端共用。
 *
 * 引擎：共享包里的 EdgeTtsEngine（Edge TTS 在线合成，默认）+ WebSpeechTtsEngine（Web Speech API 本地合成）。
 * 状态机：逐段朗读 → onEnded 推进下一段 → 本章读完回调 onChapterEnd（页面负责翻章并再次 play()）。
 * 进度：段落索引持久化到 novel-history.chapterProgressMap[chapterId].ttsParagraphIndex，
 *       与阅读滚动进度（scrollTop）隔离；语速/语音/引擎持久化到 novel-setting。
 *
 * 架构（v2，全局媒体条支持）：
 *  - createNovelTtsController(options)：可替换上下文的控制器。上下文（content / getProgressKey /
 *    onChapterEnd / meta / getReaderRoute）可随时 setContext 替换，用于把听书状态提升到全局。
 *  - useNovelTts(options)：页面级便捷封装 = createNovelTtsController + 组件卸载时销毁引擎
 *    （移动端阅读器仍用页面级实例）。
 *  - useNovelTtsGlobal()：桌面端全局单例。阅读器开启听书时 setContext 注册，离开页面不销毁，
 *    听书可跨页面继续；底部媒体条通过它展示/控制听书。
 */
import { ref, shallowRef, computed, watch, onUnmounted, effectScope, type Ref } from 'vue'
import {
  EdgeTtsEngine, WebSpeechTtsEngine, splitParagraphs, inferSpeakerGenders,
  type NovelTtsEngine, type NovelTtsVoice,
} from '../tts'
import type { SpeakerKind } from '../tts/types'
import type { NovelTtsEngineName } from '../stores/novel-setting'
import { useNovelHistoryStore } from '../stores/novel-history'
import { useNovelSettingStore } from '../stores/novel-setting'

export interface UseNovelTtsOptions {
  /** 章节正文（ref，直接传 reader.content）*/
  content: Ref<string>
  /** 当前进度 key（chapterId 变化时用于保存/恢复听书位置）*/
  getProgressKey: () => { site: string, bookId: string, chapterId: string } | null
  /** 本章朗读完毕回调（页面负责翻章并再次 play）*/
  onChapterEnd: () => void | Promise<void>
  /** 引擎出错回调（网络失败/本地语音不可用等）；页面用于提示用户，失败后 composable 会自动停止*/
  onError?: (msg: string) => void
}

/** 全局媒体条所需的阅读器上下文（在 UseNovelTtsOptions 之上附加展示/跳转信息）*/
export interface NovelTtsReaderContext extends UseNovelTtsOptions {
  /** 底部媒体条展示用：书名 / 章节标题（动态取值，避免章节变化后过期）*/
  getMeta?: () => { bookTitle?: string, chapterTitle?: string } | null
  /** 底部媒体条点击跳回阅读页；无阅读器时返回 null*/
  getReaderRoute?: () => { site: string, bookId: string, chapterId: string } | null
}

export interface NovelTtsController {
  voices: Ref<NovelTtsVoice[]>
  voiceId: Ref<string>
  setVoice: (id: string) => void
  rate: Ref<number>
  setRate: (r: number) => void
  isPlaying: Ref<boolean>
  isPaused: Ref<boolean>
  currentParagraph: Ref<number>
  totalParagraphs: Ref<number>
  play: () => void
  playFrom: (index: number) => void
  pause: () => void
  toggle: () => void
  stop: () => void
  engineName: Ref<NovelTtsEngineName>
  switchEngine: (name: NovelTtsEngineName) => void
  /** 开关分声听书（多角色音色；仅 Edge 引擎生效，本地引擎自动忽略） */
  setMultiVoice: (enabled: boolean) => void
  /** 设置分声档位音色（男/女/童） */
  setSpeakerVoice: (kind: SpeakerKind, voiceId: string) => void
  /** 指定角色音色（手动映射，优先于自动学习）；kind 传 null 移除 */
  setSpeakerOverride: (name: string, kind: SpeakerKind | null) => void
  /** 替换上下文（换书/换阅读器实例时调用）；不打断正在播放的引擎*/
  setContext: (ctx: NovelTtsReaderContext) => void
  /** 当前上下文（meta / 跳转路由等）*/
  context: Ref<NovelTtsReaderContext | null>
  /** 是否处于听书活跃态（播放或暂停），驱动底部媒体条切到听书模式*/
  isActive: Ref<boolean>
  /** 是否有可续播的听书会话（播放过一次即为 true，stop 后仍可续播；close 后为 false）*/
  hasSession: Ref<boolean>
  /** 关闭听书会话：停止播放并清除会话，底部媒体条随之隐藏*/
  close: () => void
  /** 销毁引擎（页面级 useNovelTts 在卸载时调用；全局单例不调用）*/
  destroy: () => void
}

export function createNovelTtsController(initial: UseNovelTtsOptions): NovelTtsController {
  const historyStore = useNovelHistoryStore()
  const settingStore = useNovelSettingStore()

  let current: NovelTtsReaderContext = { ...initial }
  const context = shallowRef<NovelTtsReaderContext | null>(null)

  const isPlaying = ref(false)
  const isPaused = ref(false)
  const currentParagraph = ref(-1)
  const sessionActive = ref(false)
  const rate = ref(settingStore.ttsRate || 1)
  const voices = ref<NovelTtsVoice[]>([])
  const voiceId = ref(settingStore.ttsVoiceId || '')

  const totalParagraphs = computed(() => splitParagraphs(current.content.value).length)

  // 暂停期间修改语速/语音时置位：恢复播放时用新设置重读当前段，
  // 否则 resume 会继续用旧语速/语音，直到下一段才生效。
  let settingsDirty = false

  // —— 内部函数统一声明在 engine 之前 ——
  // 注意：WebSpeechTtsEngine 构造函数不会同步回调 onVoicesChanged/onEnded/onError，
  // 所有回调只会在 engine 赋值完成后的异步事件中触发。
  function refreshVoices() {
    voices.value = engine.getVoices()
    if (voiceId.value && voices.value.some(v => v.id === voiceId.value)) {
      engine.setVoice(voiceId.value)
      return
    }
    // 无持久化选择或已失效：优先中文语音，否则用引擎默认
    const zh = voices.value.find(v => v.lang.toLowerCase().startsWith('zh'))
    const chosen = zh || voices.value[0]
    if (chosen) {
      voiceId.value = chosen.id
      settingStore.ttsVoiceId = chosen.id
      engine.setVoice(chosen.id)
    }
  }

  function saveProgress() {
    const key = current.getProgressKey()
    if (!key || currentParagraph.value < 0) return
    historyStore.saveTtsParagraph(key.site, key.bookId, key.chapterId, currentParagraph.value)
  }

  function speakFrom(index: number) {
    const list = splitParagraphs(current.content.value)
    if (!list.length) return
    const i = Math.max(0, Math.min(index, list.length - 1))
    currentParagraph.value = i
    isPaused.value = false
    isPlaying.value = true
    sessionActive.value = true
    settingsDirty = false
    engine.setRate(rate.value)
    engine.speak(list[i])
    // 段间停顿优化：播放本段的同时后台合成下两段（深度 2 对抗高 RTT 网络），读完后无缝衔接
    engine.prefetch?.(list[i + 1] ?? '')
    engine.prefetch?.(list[i + 2] ?? '')
    saveProgress()
  }

  function handleUtteranceEnded() {
    const list = splitParagraphs(current.content.value)
    const next = currentParagraph.value + 1
    if (next < list.length) {
      currentParagraph.value = next
      engine.speak(list[next])
      engine.prefetch?.(list[next + 1] ?? '')
      engine.prefetch?.(list[next + 2] ?? '')
      saveProgress()
    }
    else {
      // 本章读完：先把进度落到最后一段再清空，重开书点"继续"时会立即触发翻章，
      // 而不是回退到倒数第二段重读一遍。
      if (currentParagraph.value >= 0) {
        currentParagraph.value = list.length - 1
        saveProgress()
      }
      isPlaying.value = false
      isPaused.value = false
      currentParagraph.value = -1
      // onChapterEnd 可能返回 Promise（页面翻章是 async）：吞掉 rejection 防 unhandled rejection
      void Promise.resolve(current.onChapterEnd()).catch((err) => {
        console.warn('[tts] 章节结束回调失败:', err)
      })
    }
  }

  function play() {
    const list = splitParagraphs(current.content.value)
    if (!list.length) return
    if (isPaused.value) {
      isPaused.value = false
      if (settingsDirty && currentParagraph.value >= 0 && currentParagraph.value < list.length) {
        settingsDirty = false
        engine.speak(list[currentParagraph.value])
        return
      }
      engine.resume()
      return
    }
    let start = currentParagraph.value
    if (start < 0) {
      const key = current.getProgressKey()
      const saved = key ? historyStore.getTtsParagraph(key.site, key.bookId, key.chapterId) : -1
      start = saved >= 0 && saved < list.length ? saved : 0
    }
    speakFrom(start)
  }

  function playFrom(index: number) {
    if (index < 0) return
    speakFrom(index)
  }

  function pause() {
    if (!isPlaying.value) return
    engine.pause()
    isPaused.value = true
  }

  function toggle() {
    if (isPaused.value) { play(); return }
    if (isPlaying.value) { pause(); return }
    play()
  }

  function stop() {
    engine.stop()
    isPlaying.value = false
    isPaused.value = false
    currentParagraph.value = -1
    settingsDirty = false
  }

  function restartCurrent() {
    if (!isPlaying.value || isPaused.value || currentParagraph.value < 0) return
    const list = splitParagraphs(current.content.value)
    if (currentParagraph.value < list.length) {
      engine.speak(list[currentParagraph.value])
    }
  }

  function setRate(r: number) {
    rate.value = r
    settingStore.ttsRate = r
    engine.setRate(r)
    if (isPaused.value) {
      settingsDirty = true
      return
    }
    restartCurrent()
  }

  function setVoice(id: string) {
    voiceId.value = id
    settingStore.ttsVoiceId = id
    engine.setVoice(id)
    if (isPaused.value) {
      settingsDirty = true
      return
    }
    restartCurrent()
  }

  // ── 分声听书（多角色音色）：方案整体下发引擎，变更即重读当前段（暂停期记脏位）──

  /** 章节自动性别学习结果（名字→档位）；手动指定（store.ttsSpeakerOverrides）优先于它 */
  const learnedGenders = ref<Record<string, SpeakerKind>>({})

  function relearnGenders() {
    learnedGenders.value = inferSpeakerGenders(current.content.value)
    const learned = learnedGenders.value
    if (settingStore.ttsMultiVoice && Object.keys(learned).length) {
      const label = (k: SpeakerKind) => (k === 'male' ? '男' : k === 'female' ? '女' : '童')
      console.log(`[tts] 本章角色性别: ${Object.entries(learned).map(([n, k]) => `${n}=${label(k)}`).join('、')}`)
    }
    syncSpeakerPlan()
  }

  function syncSpeakerPlan() {
    engine.setSpeakerPlan?.({
      enabled: settingStore.ttsMultiVoice,
      maleVoice: settingStore.ttsVoiceMale,
      femaleVoice: settingStore.ttsVoiceFemale,
      childVoice: settingStore.ttsVoiceChild,
      // 手动指定：窗口子串匹配（用户敲的是真名）；自动学习：只用于 unknown 档
      // 角色名匹配——合流会让「身着」类误学常用词劫持整段音色
      overrides: { ...(settingStore.ttsSpeakerOverrides ?? {}) },
      learned: { ...learnedGenders.value },
    })
  }

  function applySettingsAndRestart() {
    if (isPaused.value) {
      settingsDirty = true
      return
    }
    restartCurrent()
  }

  function setMultiVoice(enabled: boolean) {
    settingStore.ttsMultiVoice = enabled
    syncSpeakerPlan()
    applySettingsAndRestart()
  }

  function setSpeakerVoice(kind: SpeakerKind, voiceId: string) {
    if (kind === 'male') settingStore.ttsVoiceMale = voiceId
    else if (kind === 'female') settingStore.ttsVoiceFemale = voiceId
    else settingStore.ttsVoiceChild = voiceId
    syncSpeakerPlan()
    applySettingsAndRestart()
  }

  function setSpeakerOverride(name: string, kind: SpeakerKind | null) {
    const trimmed = name.trim()
    if (!trimmed) return
    const map = { ...(settingStore.ttsSpeakerOverrides ?? {}) }
    if (kind) map[trimmed] = kind
    else delete map[trimmed]
    settingStore.ttsSpeakerOverrides = map
    syncSpeakerPlan()
    applySettingsAndRestart()
  }

  // 正文整体替换（换章/换源/书架跳转）时：若正在听，自动从新正文开头继续；
  // 分页懒加载（新内容以旧文开头）不打断当前朗读。
  let lastContent = current.content.value
  watch(() => current.content.value, (newContent) => {
    // 清空重排（mobile 先置 '' 再 nextTick 还原）时保留 lastContent；
    // 还原同内容时 newContent === old 成立，不打断朗读。
    if (!newContent) return
    const old = lastContent
    const isAppend = old && newContent.startsWith(old) && newContent.length > old.length
    lastContent = newContent
    // 内容未变（如重排/重渲染时先清空再还原）不打断朗读
    if (isAppend || newContent === old) return
    // 换章/换书：重学本章角色性别（下次合成生效；不打断正在播的当前段）
    relearnGenders()
    if (isPlaying.value) {
      currentParagraph.value = -1
      speakFrom(0)
    }
  })

  const engineName = computed<NovelTtsEngineName>(() => settingStore.ttsEngine)

  function createEngine(): NovelTtsEngine {
    if (settingStore.ttsEngine === 'edge') {
      return new EdgeTtsEngine({
        onEnded: handleUtteranceEnded,
        onError: (msg) => {
          console.warn('[tts] 引擎错误:', msg)
          // Edge 在线合成受网络/地区/限流影响，失败时提示可切本地语音兜底
          current.onError?.(msg + '（可在听书条切换本地语音）')
          stop()
        },
      })
    }
    return new WebSpeechTtsEngine({
      onEnded: handleUtteranceEnded,
      onError: (msg) => {
        console.warn('[tts] 引擎错误:', msg)
        current.onError?.(msg)
        stop()
      },
      onVoicesChanged: refreshVoices,
    })
  }

  let engine: NovelTtsEngine = createEngine()

  /**
   * 切换引擎：先停旧引擎，再销毁并重建；若正在听书则从已保存进度自动续播。
   * 语音列表按新引擎刷新（Edge 静态 / Web Speech 异步 voiceschanged）。
   */
  function switchEngine(name: NovelTtsEngineName) {
    if (settingStore.ttsEngine === name) return
    const active = isPlaying.value || isPaused.value
    stop()
    engine.destroy()
    settingStore.ttsEngine = name
    engine = createEngine()
    syncSpeakerPlan()
    refreshVoices()
    if (active) play()
  }

  function setContext(ctx: NovelTtsReaderContext) {
    current = { ...ctx }
    context.value = { ...ctx }
    // 换上下文时若正在播放，lastContent 同步为当前文本，避免误判 append/相同内容
    lastContent = current.content.value
    // 新书/新阅读器：重学本章角色性别
    relearnGenders()
  }

  function close() {
    stop()
    sessionActive.value = false
    context.value = null
  }

  function destroy() {
    // 页面级实例卸载时：先停播放状态再销毁引擎，避免状态残留
    stop()
    engine.destroy()
  }

  refreshVoices()
  syncSpeakerPlan()

  const isActive = computed(() => isPlaying.value || isPaused.value)
  const hasSession = computed(() => sessionActive.value)

  return {
    voices, voiceId, setVoice,
    rate, setRate,
    setMultiVoice, setSpeakerVoice, setSpeakerOverride,
    isPlaying, isPaused, currentParagraph, totalParagraphs,
    play, playFrom, pause, toggle, stop,
    engineName, switchEngine,
    setContext, context, isActive, hasSession, close,
    destroy,
  }
}

/**
 * 页面级听书：组件卸载时销毁引擎（移动端阅读器行为不变）。
 */
export function useNovelTts(options: UseNovelTtsOptions): NovelTtsController {
  const controller = createNovelTtsController(options)
  onUnmounted(() => controller.destroy())
  return controller
}

let globalTts: NovelTtsController | null = null

/**
 * 全局听书单例（桌面端）：阅读器开启听书时 setContext 注册；
 * 离开页面不销毁，听书可跨页面继续，底部媒体条据此切换听书模式。
 */
export function useNovelTtsGlobal(): NovelTtsController {
  if (!globalTts) {
    // 独立 effectScope：内部 watch 不绑定首个调用组件（如 v-if 卸载的 FooterPlayer），
    // 全局单例生命周期 = 应用生命周期
    const scope = effectScope(true)
    // scope.run 同步执行并返回回调结果；?? null 兜底 undefined 分支
    globalTts = scope.run(() => createNovelTtsController({
      content: ref(''),
      getProgressKey: () => null,
      onChapterEnd: () => {},
    })) ?? null
  }
  return globalTts as NovelTtsController
}
