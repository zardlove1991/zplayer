/**
 * 听书控制器 reducer 单测 —— 纯状态机，零 pinia / 零真引擎 / 零真网。
 * 命令列表即「spy 桩引擎」的调用记录：断言 reduce 产出的 commands 序列。
 */
import { describe, expect, it } from 'vitest'
import {
  createTtsControllerState, reduceTts,
  type TtsControllerCommand, type TtsControllerEvent, type TtsControllerState,
} from './novel-tts-reducer'

/** 起播到第 k 段（共 total 段）的播放中状态 */
function playingAt(k: number, total: number): TtsControllerState {
  let s = createTtsControllerState({ content: '正文' })
  s = reduceTts(s, { type: 'playFromRequested', index: k, total }).state
  return s
}

/** 章末挂起状态：最后一段读完、等 goNextChapter 裁决 */
function awaitingAdvance(total: number): TtsControllerState {
  let s = playingAt(total - 1, total)
  s = reduceTts(s, { type: 'utteranceEnded', total }).state
  return s
}

function fire(state: TtsControllerState, event: TtsControllerEvent) {
  return reduceTts(state, event)
}

function cmdTypes(commands: TtsControllerCommand[]): string[] {
  return commands.map(c => c.type)
}

describe('createTtsControllerState', () => {
  it('初始态：未播放、无游标、无脏位、无挂起，lastContent 取初始正文', () => {
    expect(createTtsControllerState({ content: 'abc' })).toEqual({
      paragraphIndex: -1,
      isPlaying: false,
      isPaused: false,
      sessionActive: false,
      settingsDirty: false,
      lastContent: 'abc',
      awaitingChapterAdvance: false,
    })
  })
})

describe('起播与预取配对', () => {
  it('首段起播（无保存进度）：speak 同步语速 + 双预取 + 存进度', () => {
    const { state, commands } = fire(createTtsControllerState(), { type: 'playRequested', total: 5, savedIndex: -1 })
    expect(state).toMatchObject({ isPlaying: true, isPaused: false, paragraphIndex: 0, sessionActive: true, settingsDirty: false })
    expect(commands).toEqual([
      { type: 'speak', index: 0, syncRate: true },
      { type: 'prefetch', index: 1 },
      { type: 'prefetch', index: 2 },
      { type: 'saveProgress', index: 0 },
    ])
  })

  it('有保存进度：从保存段续播；越界保存进度回退第 0 段', () => {
    const resumed = fire(createTtsControllerState(), { type: 'playRequested', total: 5, savedIndex: 3 })
    expect(resumed.state.paragraphIndex).toBe(3)
    expect(resumed.commands[0]).toEqual({ type: 'speak', index: 3, syncRate: true })

    const outOfRange = fire(createTtsControllerState(), { type: 'playRequested', total: 5, savedIndex: 99 })
    expect(outOfRange.state.paragraphIndex).toBe(0)
  })

  it('playFrom 越界 clamp 到最后一段；负索引是空操作', () => {
    const clamped = fire(createTtsControllerState(), { type: 'playFromRequested', index: 99, total: 5 })
    expect(clamped.state.paragraphIndex).toBe(4)
    expect(clamped.commands[0]).toEqual({ type: 'speak', index: 4, syncRate: true })

    const input = createTtsControllerState()
    const negative = fire(input, { type: 'playFromRequested', index: -1, total: 5 })
    expect(negative.commands).toEqual([])
    expect(negative.state).toBe(input) // 空操作返回原 state 引用
  })

  it('空正文（total=0）起播/续播都是空操作', () => {
    const empty = fire(createTtsControllerState(), { type: 'playRequested', total: 0, savedIndex: -1 })
    expect(empty.commands).toEqual([])
    expect(empty.state.isPlaying).toBe(false)
  })

  it('段推进：speak 不重设语速（syncRate=false）+ 双预取 + 存进度', () => {
    const { state, commands } = fire(playingAt(1, 5), { type: 'utteranceEnded', total: 5 })
    expect(state.paragraphIndex).toBe(2)
    expect(state.isPlaying).toBe(true)
    expect(commands).toEqual([
      { type: 'speak', index: 2, syncRate: false },
      { type: 'prefetch', index: 3 },
      { type: 'prefetch', index: 4 },
      { type: 'saveProgress', index: 2 },
    ])
  })
})

describe('章末：进度钉住 + 翻章裁决（失败不续播）', () => {
  it('最后一段读完：进度钉到最后一段并落库，挂起等裁决，发 advanceChapter', () => {
    const { state, commands } = fire(playingAt(4, 5), { type: 'utteranceEnded', total: 5 })
    expect(commands).toEqual([
      { type: 'saveProgress', index: 4 },
      { type: 'advanceChapter' },
    ])
    expect(state).toMatchObject({ isPlaying: false, isPaused: false, paragraphIndex: -1, awaitingChapterAdvance: true })
  })

  it('章末 chapterAdvanced(true)：按新章保存进度续播（speak + 预取 + 存进度）', () => {
    const { state, commands } = fire(awaitingAdvance(5), { type: 'chapterAdvanced', ok: true, total: 6, savedIndex: 2 })
    expect(state).toMatchObject({ isPlaying: true, paragraphIndex: 2, awaitingChapterAdvance: false, sessionActive: true })
    expect(commands).toEqual([
      { type: 'speak', index: 2, syncRate: true },
      { type: 'prefetch', index: 3 },
      { type: 'prefetch', index: 4 },
      { type: 'saveProgress', index: 2 },
    ])
  })

  it('章末 chapterAdvanced(true) 无保存进度：从第 0 段续播', () => {
    const { state, commands } = fire(awaitingAdvance(5), { type: 'chapterAdvanced', ok: true, total: 6, savedIndex: -1 })
    expect(state.paragraphIndex).toBe(0)
    expect(commands[0]).toEqual({ type: 'speak', index: 0, syncRate: true })
  })

  it('章末 chapterAdvanced(false)：停止听书（会话保留、游标清空、脏位清除）', () => {
    const { state, commands } = fire(awaitingAdvance(5), { type: 'chapterAdvanced', ok: false, total: 5, savedIndex: -1 })
    expect(cmdTypes(commands)).toEqual(['stop'])
    expect(state).toMatchObject({
      isPlaying: false, isPaused: false, paragraphIndex: -1,
      settingsDirty: false, awaitingChapterAdvance: false, sessionActive: true,
    })
  })

  it('goNextChapter reject/抛错由绑定层归一为 ok:false → 同样停止（无挂起外的第二条停止路径）', () => {
    // 绑定层 runChapterAdvance catch 后 dispatch { ok: false }，reducer 只认 ok 布尔
    const { state, commands } = fire(awaitingAdvance(5), { type: 'chapterAdvanced', ok: false, total: 5, savedIndex: 3 })
    expect(cmdTypes(commands)).toEqual(['stop'])
    expect(state.isPlaying).toBe(false)
  })

  it('stop 清队：章末挂起被用户停止后，迟到的 chapterAdvanced 作废（不续播也不停止）', () => {
    let s = awaitingAdvance(5)
    s = fire(s, { type: 'stopRequested' }).state
    expect(s.awaitingChapterAdvance).toBe(false)

    const late = fire(s, { type: 'chapterAdvanced', ok: true, total: 6, savedIndex: 0 })
    expect(late.commands).toEqual([])
    expect(late.state.isPlaying).toBe(false)
  })

  it('挂起期间用户起播越权：挂起清除，迟到裁决不再触发第二次播放', () => {
    let s = awaitingAdvance(5)
    s = fire(s, { type: 'playRequested', total: 5, savedIndex: 1 }).state
    expect(s.awaitingChapterAdvance).toBe(false)
    expect(s.isPlaying).toBe(true)

    const late = fire(s, { type: 'chapterAdvanced', ok: true, total: 5, savedIndex: 0 })
    expect(late.commands).toEqual([])
    expect(late.state.paragraphIndex).toBe(1) // 未被打断
  })

  it('章末挂起期间重复 utteranceEnded 忽略（防二次 advance）', () => {
    const again = fire(awaitingAdvance(5), { type: 'utteranceEnded', total: 5 })
    expect(again.commands).toEqual([])
    expect(again.state.awaitingChapterAdvance).toBe(true)
  })
})

describe('暂停 / 恢复', () => {
  it('暂停：isPaused 置位、isPlaying 保持 true（与旧行为一致），发 pause', () => {
    const { state, commands } = fire(playingAt(2, 5), { type: 'pauseRequested' })
    expect(state).toMatchObject({ isPaused: true, isPlaying: true, paragraphIndex: 2 })
    expect(commands).toEqual([{ type: 'pause' }])
  })

  it('未播放时暂停是空操作', () => {
    const { commands } = fire(createTtsControllerState(), { type: 'pauseRequested' })
    expect(commands).toEqual([])
  })

  it('恢复（无脏位）：清暂停标记，发 resume，引擎继续当前音频', () => {
    let s = playingAt(2, 5)
    s = fire(s, { type: 'pauseRequested' }).state
    const { state, commands } = fire(s, { type: 'playRequested', total: 5, savedIndex: -1 })
    expect(state).toMatchObject({ isPaused: false, isPlaying: true, paragraphIndex: 2 })
    expect(commands).toEqual([{ type: 'resume' }])
  })

  it('恢复（暂停期间改过语速/语音）：不清 resume，改用新设置重读当前段（settingsDirty→restart 语义）', () => {
    let s = playingAt(2, 5)
    s = fire(s, { type: 'pauseRequested' }).state
    s = fire(s, { type: 'rateChanged', total: 5 }).state
    expect(s.settingsDirty).toBe(true)

    const { state, commands } = fire(s, { type: 'playRequested', total: 5, savedIndex: -1 })
    expect(state.settingsDirty).toBe(false)
    expect(commands).toEqual([{ type: 'speak', index: 2, syncRate: false }])
  })

  it('播放中改语速：下发 syncRate + 立即重读当前段，且不重发 prefetch（预取签名由引擎按参数失效）', () => {
    const { commands } = fire(playingAt(2, 5), { type: 'rateChanged', total: 5 })
    expect(cmdTypes(commands)).toEqual(['syncRate', 'speak'])
    expect(commands[1]).toEqual({ type: 'speak', index: 2, syncRate: false })
    expect(cmdTypes(commands).includes('prefetch')).toBe(false)
  })

  it('暂停中改语音：syncVoice 下发 + 记脏位', () => {
    let s = playingAt(2, 5)
    s = fire(s, { type: 'pauseRequested' }).state
    const { state, commands } = fire(s, { type: 'voiceChanged', voiceId: 'v2', total: 5 })
    expect(commands).toEqual([{ type: 'syncVoice', voiceId: 'v2' }])
    expect(state.settingsDirty).toBe(true)
  })

  it('播放中改分声方案：syncSpeakerPlan + 重读当前段；空闲时只下发方案', () => {
    const playing = fire(playingAt(2, 5), { type: 'speakerPlanChanged', total: 5 })
    expect(cmdTypes(playing.commands)).toEqual(['syncSpeakerPlan', 'speak'])

    const idle = fire(createTtsControllerState(), { type: 'speakerPlanChanged', total: 5 })
    expect(cmdTypes(idle.commands)).toEqual(['syncSpeakerPlan'])
    expect(idle.state.settingsDirty).toBe(false)
  })
})

describe('正文变化：append vs replace 分流', () => {
  it('分页懒加载（新内容以旧文开头且更长）：只更新快照，不打断朗读', () => {
    const s = { ...playingAt(2, 5), lastContent: 'abc' }
    const { state, commands } = fire(s, { type: 'contentChanged', content: 'abcdef', total: 8 })
    expect(state.lastContent).toBe('abcdef')
    expect(state.paragraphIndex).toBe(2)
    expect(commands).toEqual([])
  })

  it('内容未变（重排先清空再还原）与空串：空操作', () => {
    const s = { ...playingAt(2, 5), lastContent: 'abc' }
    expect(fire(s, { type: 'contentChanged', content: 'abc', total: 5 }).commands).toEqual([])
    expect(fire(s, { type: 'contentChanged', content: '', total: 0 }).commands).toEqual([])
  })

  it('换章（整体替换）且播放中：重学性别 + 从第 0 段重读（含预取与存进度）', () => {
    const s = { ...playingAt(2, 5), lastContent: '旧章' }
    const { state, commands } = fire(s, { type: 'contentChanged', content: '新章正文', total: 4 })
    expect(state).toMatchObject({ lastContent: '新章正文', paragraphIndex: 0, isPlaying: true })
    expect(commands).toEqual([
      { type: 'relearnGenders' },
      { type: 'speak', index: 0, syncRate: true },
      { type: 'prefetch', index: 1 },
      { type: 'prefetch', index: 2 },
      { type: 'saveProgress', index: 0 },
    ])
  })

  it('换章且空闲：只重学性别，不自动起播', () => {
    const s = { ...createTtsControllerState({ content: '旧章' }) }
    const { state, commands } = fire(s, { type: 'contentChanged', content: '新章', total: 4 })
    expect(cmdTypes(commands)).toEqual(['relearnGenders'])
    expect(state.lastContent).toBe('新章')
    expect(state.isPlaying).toBe(false)
  })

  it('章末挂起期间新章正文落地：只重学性别，不自动重读（续播由 chapterAdvanced 裁决）', () => {
    const s = awaitingAdvance(5)
    const { state, commands } = fire(s, { type: 'contentChanged', content: '新章正文', total: 6 })
    expect(cmdTypes(commands)).toEqual(['relearnGenders'])
    expect(state).toMatchObject({ lastContent: '新章正文', isPlaying: false, paragraphIndex: -1, awaitingChapterAdvance: true })
  })
})

describe('引擎错误与停止', () => {
  it('utteranceFailed：页面错误提示 + 停引擎（先提示后停，与旧行为一致），状态清空（会话保留）', () => {
    const { state, commands } = fire(playingAt(2, 5), { type: 'utteranceFailed', message: '连接失败' })
    expect(commands).toEqual([
      { type: 'notifyError', message: '连接失败' },
      { type: 'stop' },
    ])
    expect(state).toMatchObject({ isPlaying: false, paragraphIndex: -1, sessionActive: true })
  })

  it('stop：清播放态/游标/脏位/挂起，会话保留可续播', () => {
    const s = awaitingAdvance(5)
    const { state, commands } = fire(s, { type: 'stopRequested' })
    expect(commands).toEqual([{ type: 'stop' }])
    expect(state).toMatchObject({ isPlaying: false, isPaused: false, paragraphIndex: -1, settingsDirty: false, awaitingChapterAdvance: false, sessionActive: true })
  })

  it('close：停止并清除会话（媒体条随之隐藏）', () => {
    const { state, commands } = fire(playingAt(0, 5), { type: 'closeRequested' })
    expect(commands).toEqual([{ type: 'stop' }])
    expect(state.sessionActive).toBe(false)
  })

  it('destroy：停止并销毁引擎', () => {
    const { commands } = fire(playingAt(0, 5), { type: 'destroyRequested' })
    expect(cmdTypes(commands)).toEqual(['stop', 'destroyEngine'])
  })
})

describe('引擎切换', () => {
  it('播放中切引擎：停旧 → 重建 → 下发方案/刷语音 → 按保存进度续播', () => {
    const { state, commands } = fire(playingAt(2, 5), { type: 'engineSwitchRequested', name: 'web-speech' })
    expect(cmdTypes(commands)).toEqual(['stop', 'recreateEngine', 'syncSpeakerPlan', 'refreshVoices', 'play'])
    expect(commands[1]).toEqual({ type: 'recreateEngine', name: 'web-speech' })
    expect(state).toMatchObject({ isPlaying: false, paragraphIndex: -1, sessionActive: true })
  })

  it('空闲切引擎：不触发续播', () => {
    const { commands } = fire(createTtsControllerState(), { type: 'engineSwitchRequested', name: 'edge' })
    expect(cmdTypes(commands)).toEqual(['stop', 'recreateEngine', 'syncSpeakerPlan', 'refreshVoices'])
  })
})

describe('上下文替换与纯度', () => {
  it('setContext：同步正文快照 + 重学性别，不打断正在播放的引擎', () => {
    const { state, commands } = fire(playingAt(2, 5), { type: 'contextChanged', content: '新书正文' })
    expect(cmdTypes(commands)).toEqual(['relearnGenders'])
    expect(state.lastContent).toBe('新书正文')
    expect(state.isPlaying).toBe(true)
    expect(state.paragraphIndex).toBe(2)
  })

  it('纯函数：reduce 不改入参 state', () => {
    const input = awaitingAdvance(5)
    const snapshot = { ...input }
    fire(input, { type: 'chapterAdvanced', ok: true, total: 6, savedIndex: 0 })
    expect(input).toEqual(snapshot)
  })
})
