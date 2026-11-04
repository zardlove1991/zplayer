import { watch } from 'vue'
import { usePlayerStore, useSettingStore } from '@zplayer/shared/video'
import { useMusicStore } from '@zplayer/shared/music'
import { isWebDAVConfigured } from '@zplayer/shared/core'
import { TV_FOLLOW_FILENAME } from '@zplayer/shared/sync'
import type { TvFollowConfig } from '@zplayer/shared/sync'
import { putWebDAVText } from '@/utils/webdav'

// TV 跟随配置发布器（desktop → WebDAV 慢通道）。
// TV 端是纯跟随端：播放/音乐/外观偏好以桌面端为准。本发布器把偏好快照写到
// WebDAV 的 zplayer-tv-follow.json，TV 启动 + 回前台时拉取应用。
//
// 流量纪律（坚果云 1GB/月）：只在偏好真正变化时上传——防抖合并 + 与上次发布
// 内容比对（exportedAt 不参与比对）；文件 <1KB，正常使用一天放量可忽略。
export function useTvFollowPublisher() {
  const settingStore = useSettingStore()
  const playerStore = usePlayerStore()
  const musicStore = useMusicStore()

  let lastPublishedPrefs = ''
  let timer: number | null = null

  function buildPrefs() {
    return {
      theme: {
        color: settingStore.themeColorValue,
        mode: settingStore.themeMode,
      },
      player: {
        autoPlayNext: playerStore.autoPlayNext,
        autoSkipIntroOutro: playerStore.autoSkipIntroOutro,
        adStripEnabled: playerStore.adStripEnabled,
        skipHeadSeconds: playerStore.skipHeadSeconds,
        skipEndSeconds: playerStore.skipEndSeconds,
        defaultPlaybackRate: playerStore.defaultPlaybackRate,
      },
      music: {
        preferredQuality: musicStore.preferredQuality,
        playMode: musicStore.playMode,
      },
    }
  }

  async function publish(force = false) {
    const config = settingStore.webdavConfig
    if (!isWebDAVConfigured(config)) return
    const prefs = buildPrefs()
    const stable = JSON.stringify(prefs)
    if (!force && stable === lastPublishedPrefs) return
    const payload: TvFollowConfig = { v: 1, exportedAt: Date.now(), ...prefs }
    try {
      await putWebDAVText(config, TV_FOLLOW_FILENAME, JSON.stringify(payload))
      lastPublishedPrefs = stable
    }
    catch (error) {
      // 发布失败只留痕：TV 端拉不到文件就继续用上一次状态，不影响桌面端使用
      console.warn('[tv-follow] publish failed:', error)
    }
  }

  function schedulePublish() {
    if (timer != null) window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = null
      void publish()
    }, 3000)
  }

  // 偏好变化 → 防抖发布；WebDAV 配置变化（改密码/换账号）→ 立即重发
  watch(() => JSON.stringify(buildPrefs()), schedulePublish)
  watch(() => settingStore.webdavConfig, () => { void publish(true) })

  // 启动先发一次，保证 TV 配对后第一次拉取就有跟随文件
  void publish(true)
}
