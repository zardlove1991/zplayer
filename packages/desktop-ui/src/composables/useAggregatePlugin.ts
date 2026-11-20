// 聚合插件模块单例（2026-11-20 整合 spec §4.4）：AggregatePluginSettings（内容源 hub）
// 与 SyncSettings（同步与分享 hub，保存 WebDAV 后自动重拉）共享同一份状态与逻辑，
// 跨 hub 行为等价抽出前的同组件语义。逻辑逐行搬运自旧 SyncSettings 聚合块。
import { computed, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { useSettingStore } from '@zplayer/shared/video'
import { isWebDAVConfigured } from '@zplayer/shared/core'
import { useNovelSourceHealth } from '@zplayer/shared/novel'
import { useComicSourceHealth } from '@zplayer/shared/comic'
import { DEFAULT_AGGREGATE_FILENAME, loadAggregatePlugin } from '@/utils/aggregate-plugin'

const enabled = ref(false)
const filename = ref(DEFAULT_AGGREGATE_FILENAME)
const loading = ref(false)
const message = ref('')
let initialized = false

/** 测试隔离：清单例初始化标志与状态 */
export function resetAggregatePluginForTest() {
  initialized = false
  enabled.value = false
  filename.value = DEFAULT_AGGREGATE_FILENAME
  loading.value = false
  message.value = ''
}

export function useAggregatePlugin() {
  const settingStore = useSettingStore()
  const toast = useMessage()
  if (!initialized) {
    enabled.value = settingStore.aggregatePlugin.enabled
    filename.value = settingStore.aggregatePlugin.filename || DEFAULT_AGGREGATE_FILENAME
    initialized = true
  }

  const lastText = computed(() => {
    const t = settingStore.aggregatePlugin.lastLoadedAt
    if (!t) return '从未加载'
    const diff = Date.now() - t
    if (diff < 60000) return '刚刚'
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
    return `${Math.floor(diff / 86400000)} 天前`
  })

  function toggle(value: boolean) {
    enabled.value = value
    settingStore.updateAggregatePlugin({ enabled: value })
    if (value && isWebDAVConfigured(settingStore.webdavConfig)) load()
  }

  async function save() {
    settingStore.updateAggregatePlugin({
      enabled: enabled.value,
      filename: filename.value.trim() || DEFAULT_AGGREGATE_FILENAME,
    })
    if (settingStore.aggregatePlugin.enabled && isWebDAVConfigured(settingStore.webdavConfig)) {
      await load()
      return
    }
    toast.success('聚合插件设置已保存')
  }

  async function load() {
    if (!isWebDAVConfigured(settingStore.webdavConfig)) {
      toast.error('请先配置 WebDAV 数据同步')
      return
    }
    loading.value = true
    message.value = ''
    try {
      const result = await loadAggregatePlugin(settingStore.webdavConfig, filename.value.trim() || DEFAULT_AGGREGATE_FILENAME)
      const a = result.added
      const t = result.total
      const text = `小说 +${a.novel}/${t.novel} · 漫画 +${a.comic}/${t.comic} · 视频 +${a.video}/${t.video} · 直播 +${a.live}/${t.live} · 音乐 +${a.music}/${t.music}`
      message.value = `导入成功：${text}（跳过 ${result.skipped.novel + result.skipped.comic + result.skipped.video + result.skipped.live + result.skipped.music} 个已存在）`
      toast.success(`导入成功：${text}`)
      // 手动导入后补检新源健康（对齐 App.vue 自动刷新路径；fillStaleOnly 只测缺失/过期，老源不重测）
      if (a.novel > 0) {
        useNovelSourceHealth().checkAllInBackground()
          .catch(e => console.warn('[novel-health] post-import check failed:', e))
      }
      if (a.comic > 0) {
        useComicSourceHealth().checkAllInBackground()
          .catch(e => console.warn('[comic-health] post-import check failed:', e))
      }
    }
    catch (e: any) {
      message.value = e?.message || '导入失败'
      toast.error(`导入失败：${e?.message || '未知错误'}`)
    }
    finally {
      loading.value = false
    }
  }

  /** 保存 WebDAV 配置后的自动重拉（旧 SyncSettings.saveWebDAVConfig 尾行语义） */
  async function loadIfEnabled() {
    if (settingStore.aggregatePlugin.enabled && isWebDAVConfigured(settingStore.webdavConfig)) await load()
  }

  return { enabled, filename, loading, message, lastText, toggle, save, load, loadIfEnabled }
}
