<script setup lang="ts">
import { computed } from 'vue'
import { useVideoCache, CANCELLED_REASON } from '@/composables/useVideoCache'
import { useVideoCacheStore } from '@/stores/video-cache'
import { deriveEpisodeKey } from '@/utils/video-cache'
import { useFilm, useSiteStore } from '@zplayer/shared/video'
import type { CmsVideoDetail } from '@zplayer/shared/video'
import { useMessage } from 'naive-ui'

// 详情页单集缓存角标按钮（desktop 专属：Electron 有本地下载能力，TV 无）。
// 期 2 共享化 Detail.vue 时从其脚本块拆出——共享 Detail 通过
// AppPlatformConfig.videoCache 注入本组件，TV 不注入即不渲染。
// 样式沿用共享 Detail 的 scoped .ep-cache（父作用域样式可命中子组件根节点）。

const props = defineProps<{
  detail: CmsVideoDetail
  activeFlagIndex: number
  ep: { index: number, name: string, url: string }
}>()

const message = useMessage()
const cache = useVideoCache()
const cacheStore = useVideoCacheStore()
const siteStore = useSiteStore()
const { getPlayUrl } = useFilm()

const epKey = computed(() =>
  deriveEpisodeKey({ epIndex: props.ep.index, playFlag: props.detail.playFlags[props.activeFlagIndex] || '' }),
)

const entry = computed(() =>
  cacheStore.lookup(siteStore.currentSiteId || '', props.detail.id, epKey.value),
)

const meta = computed(() => {
  const e = entry.value
  if (!e) return { icon: '⬇', cls: '', title: '缓存此集' }
  switch (e.status) {
    case 'completed':
      return { icon: '✓', cls: 'done', title: '已缓存' }
    case 'downloading':
      return { icon: '…', cls: 'busy', title: '下载中，点击暂停' }
    case 'queued':
      return { icon: '…', cls: 'busy', title: '排队中' }
    case 'partial':
      return { icon: '↻', cls: 'partial', title: '未完成，点击继续' }
    default:
      return { icon: '⬇', cls: '', title: '缓存此集' }
  }
})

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
  const flag = props.detail.playFlags[props.activeFlagIndex] || ''
  const siteId = siteStore.currentSiteId || ''
  const e = entry.value
  if (e?.status === 'downloading') {
    cache.cancel(siteId, props.detail.id, epKey.value)
    message.info('已暂停下载，可稍后继续')
    return
  }
  if (e?.status === 'completed') {
    message.info('该集已缓存')
    return
  }

  const finalPlayUrl = await resolvePlayUrl(flag, props.ep.url)
  const result = await cache.download({
    siteId,
    videoId: props.detail.id,
    videoName: props.detail.name || '',
    epIndex: props.ep.index,
    epName: props.ep.name || `第${props.ep.index + 1}集`,
    epKey: deriveEpisodeKey({ epIndex: props.ep.index, playFlag: flag }),
    playFlag: flag,
    playUrl: finalPlayUrl,
    pic: props.detail.pic,
  })
  if (result.ok) {
    message.success('已加入下载')
  }
  else if (result.reason !== CANCELLED_REASON) {
    message.error(result.reason)
  }
}
</script>

<template>
  <button
    class="ep-cache"
    :class="meta.cls"
    :title="meta.title"
    @click.stop="onClick"
  >
    {{ meta.icon }}
  </button>
</template>
