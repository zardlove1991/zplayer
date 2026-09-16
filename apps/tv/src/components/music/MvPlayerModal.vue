<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { NButton, NModal, NSpin } from 'naive-ui'
import type { MusicSong, MvDetail } from '@zplayer/shared/music'
import { getMusicAdapter } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { proxyUrl } from '@/api/http'

const show = defineModel<boolean>('show', { default: false })
const props = withDefaults(defineProps<{
  song: MusicSong
  followSong?: boolean
}>(), { followSong: false })

const player = useMusicPlayer()
const loading = ref(false)
const detail = ref<MvDetail | null>(null)
const quality = ref('')
const videoRef = ref<HTMLVideoElement | null>(null)
const wasPlaying = ref(false)
let retriedOnOpen = false
let flowSequence = 0
let activeFlowId: number | null = null

const qualityOptions = computed(() => Object.keys(detail.value?.urls || {})
  .sort((a, b) => Number(b) - Number(a)))
const currentUrl = computed(() => detail.value?.urls?.[quality.value] || '')

function releaseVideo() {
  const video = videoRef.value
  if (!video) return
  video.pause()
  video.removeAttribute('src')
  video.load()
}

async function loadDetail(flowId: number) {
  if (!props.song.mvId) return
  const source = props.song.source
  const mvId = props.song.mvId
  loading.value = true
  releaseVideo()
  detail.value = null
  try {
    const adapter = getMusicAdapter(source)
    const result = await adapter?.getMvDetail?.(mvId)
    if (activeFlowId !== flowId) return
    if (!result || !Object.keys(result.urls).length) throw new Error('MV 无可播放地址')
    detail.value = result
    quality.value = Object.keys(result.urls).sort((a, b) => Number(b) - Number(a))[0] || ''
  }
  catch (error: any) {
    if (activeFlowId !== flowId) return
    showToast({ title: error?.message || 'MV 获取失败', icon: 'error' })
    show.value = false
  }
  finally {
    if (activeFlowId === flowId) loading.value = false
  }
}

async function openFlow() {
  const flowId = ++flowSequence
  activeFlowId = flowId
  wasPlaying.value = player.pauseForOverlay()
  retriedOnOpen = false
  await loadDetail(flowId)
}

function closeFlow() {
  activeFlowId = null
  releaseVideo()
  if (wasPlaying.value) {
    wasPlaying.value = false
    void player.resumeForOverlay()
  }
  detail.value = null
  quality.value = ''
}

// 不能写 `void visible ? a() : b()`：void 优先级高于 ?:，恒走 else（打开时永不加载详情）
watch(show, (visible) => {
  if (visible) void openFlow()
  else closeFlow()
}, { immediate: true })

watch(() => `${props.song.source}:${props.song.id}`, () => {
  if (!show.value) return
  if (props.followSong) void openFlow()
  else show.value = false
})

onUnmounted(() => {
  activeFlowId = null
  releaseVideo()
  if (wasPlaying.value) {
    wasPlaying.value = false
    void player.resumeForOverlay()
  }
})

function switchQuality(nextQuality: string) {
  const video = videoRef.value
  const time = video?.currentTime || 0
  quality.value = nextQuality
  void nextTick(() => {
    const element = videoRef.value
    if (!element || time <= 0) return
    if (element.readyState >= 1) element.currentTime = time
    else element.addEventListener('loadedmetadata', () => element.currentTime = time, { once: true })
  })
}

function onVideoError() {
  if (!show.value) return
  if (!retriedOnOpen) {
    retriedOnOpen = true
    if (activeFlowId !== null) void loadDetail(activeFlowId)
    return
  }
  showToast({ title: 'MV 加载失败，请稍后重试', icon: 'error' })
}
</script>

<template>
  <n-modal
    v-model:show="show"
    preset="card"
    class="tv-mv-modal"
    :title="detail?.name || song.title || 'MV'"
    :style="{ width: 'min(960px, 92vw)' }"
  >
    <div class="mv-player">
      <div v-if="loading" class="mv-loading">
        <n-spin size="medium" />
        <span>正在获取 MV</span>
      </div>

      <template v-else-if="currentUrl">
        <div class="video-wrap">
          <video
            ref="videoRef"
            v-tv-focus
            :src="proxyUrl(currentUrl)"
            controls
            autoplay
            playsinline
            @error="onVideoError"
          />
        </div>
        <div class="mv-meta">
          <span class="mv-name">{{ detail?.artist || song.artist }}</span>
          <div v-if="qualityOptions.length > 1" class="quality-row">
            <n-button
              v-for="item in qualityOptions"
              :key="item"
              size="small"
              v-tv-focus
              :type="quality === item ? 'primary' : 'default'"
              @click="switchQuality(item)"
            >{{ item }}P</n-button>
          </div>
        </div>
      </template>
      <div v-else class="mv-loading">暂无可播放地址</div>
    </div>

    <template #footer>
      <div class="modal-footer">
        <n-button v-tv-focus @click="show = false">关闭</n-button>
      </div>
    </template>
  </n-modal>
</template>

<style scoped>
.mv-player {
  min-height: 220px;
}
.mv-loading {
  min-height: 220px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--text-muted);
  font-size: 13px;
}
.video-wrap {
  overflow: hidden;
  border-radius: var(--radius-md);
  background: #000;
}
.video-wrap video {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
}
.mv-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 12px;
}
.mv-name {
  min-width: 0;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 13px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.quality-row {
  display: flex;
  flex-shrink: 0;
  gap: 6px;
}
.modal-footer {
  display: flex;
  justify-content: flex-end;
}
</style>
