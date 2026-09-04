import { isWebDAVConfigured } from '@zplayer/shared/core'
import { TV_FOLLOW_FILENAME, parseTvFollowConfig } from '@zplayer/shared/sync'
import type { TvFollowConfig } from '@zplayer/shared/sync'
import { themeColorOptions, usePlayerStore, useSettingStore } from '@zplayer/shared/video'
import { PLAY_MODE_ORDER, useMusicStore } from '@zplayer/shared/music'
import type { MusicQuality, PlayMode } from '@zplayer/shared/music'
import { getWebDAVText } from '../utils/webdav'

// TV 跟随配置（WebDAV 慢通道）：启动 + 回前台时拉取 desktop 发布的偏好快照并应用。
// TV 定位纯跟随端——主题色、显示模式、视频播放行为、音乐音质/播放模式一律以桌面端
// 为准，本机不提供这些编辑入口；刻意排除的字段：
// - musicStore.volume：客厅硬件/习惯绑定，留本机（设置页可调）
// - webdavConfig / aggregatePlugin：配对通道一次性导入，跟随文件不含凭据
// 拉取失败静默（TV 继续用上一次状态），30s 节流防 focus 抖动打爆 WebDAV。

const THEME_MODES = ['light', 'dark', 'system'] as const
const MUSIC_QUALITIES: MusicQuality[] = ['low', 'standard', 'high', 'super']
const PULL_THROTTLE_MS = 30_000

let lastPullAt = 0

function applyFollowed(config: TvFollowConfig) {
  const settingStore = useSettingStore()
  const playerStore = usePlayerStore()
  const musicStore = useMusicStore()

  if (config.theme.color
    && config.theme.color !== settingStore.themeColorValue
    && themeColorOptions.some(option => option.value === config.theme.color)) {
    settingStore.setThemeColor(config.theme.color)
  }
  if ((THEME_MODES as readonly string[]).includes(config.theme.mode)
    && config.theme.mode !== settingStore.themeMode) {
    settingStore.setThemeMode(config.theme.mode as (typeof THEME_MODES)[number])
  }

  playerStore.autoPlayNext = config.player.autoPlayNext
  playerStore.autoSkipIntroOutro = config.player.autoSkipIntroOutro
  playerStore.adStripEnabled = config.player.adStripEnabled
  playerStore.skipHeadSeconds = config.player.skipHeadSeconds
  playerStore.skipEndSeconds = config.player.skipEndSeconds
  playerStore.defaultPlaybackRate = config.player.defaultPlaybackRate

  if ((MUSIC_QUALITIES as string[]).includes(config.music.preferredQuality)) {
    musicStore.setPreferredQuality(config.music.preferredQuality as MusicQuality)
  }
  if ((PLAY_MODE_ORDER as string[]).includes(config.music.playMode)) {
    musicStore.setPlayMode(config.music.playMode as PlayMode)
  }
}

export async function applyFollowedConfig(options: { force?: boolean } = {}) {
  const settingStore = useSettingStore()
  if (!isWebDAVConfigured(settingStore.webdavConfig)) return
  const now = Date.now()
  if (!options.force && now - lastPullAt < PULL_THROTTLE_MS) return
  lastPullAt = now
  try {
    const raw = await getWebDAVText(settingStore.webdavConfig, TV_FOLLOW_FILENAME)
    const config = parseTvFollowConfig(raw)
    if (!config) return
    applyFollowed(config)
  }
  catch (error) {
    console.warn('[tv-follow] pull failed:', error)
  }
}
