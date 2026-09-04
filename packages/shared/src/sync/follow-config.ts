// TV 跟随配置（慢通道）：desktop 把「播放/音乐/外观偏好」发布到 WebDAV 的一个小
// JSON 文件，TV 启动 + 回前台时拉取应用。TV 定位为纯跟随端——这些偏好不在 TV 上
// 提供 编辑入口，统一以桌面端为准（简洁优先，见 docs 期规划）。
//
// 刻意不放进 ConfigTransferPayload（配对通道）：那个是「一次性引导」，这里要的是
// 「配对之后桌面端改了设置，TV 也能跟上」。文件不含任何凭据（WebDAV 配置本身即
// 访问凭据），明文 JSON 即可；字段全部用 string 宽类型 + 应用端校验，避免
// shared/sync 反向依赖 video/music 模块图。
/** 远端文件名（放在 WebDAV remotePath 目录下，与 zplayer-sync.json 同级） */
export const TV_FOLLOW_FILENAME = 'zplayer-tv-follow.json'

export interface TvFollowConfig {
  v: 1
  /** 发布时间戳（ms）。TV 端目前不比较新旧，留作调试与将来冲突检测 */
  exportedAt: number
  theme: {
    /** 主题色 value（settingStore.themeColorValue 合法值之一） */
    color: string
    /** 'light' | 'dark' | 'system' */
    mode: string
  }
  player: {
    autoPlayNext: boolean
    autoSkipIntroOutro: boolean
    adStripEnabled: boolean
    skipHeadSeconds: number
    skipEndSeconds: number
    defaultPlaybackRate: number
  }
  music: {
    /** MusicQuality：'low' | 'standard' | 'high' | 'super' */
    preferredQuality: string
    /** PlayMode：'sequence' | 'random' | 'single' | 'loop' */
    playMode: string
  }
}

/** 容错解析：格式不对/版本不识别一律返回 null（TV 端静默跳过，不影响本机状态） */
export function parseTvFollowConfig(raw: string | null | undefined): TvFollowConfig | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const obj = parsed as Record<string, unknown>
  if (obj.v !== 1) return null
  const theme = (obj.theme && typeof obj.theme === 'object') ? obj.theme as Record<string, unknown> : null
  const player = (obj.player && typeof obj.player === 'object') ? obj.player as Record<string, unknown> : null
  const music = (obj.music && typeof obj.music === 'object') ? obj.music as Record<string, unknown> : null
  if (!theme || !player || !music) return null
  const bool = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback
  const num = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback
  const str = (value: unknown) => typeof value === 'string' ? value : ''
  return {
    v: 1,
    exportedAt: num(obj.exportedAt, 0),
    theme: { color: str(theme.color), mode: str(theme.mode) },
    player: {
      autoPlayNext: bool(player.autoPlayNext, true),
      autoSkipIntroOutro: bool(player.autoSkipIntroOutro, false),
      adStripEnabled: bool(player.adStripEnabled, false),
      skipHeadSeconds: num(player.skipHeadSeconds, 0),
      skipEndSeconds: num(player.skipEndSeconds, 0),
      defaultPlaybackRate: num(player.defaultPlaybackRate, 1),
    },
    music: {
      preferredQuality: str(music.preferredQuality),
      playMode: str(music.playMode),
    },
  }
}
