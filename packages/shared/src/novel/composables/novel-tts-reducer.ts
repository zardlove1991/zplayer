/**
 * 听书控制器 reducer（纯编排状态机）—— useNovelTts.ts 的编排核心。
 *
 * 形态对齐 novel-reader-engine.ts 先例：纯函数模块、零 Vue / 零 pinia / 零引擎依赖。
 * reduce(state, event) → { state, commands }：编排决策（段落游标推进、暂停/恢复、
 * settingsDirty 脏位、章末进度钉住、lastContent append-vs-replace 检测、章末挂起）
 * 全部收敛在这里；引擎实例与 store 留在绑定层（useNovelTts.ts）执行 commands。
 *
 * 章末续播策略（2026-10-02 拍板）：章末 goNextChapter() resolve true 才继续播；
 * false / reject / 抛错一律停止听书（桌面旧「失败也续播」语义废除）。
 *
 * 命令以收编前 useNovelTts 的真实副作用为准枚举，不发明新语义：
 *   speak(index, syncRate)   朗读一段（syncRate=false 即旧 restartCurrent 语义，不重设语速）
 *   prefetch(index)          预取下一段（越界由绑定层落空串，与旧行为一致）
 *   pause / resume / stop    引擎暂停/恢复/停止
 *   saveProgress(index)      按当前进度 key 落库段落游标（章末钉住时机由 reducer 决定）
 *   advanceChapter           调页面注入的 goNextChapter，结果回灌 chapterAdvanced 事件
 *   play                     重新走 playRequested（引擎切换后按保存进度续播）
 *   syncRate / syncVoice / syncSpeakerPlan   设置下发引擎
 *   relearnGenders           重学本章角色性别（换章/换上下文）
 *   refreshVoices            刷新语音列表（初始化/引擎切换/Web Speech voiceschanged）
 *   recreateEngine(name)     销毁并按新引擎名重建（引擎切换）
 *   destroyEngine            销毁引擎
 *   notifyError(msg)         页面错误提示
 */

import type { NovelTtsEngineName } from '../stores/novel-setting'

// ─── State ──────────────────────────────────────────────────

export interface TtsControllerState {
  /** 当前朗读段索引；-1 = 未在朗读 */
  paragraphIndex: number
  isPlaying: boolean
  isPaused: boolean
  /** 听书会话活跃（播放过一次即为 true；stop 不清、close 后 false） */
  sessionActive: boolean
  /** 暂停期间改过语速/语音/分声方案：恢复时用新设置重读当前段 */
  settingsDirty: boolean
  /** 上一份正文快照：append（分页懒加载，不打断）vs replace（换章，从 0 重读）检测 */
  lastContent: string
  /** 章末挂起：advanceChapter 已发出，等 chapterAdvanced(bool) 裁决；期间用户操作可越权取消 */
  awaitingChapterAdvance: boolean
}

export function createTtsControllerState(initial?: { content?: string }): TtsControllerState {
  return {
    paragraphIndex: -1,
    isPlaying: false,
    isPaused: false,
    sessionActive: false,
    settingsDirty: false,
    lastContent: initial?.content ?? '',
    awaitingChapterAdvance: false,
  }
}

// ─── Events ─────────────────────────────────────────────────

export type TtsControllerEvent =
  | { type: 'playRequested', total: number, savedIndex: number }
  | { type: 'playFromRequested', index: number, total: number }
  | { type: 'resumeRequested', total: number }
  | { type: 'pauseRequested' }
  | { type: 'stopRequested' }
  | { type: 'utteranceEnded', total: number }
  | { type: 'utteranceFailed', message: string }
  | { type: 'rateChanged', total: number }
  | { type: 'voiceChanged', voiceId: string, total: number }
  | { type: 'speakerPlanChanged', total: number }
  | { type: 'contentChanged', content: string, total: number }
  | { type: 'contextChanged', content: string }
  | { type: 'chapterAdvanced', ok: boolean, total: number, savedIndex: number }
  | { type: 'engineSwitchRequested', name: NovelTtsEngineName }
  | { type: 'closeRequested' }
  | { type: 'destroyRequested' }

// ─── Commands ───────────────────────────────────────────────

export type TtsControllerCommand =
  | { type: 'speak', index: number, syncRate: boolean }
  | { type: 'prefetch', index: number }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'stop' }
  | { type: 'saveProgress', index: number }
  | { type: 'advanceChapter' }
  | { type: 'play' }
  | { type: 'syncRate' }
  | { type: 'syncVoice', voiceId: string }
  | { type: 'syncSpeakerPlan' }
  | { type: 'relearnGenders' }
  | { type: 'refreshVoices' }
  | { type: 'recreateEngine', name: NovelTtsEngineName }
  | { type: 'destroyEngine' }
  | { type: 'notifyError', message: string }

export interface TtsControllerTransition {
  state: TtsControllerState
  commands: TtsControllerCommand[]
}

const NO_COMMANDS: TtsControllerCommand[] = []
function noop(state: TtsControllerState): TtsControllerTransition {
  return { state, commands: NO_COMMANDS }
}

// ─── Reducer ────────────────────────────────────────────────

/**
 * 纯归约：不读外部世界（正文/引擎/store 一律经事件入参带进来），不改入参 state。
 * total = 当前正文分段数（绑定层 splitParagraphs 后的长度）。
 */
export function reduceTts(
  state: TtsControllerState,
  event: TtsControllerEvent,
): TtsControllerTransition {
  switch (event.type) {
    case 'playRequested':
      return reducePlay(state, event.total, event.savedIndex)
    case 'playFromRequested': {
      if (event.index < 0) return noop(state)
      return speakFrom(state, event.index, event.total)
    }
    case 'resumeRequested':
      return reduceResume(state, event.total)
    case 'pauseRequested': {
      // 与旧行为一致：未在播放时 pause 是空操作；暂停中 isPlaying 保持 true
      if (!state.isPlaying) return noop(state)
      return { state: { ...state, isPaused: true }, commands: [{ type: 'pause' }] }
    }
    case 'stopRequested':
      return reduceStop(state, {})
    case 'closeRequested':
      return reduceStop(state, { sessionActive: false })
    case 'destroyRequested':
      return {
        state: reduceStop(state, {}).state,
        commands: [{ type: 'stop' }, { type: 'destroyEngine' }],
      }
    case 'utteranceEnded':
      return reduceUtteranceEnded(state, event.total)
    case 'utteranceFailed':
      return {
        state: reduceStop(state, {}).state,
        // 与旧行为一致：先提示页面，再停引擎
        commands: [{ type: 'notifyError', message: event.message }, { type: 'stop' }],
      }
    case 'rateChanged':
      return reduceSettingChange(state, event.total, [{ type: 'syncRate' }])
    case 'voiceChanged':
      return reduceSettingChange(state, event.total, [{ type: 'syncVoice', voiceId: event.voiceId }])
    case 'speakerPlanChanged':
      return reduceSettingChange(state, event.total, [{ type: 'syncSpeakerPlan' }])
    case 'contentChanged':
      return reduceContentChanged(state, event.content, event.total)
    case 'contextChanged':
      // 换上下文：只同步快照 + 重学性别，不打断正在播放的引擎（与旧行为一致）
      return {
        state: { ...state, lastContent: event.content },
        commands: [{ type: 'relearnGenders' }],
      }
    case 'chapterAdvanced':
      return reduceChapterAdvanced(state, event.ok, event.total, event.savedIndex)
    case 'engineSwitchRequested':
      return reduceEngineSwitch(state, event.name)
  }
}

// ─── play / resume ──────────────────────────────────────────

function reducePlay(state: TtsControllerState, total: number, savedIndex: number): TtsControllerTransition {
  if (total <= 0) return noop(state)
  if (state.isPaused) {
    const resumed = reduceResume(state, total)
    return { state: { ...resumed.state, awaitingChapterAdvance: false }, commands: resumed.commands }
  }
  // 未在暂停：从当前段（播放中重按 play = 重读当前段）或已保存进度起播
  const start = state.paragraphIndex >= 0
    ? state.paragraphIndex
    : (savedIndex >= 0 && savedIndex < total ? savedIndex : 0)
  const from = speakFrom(state, start, total)
  return { state: { ...from.state, awaitingChapterAdvance: false }, commands: from.commands }
}

function reduceResume(state: TtsControllerState, total: number): TtsControllerTransition {
  if (total <= 0 || !state.isPaused) return noop(state)
  const next = { ...state, isPaused: false }
  // 暂停期间改过设置：用新设置重读当前段（引擎已收到新参数，不再 setRate）
  if (state.settingsDirty && state.paragraphIndex >= 0 && state.paragraphIndex < total) {
    return {
      state: { ...next, settingsDirty: false },
      commands: [{ type: 'speak', index: state.paragraphIndex, syncRate: false }],
    }
  }
  return { state: next, commands: [{ type: 'resume' }] }
}

// ─── speakFrom（段起点统一入口）────────────────────────────

function speakFrom(state: TtsControllerState, index: number, total: number): TtsControllerTransition {
  if (total <= 0) return noop(state)
  const i = Math.max(0, Math.min(index, total - 1))
  return {
    state: {
      ...state,
      paragraphIndex: i,
      isPaused: false,
      isPlaying: true,
      sessionActive: true,
      settingsDirty: false,
      awaitingChapterAdvance: false,
    },
    commands: [
      { type: 'speak', index: i, syncRate: true },
      { type: 'prefetch', index: i + 1 },
      { type: 'prefetch', index: i + 2 },
      { type: 'saveProgress', index: i },
    ],
  }
}

// ─── stop ───────────────────────────────────────────────────

function reduceStop(
  state: TtsControllerState,
  extra: Partial<Pick<TtsControllerState, 'sessionActive' | 'awaitingChapterAdvance'>>,
): TtsControllerTransition {
  return {
    state: {
      ...state,
      isPlaying: false,
      isPaused: false,
      paragraphIndex: -1,
      settingsDirty: false,
      awaitingChapterAdvance: false,
      ...extra,
    },
    commands: [{ type: 'stop' }],
  }
}

// ─── utteranceEnded：段推进 / 章末 ──────────────────────────

function reduceUtteranceEnded(state: TtsControllerState, total: number): TtsControllerTransition {
  // 章末挂起期间引擎不该再回调 onEnded；重复回调直接忽略（防二次 advance）
  if (state.awaitingChapterAdvance) return noop(state)
  const next = state.paragraphIndex + 1
  if (next < total) {
    return {
      state: { ...state, paragraphIndex: next },
      commands: [
        { type: 'speak', index: next, syncRate: false },
        { type: 'prefetch', index: next + 1 },
        { type: 'prefetch', index: next + 2 },
        { type: 'saveProgress', index: next },
      ],
    }
  }
  // 本章读完：先把进度钉到最后一段再清空游标——重开书点「继续」会立即触发翻章，
  // 而不是回退到倒数第二段重读一遍。然后挂起等 goNextChapter 裁决。
  const commands: TtsControllerCommand[] = [{ type: 'advanceChapter' }]
  if (state.paragraphIndex >= 0 && total > 0) {
    commands.unshift({ type: 'saveProgress', index: total - 1 })
  }
  return {
    state: {
      ...state,
      isPlaying: false,
      isPaused: false,
      paragraphIndex: -1,
      awaitingChapterAdvance: true,
    },
    commands,
  }
}

// ─── chapterAdvanced：章末翻章裁决（失败不续播）────────────

function reduceChapterAdvanced(
  state: TtsControllerState,
  ok: boolean,
  total: number,
  savedIndex: number,
): TtsControllerTransition {
  // 挂起已被用户操作（stop/play/…）越权取消：裁决作废
  if (!state.awaitingChapterAdvance) return noop(state)
  const cleared = { ...state, awaitingChapterAdvance: false }
  if (!ok) return reduceStop(cleared, {})
  // 续播 = 旧 play() 语义：按新章 key 的已保存进度起播（无进度从 0 开始）
  const start = savedIndex >= 0 && savedIndex < total ? savedIndex : 0
  return speakFrom(cleared, start, total)
}

// ─── 设置变更（语速/语音/分声）─────────────────────────────

function reduceSettingChange(
  state: TtsControllerState,
  total: number,
  syncCommands: TtsControllerCommand[],
): TtsControllerTransition {
  const commands = [...syncCommands]
  if (state.isPaused) {
    // 暂停中：引擎已收到新参数，记脏位，恢复时重读当前段
    return { state: { ...state, settingsDirty: true }, commands }
  }
  // 播放中：立即重读当前段（旧 restartCurrent 语义，不重发 prefetch——
  // 引擎侧按语速/语音签名自行失效旧预取）
  if (state.isPlaying && !state.isPaused && state.paragraphIndex >= 0 && state.paragraphIndex < total) {
    commands.push({ type: 'speak', index: state.paragraphIndex, syncRate: false })
  }
  return { state, commands }
}

// ─── 正文变化：append vs replace ───────────────────────────

function reduceContentChanged(
  state: TtsControllerState,
  content: string,
  total: number,
): TtsControllerTransition {
  // 清空重排（先置 '' 再还原）时保留快照，不打断朗读
  if (!content) return noop(state)
  const old = state.lastContent
  const isAppend = !!old && content.startsWith(old) && content.length > old.length
  if (isAppend || content === old) {
    return { state: { ...state, lastContent: content }, commands: NO_COMMANDS }
  }
  // 换章/换书：重学本章角色性别；章末挂起期间正文落地由 chapterAdvanced 裁决续播，
  // 不在此自动重读（否则挂起完成后的 speakFrom 会被 replace 分支重启到 0 段）
  if (state.awaitingChapterAdvance) {
    return { state: { ...state, lastContent: content }, commands: [{ type: 'relearnGenders' }] }
  }
  if (state.isPlaying) {
    const restarted = speakFrom({ ...state, paragraphIndex: -1, lastContent: content }, 0, total)
    return { state: restarted.state, commands: [{ type: 'relearnGenders' }, ...restarted.commands] }
  }
  return { state: { ...state, lastContent: content }, commands: [{ type: 'relearnGenders' }] }
}

// ─── 引擎切换 ───────────────────────────────────────────────

function reduceEngineSwitch(state: TtsControllerState, name: NovelTtsEngineName): TtsControllerTransition {
  const wasActive = state.isPlaying || state.isPaused
  const stopped = reduceStop(state, {})
  const commands: TtsControllerCommand[] = [
    ...stopped.commands,
    { type: 'recreateEngine', name },
    { type: 'syncSpeakerPlan' },
    { type: 'refreshVoices' },
  ]
  if (wasActive) commands.push({ type: 'play' })
  return { state: stopped.state, commands }
}
