/**
 * 听书（TTS）composable —— 桌面端 + 移动端共用。
 *
 * 引擎：共享包里的 EdgeTtsEngine（Edge TTS 在线合成，默认）+ WebSpeechTtsEngine（Web Speech API 本地合成）。
 * 编排：novel-tts-reducer.ts 纯状态机（reduce(state, event) → { state, commands }），
 *       本文件只是薄绑定层——store 在这里取（保持 setup 上下文正确）、引擎在这里造、
 *       reducer 产出的 commands 在这里执行；段落游标/播放态/settingsDirty/章末挂起等
 *       编排决策全部在 reducer，本文件不含 if(isPlaying) 类业务分支。
 * 章末续播策略（2026-10-02 统一）：章末调页面注入的 goNextChapter()，resolve true 才续播；
 *       false / reject / 抛错一律停止听书（桌面旧「失败也续播」语义废除）。
 * 进度：段落索引持久化到 novel-history.chapterProgressMap[chapterId].ttsParagraphIndex，
 *       与阅读滚动进度（scrollTop）隔离；语速/语音/引擎持久化到 novel-setting。
 *
 * 架构（v3，全局媒体条支持）：
 *  - createNovelTtsController(options)：可替换上下文的控制器。上下文（content / getProgressKey /
 *    goNextChapter / meta / getReaderRoute）可随时 setContext 替换，用于把听书状态提升到全局。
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
import {
  createTtsControllerState, reduceTts,
  type TtsControllerCommand, type TtsControllerEvent, type TtsControllerState,
} from './novel-tts-reducer'

export interface UseNovelTtsOptions {
  /** 章节正文（ref，直接传 reader.content）*/
  content: Ref<string>
  /** 当前进度 key（chapterId 变化时用于保存/恢复听书位置）*/
  getProgressKey: () => { site: string, bookId: string, chapterId: string } | null
  /** 章末加载下一章（页面只负责「怎么加载」）：resolve true 才续播；false/reject/抛错一律停止听书 */
  goNextChapter: () => boolean | Promise<boolean>
  /** 引擎出错回调（网络失败/本地语音不可用等）；失败后控制器自动停止*/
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
  /** 用户主动翻章/换源包装：先停听书，加载成功（resolve true）且刚才在听才续播；失败不续播 */
  navigateChapter: (fn: () => boolean | Promise<boolean>) => Promise<void>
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

/** 引擎可选能力补默认 no-op：消掉编排路径上的可选链，不改 tts/ 引擎内部实现 */
type FullNovelTtsEngine = NovelTtsEngine & Required<Pick<NovelTtsEngine, 'prefetch' | 'setSpeakerPlan'>>

function withEngineDefaults(engine: NovelTtsEngine): FullNovelTtsEngine {
  const e = engine as FullNovelTtsEngine
  if (!e.prefetch) e.prefetch = () => {}
  if (!e.setSpeakerPlan) e.setSpeakerPlan = () => {}
  return e
}

export function createNovelTtsController(initial: UseNovelTtsOptions): NovelTtsController {
  const historyStore = useNovelHistoryStore()
  const settingStore = useNovelSettingStore()

  let current: NovelTtsReaderContext = { ...initial }
  const context = shallowRef<NovelTtsReaderContext | null>(null)

  // —— reducer 状态 = 唯一事实源；对外 ref 只是响应式镜像 ——
  let state: TtsControllerState = createTtsControllerState({ content: current.content.value })
  const isPlaying = ref(false)
  const isPaused = ref(false)
  const currentParagraph = ref(-1)
  const sessionActive = ref(false)

  function syncState() {
    isPlaying.value = state.isPlaying
    isPaused.value = state.isPaused
    currentParagraph.value = state.paragraphIndex
    sessionActive.value = state.sessionActive
  }

  const rate = ref(settingStore.ttsRate || 1)
  const voices = ref<NovelTtsVoice[]>([])
  const voiceId = ref(settingStore.ttsVoiceId || '')

  const totalParagraphs = computed(() => splitParagraphs(current.content.value).length)

  // —— 引擎（构建/销毁留在绑定层；编排不感知实例）——

  let engine: FullNovelTtsEngine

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

  // ── 分声听书（多角色音色）：方案整体下发引擎，变更即重读当前段（暂停期记脏位）──

  /** 章节自动性别学习结果（名字→档位）；手动指定（store.ttsSpeakerOverrides）优先于它 */
  const learnedGenders = ref<Record<string, SpeakerKind>>({})

  function syncSpeakerPlan() {
    engine.setSpeakerPlan({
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

  function relearnGenders() {
    learnedGenders.value = inferSpeakerGenders(current.content.value)
    const learned = learnedGenders.value
    if (settingStore.ttsMultiVoice && Object.keys(learned).length) {
      const label = (k: SpeakerKind) => (k === 'male' ? '男' : k === 'female' ? '女' : '童')
      console.log(`[tts] 本章角色性别: ${Object.entries(learned).map(([n, k]) => `${n}=${label(k)}`).join('、')}`)
    }
    syncSpeakerPlan()
  }

  function buildEngine(): FullNovelTtsEngine {
    // 注意：WebSpeechTtsEngine 构造函数不会同步回调 onVoicesChanged/onEnded/onError，
    // 所有回调只会在 engine 赋值完成后的异步事件中触发。
    if (settingStore.ttsEngine === 'edge') {
      return withEngineDefaults(new EdgeTtsEngine({
        onEnded: () => dispatch({ type: 'utteranceEnded', total: totalParagraphs.value }),
        onError: (msg) => {
          console.warn('[tts] 引擎错误:', msg)
          // Edge 在线合成受网络/地区/限流影响，失败时提示可切本地语音兜底
          dispatch({ type: 'utteranceFailed', message: `${msg}（可在听书条切换本地语音）` })
        },
      }))
    }
    return withEngineDefaults(new WebSpeechTtsEngine({
      onEnded: () => dispatch({ type: 'utteranceEnded', total: totalParagraphs.value }),
      onError: (msg) => {
        console.warn('[tts] 引擎错误:', msg)
        dispatch({ type: 'utteranceFailed', message: msg })
      },
      onVoicesChanged: refreshVoices,
    }))
  }

  // —— 事件入 → reducer → 命令出 → 执行（绑定层唯一编排通道）——

  function dispatch(event: TtsControllerEvent) {
    const transition = reduceTts(state, event)
    state = transition.state
    syncState()
    execute(transition.commands)
  }

  function execute(commands: TtsControllerCommand[]) {
    for (const cmd of commands) {
      switch (cmd.type) {
        case 'speak': {
          const list = splitParagraphs(current.content.value)
          if (cmd.index < 0 || cmd.index >= list.length) break
          if (cmd.syncRate) engine.setRate(rate.value)
          engine.speak(list[cmd.index])
          break
        }
        case 'prefetch': {
          const list = splitParagraphs(current.content.value)
          engine.prefetch(list[cmd.index] ?? '')
          break
        }
        case 'pause':
          engine.pause()
          break
        case 'resume':
          engine.resume()
          break
        case 'stop':
          engine.stop()
          break
        case 'saveProgress':
          saveProgress(cmd.index)
          break
        case 'advanceChapter':
          runChapterAdvance()
          break
        case 'play':
          play()
          break
        case 'syncRate':
          engine.setRate(rate.value)
          break
        case 'syncVoice':
          engine.setVoice(cmd.voiceId)
          break
        case 'syncSpeakerPlan':
          syncSpeakerPlan()
          break
        case 'relearnGenders':
          relearnGenders()
          break
        case 'refreshVoices':
          refreshVoices()
          break
        case 'recreateEngine':
          recreateEngine(cmd.name)
          break
        case 'destroyEngine':
          engine.destroy()
          break
        case 'notifyError':
          current.onError?.(cmd.message)
          break
      }
    }
  }

  function saveProgress(index: number) {
    const key = current.getProgressKey()
    if (!key || index < 0) return
    historyStore.saveTtsParagraph(key.site, key.bookId, key.chapterId, index)
  }

  function resolveSavedIndex(): number {
    const key = current.getProgressKey()
    return key ? historyStore.getTtsParagraph(key.site, key.bookId, key.chapterId) : -1
  }

  /**
   * 章末自动翻章：调页面注入的 goNextChapter（页面只负责「怎么加载」），
   * resolve true → 按新章保存进度续播；false / reject / 抛错 → 停止听书（失败不续播）。
   */
  function runChapterAdvance() {
    void Promise.resolve()
      .then(() => current.goNextChapter())
      .then((ok) => {
        dispatch({ type: 'chapterAdvanced', ok: !!ok, total: totalParagraphs.value, savedIndex: resolveSavedIndex() })
      })
      .catch((err) => {
        console.warn('[tts] 章节结束回调失败:', err)
        dispatch({ type: 'chapterAdvanced', ok: false, total: totalParagraphs.value, savedIndex: -1 })
      })
  }

  function recreateEngine(name: NovelTtsEngineName) {
    engine.destroy()
    settingStore.ttsEngine = name
    engine = buildEngine()
  }

  // —— 对外方法：全部 = 组装事件 + dispatch ——
  // 注意：对外字段与方法签名与收编前保持一致，两端页面调用方式不变。

  function play() {
    dispatch({ type: 'playRequested', total: totalParagraphs.value, savedIndex: resolveSavedIndex() })
  }

  function playFrom(index: number) {
    dispatch({ type: 'playFromRequested', index, total: totalParagraphs.value })
  }

  function pause() {
    dispatch({ type: 'pauseRequested' })
  }

  function toggle() {
    if (isPaused.value) { play(); return }
    if (isPlaying.value) { pause(); return }
    play()
  }

  function stop() {
    dispatch({ type: 'stopRequested' })
  }

  function setRate(r: number) {
    rate.value = r
    settingStore.ttsRate = r
    dispatch({ type: 'rateChanged', total: totalParagraphs.value })
  }

  function setVoice(id: string) {
    voiceId.value = id
    settingStore.ttsVoiceId = id
    dispatch({ type: 'voiceChanged', voiceId: id, total: totalParagraphs.value })
  }

  function setMultiVoice(enabled: boolean) {
    settingStore.ttsMultiVoice = enabled
    dispatch({ type: 'speakerPlanChanged', total: totalParagraphs.value })
  }

  function setSpeakerVoice(kind: SpeakerKind, id: string) {
    if (kind === 'male') settingStore.ttsVoiceMale = id
    else if (kind === 'female') settingStore.ttsVoiceFemale = id
    else settingStore.ttsVoiceChild = id
    dispatch({ type: 'speakerPlanChanged', total: totalParagraphs.value })
  }

  function setSpeakerOverride(name: string, kind: SpeakerKind | null) {
    const trimmed = name.trim()
    if (!trimmed) return
    const map = { ...(settingStore.ttsSpeakerOverrides ?? {}) }
    if (kind) map[trimmed] = kind
    else delete map[trimmed]
    settingStore.ttsSpeakerOverrides = map
    dispatch({ type: 'speakerPlanChanged', total: totalParagraphs.value })
  }

  /**
   * 用户主动翻章/换源（上一章/下一章/目录跳转/换源）：先停听书，
   * 加载成功且刚才在听才续播；失败（false / reject / 抛错）不续播。
   * —— 统一两端翻章续播策略：桌面旧「失败也续播」语义废除（2026-10-02）。
   */
  async function navigateChapter(fn: () => boolean | Promise<boolean>) {
    const wasActive = state.isPlaying || state.isPaused
    if (wasActive) dispatch({ type: 'stopRequested' })
    let ok = false
    try {
      ok = await fn()
    }
    catch {
      // 页面内部已提示；这里防未捕获 rejection
    }
    if (wasActive && ok) play()
  }

  function switchEngine(name: NovelTtsEngineName) {
    if (settingStore.ttsEngine === name) return
    dispatch({ type: 'engineSwitchRequested', name })
  }

  function setContext(ctx: NovelTtsReaderContext) {
    current = { ...ctx }
    context.value = { ...ctx }
    // 换上下文只同步正文快照 + 重学性别，不打断正在播放的引擎
    dispatch({ type: 'contextChanged', content: current.content.value })
  }

  function close() {
    dispatch({ type: 'closeRequested' })
    context.value = null
  }

  function destroy() {
    // 页面级实例卸载时：先停播放状态再销毁引擎，避免状态残留
    dispatch({ type: 'destroyRequested' })
  }

  engine = buildEngine()

  // 正文整体替换（换章/换源/书架跳转）vs 分页懒加载追加的判定在 reducer（lastContent 快照）
  watch(() => current.content.value, (newContent) => {
    dispatch({ type: 'contentChanged', content: newContent, total: totalParagraphs.value })
  })

  refreshVoices()
  syncSpeakerPlan()

  const engineName = computed<NovelTtsEngineName>(() => settingStore.ttsEngine)
  const isActive = computed(() => isPlaying.value || isPaused.value)
  const hasSession = computed(() => sessionActive.value)

  return {
    voices, voiceId, setVoice,
    rate, setRate,
    setMultiVoice, setSpeakerVoice, setSpeakerOverride,
    isPlaying, isPaused, currentParagraph, totalParagraphs,
    play, playFrom, pause, toggle, stop,
    engineName, switchEngine,
    navigateChapter,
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
      goNextChapter: () => false,
    })) ?? null
  }
  return globalTts as NovelTtsController
}
