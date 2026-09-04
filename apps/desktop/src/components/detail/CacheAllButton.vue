<script setup lang="ts">
import { ref } from 'vue'
import { useVideoCache } from '@/composables/useVideoCache'
import { deriveEpisodeKey } from '@/utils/video-cache'
import { useFilm, useSiteStore } from '@zplayer/shared/video'
import type { CmsVideoDetail } from '@zplayer/shared/video'
import { useMessage } from 'naive-ui'
import { showModal } from '@zplayer/app-core/uni-shim/ui'

// 详情页「缓存全部」按钮（desktop 专属：Electron 有本地下载能力，TV 无）。
// 期 2 共享化 Detail.vue 时从其脚本块拆出——共享 Detail 通过
// AppPlatformConfig.videoCache 注入本组件，TV 不注入即不渲染。
// 样式沿用共享 Detail 的 scoped .cache-all-btn（父作用域样式可命中子组件根节点）。

const props = defineProps<{
  detail: CmsVideoDetail
  activeFlagIndex: number
  episodes: Array<{ index: number, name: string, url: string }>
}>()

const message = useMessage()
const cache = useVideoCache()
const siteStore = useSiteStore()
const { getPlayUrl } = useFilm()

const cachingAll = ref(false)

async function resolvePlayUrl(playFlag: string, urlPart: string): Promise<string> {
  if (/\.(?:m3u8|mp4|flv|mkv|webm)/i.test(urlPart)) return urlPart
  if (!siteStore.currentSite) return urlPart
  try {
    const results = await getPlayUrl(playFlag, urlPart)
    if (results.length) return results[0].url
  }
  catch (e) {
    console.warn(`[detail-cache] resolvePlayUrl 失败: ${(e as Error).message}`)
  }
  return urlPart
}

async function onClick() {
  if (cachingAll.value) return
  const siteId = siteStore.currentSiteId || ''
  if (cache.isBatchRunning(siteId, props.detail.id)) {
    message.info('该剧正在批量下载')
    return
  }
  // showCancel 必传:app-core showModal 缺省走 alert + resolve(true),确认框会退化成不可拒绝的通知
  if (props.episodes.length > 20 && !(await showModal({ content: `共 ${props.episodes.length} 集，预计占用较多存储空间，确认下载？`, showCancel: true }))) return

  cachingAll.value = true
  try {
    const flag = props.detail.playFlags[props.activeFlagIndex] || ''
    const resolved = await Promise.all(props.episodes.map(async (ep) => {
      const finalPlayUrl = await resolvePlayUrl(flag, ep.url)
      return { ep, finalPlayUrl }
    }))
    const inputs = resolved.map(({ ep, finalPlayUrl }) => ({
      siteId,
      videoId: props.detail.id,
      videoName: props.detail.name || '',
      epIndex: ep.index,
      epName: ep.name || `第${ep.index + 1}集`,
      epKey: deriveEpisodeKey({ epIndex: ep.index, playFlag: flag }),
      playFlag: flag,
      playUrl: finalPlayUrl,
      pic: props.detail.pic,
    }))
    const results = await cache.batchDownload(inputs, {
      showKey: `${siteId}::${props.detail.id}`,
    })
    const ok = results.filter(r => r.ok).length
    if (ok > 0) message.success(`已开始下载 ${ok} 集`)
    const fail = results.length - ok
    if (fail > 0) message.warning(`${fail} 集暂不支持缓存`)
  }
  finally {
    cachingAll.value = false
  }
}
</script>

<template>
  <button
    class="cache-all-btn"
    :disabled="cachingAll || !episodes.length"
    @click="onClick"
  >
    {{ cachingAll ? '解析中...' : '缓存全部' }}
  </button>
</template>
