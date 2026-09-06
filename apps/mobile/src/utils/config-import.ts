// 移动端配置一键导入：桌面端生成加密配置（zpcfg2）→ APP 扫码 / H5 粘贴 → 自动解密写入各 store。
import { decodeConfigTransfer } from '@zplayer/shared/sync'
import { useSettingStore } from '@zplayer/shared/video'
import { useAiStore } from '@zplayer/shared/ai'
import { isWebDAVConfigured } from '@zplayer/shared/core'
import { scheduleDataSync } from '@/utils/webdav'
import { loadAggregatePluginFromWebDAV } from '@/utils/aggregate-plugin'

const WEBDAV_STORAGE_KEY = 'zplayer-webdav-config'
const GITHUB_STORAGE_KEY = 'zplayer-github-config'

/** 解析二维码/粘贴内容并写入本地配置，返回导入结果摘要。 */
export async function importConfigFromQR(raw: string): Promise<string> {
  const payload = await decodeConfigTransfer(raw)
  const settingStore = useSettingStore()
  const imported: string[] = []

  if (payload.webdav?.url) {
    settingStore.webdavConfig = payload.webdav
    uni.setStorageSync(WEBDAV_STORAGE_KEY, payload.webdav)
    imported.push('WebDAV')
  }

  if (payload.github?.token) {
    settingStore.githubConfig = payload.github
    uni.setStorageSync(GITHUB_STORAGE_KEY, payload.github)
    imported.push('GitHub')
  }
  // 只有目标后端配置真正导入成功才切后端，避免切过去后同步整体停摆
  if (payload.syncBackend === 'gist' && settingStore.githubConfig.token) {
    settingStore.syncBackend = 'gist'
  }

  if (payload.aggregatePlugin) {
    settingStore.updateAggregatePlugin({
      enabled: payload.aggregatePlugin.enabled,
      filename: payload.aggregatePlugin.filename || settingStore.aggregatePlugin.filename,
    })
    imported.push('聚合插件')
  }

  if (payload.tmdbApiKey) {
    settingStore.tmdbApiKey = payload.tmdbApiKey
    imported.push('TMDB')
  }

  if (payload.ai?.baseURL) {
    const aiStore = useAiStore()
    if (payload.ai.presetId) {
      aiStore.applyPreset(payload.ai.presetId)
    }
    aiStore.setConfig({
      baseURL: payload.ai.baseURL,
      model: payload.ai.model,
      apiKey: payload.ai.apiKey,
    })
    imported.push('AI')
  }

  scheduleDataSync()

  let aggregateNote = ''
  if (payload.aggregatePlugin?.enabled && isWebDAVConfigured(settingStore.webdavConfig)) {
    try {
      const result = await loadAggregatePluginFromWebDAV()
      const a = result.added
      aggregateNote = `，聚合插件已加载（小说+${a.novel} 漫画+${a.comic} 视频+${a.video} 直播+${a.live} 音乐+${a.music}）`
    }
    catch {
      aggregateNote = '，聚合插件拉取失败，请稍后重试'
    }
  }

  return `已导入 ${imported.join(' / ')}${aggregateNote}`
}
