// usePlaybackTimeline —— 桌面播放页「时间轴管线」composable（候选 7 出壳，2026-10-03）。
//
// 从 views/Player.vue 纯位移收编：AB 循环、OP/片尾计划（两级降级）、timeupdate 七段管线、
// quickSkip/skipOutro、进度落盘节流。onTimeUpdate 的七段顺序与 early-return 即契约：
//   AB 回跳 → 字幕 tick → 快跳隐藏 → 片尾提示 → resume-wait return → autoSkipOutro return
//   → OP 自动跳 return → 5s 节流落盘
// AB 回跳与字幕 tick 都在 resume-wait 之前（等待 seek 完成期间 AB 循环仍生效、字幕仍渲染），
// 乱序 = 连环跳集/重复 seek/字幕失渲染，禁止重排。
//
// 收编时的三处现状语义（刻意保留，勿「修」）：
//   ① outroStartTime 是普通闭包 let（timeupdate 热路径 4 次/秒，非响应式）；
//   ② lastSaveTime 仅初始化一次、不随换集复位（无复位点，改按会话复位会改变切集后落盘密度）；
//   ③ skipSession 经 deps.session() 注入快照，composable 不自持计数器（++skipSession 在页面 initPlayer）。
//
// seekTime 单例归属：ref 由本 composable 持有，页面经返回 ref 读写同一对象。
// 触点：resolveAndPlay 写（resetForEpisode）/ onMetadata 写 startAt / handleRemoteChange 写 /
//       retryPlayback·handleSwitchSource·onTimeUpdate 读。
import { ref } from 'vue'
import { usePlayerStore, useIntroSkip, type IntroSkipPlan } from '@zplayer/shared/video'

type PlayerStore = ReturnType<typeof usePlayerStore>
type IntroSkipApi = ReturnType<typeof useIntroSkip>

/** DPlayer 实例的最小使用面（seek/notice），避免引入完整 DPlayer 类型。 */
export interface TimelinePlayer {
  seek(time: number): void
  notice(msg: string): void
}

export interface PlaybackTimelineDeps {
  getVideo: () => HTMLVideoElement | null
  getPlayer: () => TimelinePlayer | null
  /** 响应式直传：autoSkipIntroOutro / quickSkipSeconds / autoPlayNext */
  playerStore: PlayerStore
  introSkip: IntroSkipApi
  /** skipSession 入口快照（页面 initPlayer 时 ++），用于拦旧会话的自动跳集 */
  session: () => number
  filmName: () => string
  playerNotice: (msg: string) => void
  /** 页面适配：字幕 overlay 未挂载则 attach(playerContainer) 再 tick（惰性挂载） */
  ensureSubtitle: (time: number) => void
  /** 进度落盘函数体留页面（依赖 filmId/filmPic/historyStore 等页面字段） */
  persistProgress: (time: number, duration: number) => void
  isTorrent: () => boolean
  /** 观影室房员（!isInRoom || isOwner 的否定面）：房员不自动跳 */
  roomFollower: () => boolean
  hasNextEpisode: () => boolean
  /** 切集仲裁留页面（torrent/autoPlayNext 判断在 Player），片尾跳过只发指令 */
  gotoNextEpisode: () => void
  notify: (msg: string, kind: 'info' | 'warning' | 'success' | 'error') => void
}

export interface TimelineMetadataCtx {
  video: HTMLVideoElement
  player: TimelinePlayer
  /** 本次 initPlayer 的目标起播点（resolveAndPlay 入参原样） */
  seek: number
}

export interface TimelineTimeUpdateCtx {
  video: HTMLVideoElement
  player: TimelinePlayer
}

/**
 * 起播点计算（Player.vue onMetadata plan 段的纯函数化，供单测锁行为）：
 * 续播点在 OP 区间内 → 直接起播于 op.end（续播不闪跳）；canAutoSkip=false 或无 OP 计划时原值返回。
 *
 * 片尾 2s 内不续播（批次 A5，LibreTV player-shell.tsx:115-118 同口径）：续播点落在
 * duration-2 之后时从 0 起播——否则一进播放器就触发 ended → 自动连播/片尾跳过，
 * 用户看到的是一进就跳集。只有 duration 已就绪（loadedmetadata）才做这个判断。
 */
export function resolveStartAt(
  plan: IntroSkipPlan | null,
  duration: number,
  seek: number,
  canAutoSkip: boolean,
): number {
  let startAt = seek
  if (Number.isFinite(duration) && duration > 0 && startAt >= duration - 2) {
    startAt = 0
  }
  if (canAutoSkip && plan?.op && Number.isFinite(duration)) {
    const opEnd = Math.min(plan.op.end, duration - 1)
    if (opEnd > 0) startAt = Math.max(startAt, opEnd)
  }
  return startAt
}

const fmtMark = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`

export function usePlaybackTimeline(deps: PlaybackTimelineDeps) {
  // ─── AB 循环（a 键三态：设 A → 设 B 循环 → 取消）───
  const abLoop = ref<{ a: number, b: number | null } | null>(null)

  function abLoopToggle() {
    const video = deps.getVideo()
    if (!video) return
    const time = video.currentTime
    if (!abLoop.value) {
      abLoop.value = { a: time, b: null }
      deps.notify(`AB 循环：已设 A 点 ${time.toFixed(1)}s（再按设 B 点）`, 'info')
    } else if (abLoop.value.b == null) {
      if (time <= abLoop.value.a) {
        deps.notify('B 点需大于 A 点，请先拖到 A 点之后', 'warning')
        return
      }
      abLoop.value = { a: abLoop.value.a, b: time }
      deps.notify(`AB 循环中：${abLoop.value.a.toFixed(1)}s ↔ ${time.toFixed(1)}s（再按取消）`, 'success')
    } else {
      abLoop.value = null
      deps.notify('AB 循环已取消', 'info')
    }
  }

  // ─── OP/片尾计划（标记/切集时刷新，timeupdate 消费） ───
  /** 当前生效的跳过区间（两级降级：番级标记 > 全局默认）。 */
  const livePlan = ref<IntroSkipPlan | null>(null)

  /** 本集片尾自动跳过起点（initPlayer / 标记动作共同读写）。普通 let：热路径非响应式。 */
  let outroStartTime: number | null = null

  function canAutoSkipNow() {
    return deps.playerStore.autoSkipIntroOutro && !deps.roomFollower()
  }

  /** 标记 / 切集后重算当前生效区间（两级降级：番级标记 > 全局默认）。 */
  function applyPlanNow() {
    const video = deps.getVideo()
    if (!video) return
    const duration = video.duration
    const plan = deps.introSkip.getPlan(deps.filmName(), Number.isFinite(duration) ? duration : 0)
    livePlan.value = plan
    outroStartTime = canAutoSkipNow() && plan.ed ? plan.ed.start : null
    showQuickSkip.value = !deps.introSkip.hasPerFilmData(deps.filmName()) && deps.playerStore.autoSkipIntroOutro
  }

  /** LunaTV 式标记：当前位置 = 片头结束点 / 片尾开始点（记录到番，全剧集生效） */
  function markIntroFromCurrent() {
    const video = deps.getVideo()
    if (!video) return
    const time = video.currentTime
    if (!Number.isFinite(time) || time <= 0) return
    deps.introSkip.recordBehavior(deps.filmName(), Math.round(time))
    applyPlanNow()
    deps.playerNotice(`已标记片头结束点 ${fmtMark(time)}，本番所有剧集生效`)
  }

  function markOutroFromCurrent() {
    const video = deps.getVideo()
    if (!video) return
    const duration = video.duration
    const time = video.currentTime
    if (!Number.isFinite(duration) || !Number.isFinite(time) || time <= 0 || time >= duration) return
    const tail = Math.max(1, Math.round(duration - time))
    deps.introSkip.recordBehavior(deps.filmName(), undefined, tail)
    // 当前已播到新片尾起点之内时，本集不因这次标记立即切集
    if (canAutoSkipNow() && time >= duration - tail) hasSkippedOutro.value = true
    applyPlanNow()
    deps.playerNotice(`已标记片尾起点 -${fmtMark(tail)}，本番所有剧集生效`)
  }

  // ─── 七 ref（seekTime 单例归属见文件头注释） ───
  const seekTime = ref(0)
  const hasResumed = ref(false)
  const hasSkippedOutro = ref(false)
  const showQuickSkip = ref(false)
  const showOutroSkip = ref(false)

  /** 进度落盘节流基点：仅初始化一次，不随换集复位（无复位点，刻意保留）。 */
  let lastSaveTime = 0

  /** 快速跳过：跳到 OP 结束区域（+quickSkipSeconds）。尚无片头标记时落点即 head（零成本学习，不覆盖精确标记）。 */
  function quickSkip() {
    const video = deps.getVideo()
    if (!video || !Number.isFinite(video.duration)) return
    const target = Math.min(video.currentTime + deps.playerStore.quickSkipSeconds, video.duration - 1)
    deps.getPlayer()?.seek(target)
    if (!deps.introSkip.hasMark(deps.filmName(), 'head')) {
      deps.introSkip.recordBehavior(deps.filmName(), Math.round(target))
      applyPlanNow()
    }
    showQuickSkip.value = false
  }

  /** 片尾跳过：tail = duration - currentTime；最后一集或关闭自动下一集时暂停。 */
  function skipOutro() {
    showOutroSkip.value = false
    const video = deps.getVideo()
    if (video && Number.isFinite(video.duration)) {
      // 尚无片尾标记时记忆本次位置；已有精确标记不覆盖
      if (!deps.introSkip.hasMark(deps.filmName(), 'tail')) {
        deps.introSkip.recordBehavior(deps.filmName(), undefined, Math.round(video.duration - video.currentTime))
        applyPlanNow()
      }
    }
    if (deps.isTorrent()) {
      if (video) video.pause()
      return
    }
    if (deps.playerStore.autoPlayNext && deps.hasNextEpisode()) {
      deps.gotoNextEpisode()
    } else {
      if (video) video.pause()
    }
  }

  /** 标记后让当前这一集立即吃到新区间（播放器未初始化时静默跳过）。 */
  function applyPlanNowIfPlayerReady() {
    const video = deps.getVideo()
    if (video && Number.isFinite(video.duration) && video.duration > 0) {
      applyPlanNow()
    }
  }

  function autoSkipOutro(video: HTMLVideoElement, outroStartTime: number | null, session: number): boolean {
    if (
      session !== deps.session()
      || hasSkippedOutro.value
      || deps.isTorrent()
      || outroStartTime == null
      || !deps.playerStore.autoSkipIntroOutro
      || deps.roomFollower()
    ) return false
    if (video.currentTime < outroStartTime || !Number.isFinite(video.duration)) return false

    hasSkippedOutro.value = true
    video.pause()
    deps.persistProgress(outroStartTime, video.duration)
    if (deps.playerStore.autoPlayNext && deps.hasNextEpisode()) {
      deps.gotoNextEpisode()
    }
    return true
  }

  /** loadedmetadata：计划装载 + 起播点计算（页面壳只负责 loading.value=false）。 */
  function onMetadata({ video, player, seek }: TimelineMetadataCtx) {
    const duration = video.duration
    // 两级降级:番级手动标记 > 全局默认值
    const plan = deps.introSkip.getPlan(deps.filmName(), duration)
    livePlan.value = plan
    const canAutoSkip = deps.playerStore.autoSkipIntroOutro && !deps.roomFollower()

    outroStartTime = canAutoSkip && plan.ed ? plan.ed.start : null
    // 起播跳过 + 续播不闪跳:续播点在 OP 区间内 → 直接起播于 op.end
    const startAt = resolveStartAt(plan, duration, seek, canAutoSkip)
    seekTime.value = startAt
    // 已续播到片尾时不再立刻切集,让用户把这一段看完。
    hasSkippedOutro.value = outroStartTime != null && startAt >= outroStartTime
    if (startAt > 0 && Number.isFinite(duration)) player.seek(startAt)

    // 兜底教学按钮:尚无手动标记时显示
    showQuickSkip.value = !deps.introSkip.hasPerFilmData(deps.filmName()) && deps.playerStore.autoSkipIntroOutro
    showOutroSkip.value = false
  }

  /** timeupdate 七段管线（段序即契约，见文件头）。 */
  function onTimeUpdate({ video, player }: TimelineTimeUpdateCtx) {
    const time = video.currentTime
    const duration = video.duration || 0
    if (time <= 0) return
    // AB 循环：越过 B 点回跳 A 点（timeupdate 粒度 ~250ms，回跳精度足够观看）
    if (abLoop.value?.b != null && time >= abLoop.value.b) {
      video.currentTime = abLoop.value.a
      return
    }
    // 字幕渲染（惰性挂载在页面适配器内做）
    deps.ensureSubtitle(time)
    // 快速跳过按钮:无逐片缓存 + 片头区域(<180s)显示;用户拖走/跳过后隐藏。
    if (showQuickSkip.value && (time > 180 || time < 5)) showQuickSkip.value = false
    // 片尾跳过提示:进入片尾区(outro 起点 或 最后 90s)时显示。
    const outroThreshold = outroStartTime ?? (duration > 0 ? duration - 90 : null)
    showOutroSkip.value = deps.playerStore.autoSkipIntroOutro
      && outroThreshold != null
      && time >= outroThreshold - 5
      && time < duration - 1
    // 等待 seek 完成
    if (seekTime.value > 0 && !hasResumed.value) {
      if (time >= seekTime.value * 0.5) hasResumed.value = true
      return
    }
    if (autoSkipOutro(video, outroStartTime, deps.session())) return
    // op 区间自动跳(livePlan 支持数据迟到生效)
    const live = livePlan.value
    if (
      live?.op
      && deps.playerStore.autoSkipIntroOutro
      && !deps.roomFollower()
      && time >= live.op.start
      && time < live.op.end - 5
    ) {
      player.seek(live.op.end)
      showQuickSkip.value = false
      return
    }
    // 每 5s 保存进度
    const now = Date.now()
    if (now - lastSaveTime < 5000) return
    lastSaveTime = now
    deps.persistProgress(time, video.duration || 0)
  }

  /** resolveAndPlay 入口：复位续播等待并记录目标起播点。 */
  function resetForEpisode(seek: number) {
    hasResumed.value = false
    seekTime.value = seek
  }

  /** initPlayer 入口（页面 ++skipSession 后调用）：新会话允许片尾自动跳。 */
  function beginEpisode() {
    hasSkippedOutro.value = false
  }

  /** 页面卸载：清空状态（lastSaveTime 刻意不清，保持「无复位点」语义）。 */
  function dispose() {
    abLoop.value = null
    livePlan.value = null
    seekTime.value = 0
    hasResumed.value = false
    hasSkippedOutro.value = false
    showQuickSkip.value = false
    showOutroSkip.value = false
    outroStartTime = null
  }

  return {
    // 七 ref
    abLoop,
    livePlan,
    seekTime,
    hasResumed,
    hasSkippedOutro,
    showQuickSkip,
    showOutroSkip,
    // 方法
    abLoopToggle,
    applyPlanNow,
    applyPlanNowIfPlayerReady,
    markIntroFromCurrent,
    markOutroFromCurrent,
    quickSkip,
    skipOutro,
    onMetadata,
    onTimeUpdate,
    resetForEpisode,
    beginEpisode,
    dispose,
  }
}

export type PlaybackTimeline = ReturnType<typeof usePlaybackTimeline>
