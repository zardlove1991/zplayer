/**
 * 播放仲裁（playback arbiter）+ Media Session 分发。
 *
 * 「谁能出声」的唯一决策点：
 * - registerPlayer(key, controller)：各播放器（music / audio / tts）注册自己的能力；
 * - pauseOthers(exceptKey) / yieldTo(focus, other)：两两互斥规则表的执行入口；
 * - requestFocus(key)：让位 + 接管 Media Session；
 * - pauseAll()：全部真暂停（boss-key 用）；
 * - getActivePlayer()：全局快捷键 / 媒体键路由到当前活跃播放器。
 *
 * 互斥规则表（唯一事实源，收编原散落在 App.vue watch / useMusicPlayer×4 /
 * useAudioPlayer×2 / FooterPlayer 直掐的九处两两互斥私约）：
 * 行 = 谁要出声（focus），列 = 谁让位（other），值 = 让位动作。
 * - music 进入 → TTS pause（可续）、audio stop（清状态）
 * - audio 进入 → TTS pause、music stop
 * - tts 进入 → music pause；audio 列缺省 = 维持现状（TTS 面板与 AudioMiniBar
 *   在底栏形态上互斥，历史上从不互停，本批不做行为扩展）
 *
 * 让位守卫是两层的：arbiter 层只对 isActive() 的对方执行规则；controller 的
 * pause/stop 自身也做幂等守卫（详见各注册点）。规则语义 = 原九处的内联守卫。
 */

export interface MediaSessionPlayerController {
  togglePlay(): void
  previousTrack(): void
  nextTrack(): void
  seekTo(time: number): void
}

/**
 * 仲裁控制器：各播放器以现状暴露的能力注册。
 * - isActive()：是否处于「会被别的播放器打扰」的状态（加载态或播放态）；
 * - pause()：可续暂停（引擎停、store / MediaSession 同步由 controller 内自理）；
 * - stop()：整停（清加载状态）。
 * 其余为可选能力：媒体键 / 全局快捷键路由（togglePlay/previousTrack/nextTrack/
 * seekTo）与音量步进（nudgeVolume）。
 */
export interface PlaybackArbiterController extends Partial<MediaSessionPlayerController> {
  isActive(): boolean
  pause(): void
  stop(): void
  nudgeVolume?(delta: number): void
  /** 外部静音/滑杆/快捷键音量入口：写 user 因子（store），非引擎空间直写 */
  setVolume?(v: number): void
}

/** 让位动作：pause = 可续暂停；stop = 整停清状态。 */
type YieldAction = 'pause' | 'stop'

/** 互斥规则表：YIELD_RULES[focus][other] = 让位动作（缺列 = 不打扰）。 */
const YIELD_RULES: Record<string, Partial<Record<string, YieldAction>>> = {
  music: { tts: 'pause', audio: 'stop' },
  audio: { tts: 'pause', music: 'stop' },
  tts: { music: 'pause' },
}

const controllers = new Map<string, PlaybackArbiterController>()
const DEFAULT_CONTROLLER_KEY = 'music'
let activeKey: string | null = null
let bound = false

const MEDIA_ACTIONS = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto'] as const
type MediaAction = typeof MEDIA_ACTIONS[number]

function activeController(): PlaybackArbiterController | undefined {
  return controllers.get(activeKey ?? DEFAULT_CONTROLLER_KEY)
}

/** 当前活跃播放器（activeKey ?? 默认 music），全局快捷键 / 媒体键路由用。 */
export function getActivePlayer(): PlaybackArbiterController | undefined {
  return activeController()
}

function bindGlobalActions() {
  if (bound || !('mediaSession' in navigator)) return
  bound = true

  const run = (action: MediaAction, details?: MediaSessionActionDetails) => {
    const player = activeController()
    if (!player) return

    if (action === 'play' || action === 'pause') {
      player.togglePlay?.()
      return
    }
    if (action === 'previoustrack') {
      player.previousTrack?.()
      return
    }
    if (action === 'nexttrack') {
      player.nextTrack?.()
      return
    }
    const seekTime = (details as { seekTime?: number } | undefined)?.seekTime
    if (typeof seekTime === 'number') player.seekTo?.(seekTime)
  }

  for (const action of MEDIA_ACTIONS) {
    try {
      navigator.mediaSession.setActionHandler(action, details => run(action, details))
    } catch {
      // Some platforms do not support every action.
    }
  }
}

/**
 * 注册播放器（媒体键路由 + 互斥仲裁共用同一注册表）。重复注册覆盖旧实例
 * （模块级单例热更新 / 测试重置场景）。
 */
export function registerPlayer(key: string, controller: PlaybackArbiterController): void {
  controllers.set(key, controller)
  bindGlobalActions()
}

/** 兼容别名：registerPlayer 之前媒体键注册入口，media-session 分发测试仍在用。
 *  只注册媒体键能力的调用方不会被仲裁规则调用（规则执行要求完整 controller）。 */
export function bindMediaSessionController(
  key: string,
  controller: MediaSessionPlayerController,
): void {
  registerPlayer(key, controller as PlaybackArbiterController)
}

/** 让位：exceptKey 以外的播放器按规则表让位（只打扰 isActive 的对方）。 */
export function pauseOthers(exceptKey: string): void {
  const row = YIELD_RULES[exceptKey]
  if (!row) return
  for (const other of Object.keys(row)) {
    yieldTo(exceptKey, other)
  }
}

/** 单条让位规则：focus 要出声，other 按 YIELD_RULES[focus][other] 让位。 */
export function yieldTo(focus: string, other: string): void {
  if (other === focus) return
  const action = YIELD_RULES[focus]?.[other]
  if (!action) return
  const controller = controllers.get(other)
  if (!controller || !controller.isActive()) return
  if (action === 'stop') controller.stop()
  else controller.pause()
}

/** 全部真暂停（boss-key：真停引擎 + MediaSession / store 同步在 controller 内自理）。 */
export function pauseAll(): void {
  for (const controller of controllers.values()) {
    controller.pause()
  }
}

/** 接管焦点：按规则表让其它播放器让位 + Media Session 路由指向自己。 */
export function requestFocus(key: string): void {
  pauseOthers(key)
  activateMediaSession(key)
}

export function activateMediaSession(key: string): void {
  if (controllers.has(key)) activeKey = key
}

export function deactivateMediaSession(key: string): void {
  if (activeKey === key) activeKey = null
}

export function getActiveMediaSessionKey(): string | null {
  return activeKey
}

export function resetMediaSessionDispatcherForTests(): void {
  activeKey = null
  controllers.clear()
  bound = false
}
