<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { NEmpty, NModal, NSelect, NSpin } from 'naive-ui'
import type { MusicSong, MvDetail } from '@zplayer/shared/music'
import { getMusicAdapter } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useAudioPlayer } from '@/audio/useAudioPlayer'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

const show = defineModel<boolean>('show', { default: false })
const props = withDefaults(defineProps<{
  song: MusicSong
  /** 宿主切换 song 时不关闭弹窗而是就地加载新 MV（MV 网格类宿主用；默认关闭） */
  followSong?: boolean
}>(), { followSong: false })

const player = useMusicPlayer()
const audioPlayer = useAudioPlayer()

const loading = ref(false)
const detail = ref<MvDetail | null>(null)
const quality = ref('')
/** 加载/解析失败时填入，供空状态分支渲染；保留弹窗由用户手动关闭 */
const errorMessage = ref('')
const videoRef = ref<HTMLVideoElement | null>(null)
/** 打开弹窗时音乐是否在播，关闭时据此恢复 */
const wasPlaying = ref(false)
/** 直链带 wsSecret/wsTime 签名有时效，过期时自动重取一次 */
let retriedOnOpen = false

/** 空状态文案：loading 结束且 currentUrl 为空时展示。区分失败类型给用户可读原因。 */
const emptyText = computed(() => {
  if (errorMessage.value) return errorMessage.value
  return '该 MV 暂无可播放地址（可能为 VIP / 区域限制 / 版权下架）'
})

const qualityOptions = computed(() => {
  return Object.keys(detail.value?.urls || {})
    .sort((a, b) => Number(b) - Number(a))
    .map(q => ({ label: `${q}P`, value: q }))
})

const currentUrl = computed(() => detail.value?.urls?.[quality.value] || '')

/** 释放视频：脱离 DOM 的 media element 不会自动暂停，必须显式停掉，否则留下继续出声的僵尸音轨 */
function releaseVideo() {
  const video = videoRef.value
  if (video) {
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
}

async function openFlow() {
  // 新声音源让位：音乐（含 Media Session 同步）+ TTS + 听书 audiobook
  wasPlaying.value = player.pauseForOverlay()
  if (audioPlayer.currentEpisode.value) audioPlayer.stop()
  retriedOnOpen = false
  await loadDetail()
}

function closeFlow() {
  releaseVideo()
  if (wasPlaying.value) {
    wasPlaying.value = false
    void player.resumeForOverlay()
  }
  detail.value = null
  quality.value = ''
  errorMessage.value = ''
}

// immediate：宿主可能在挂载瞬间就传 show=true（先设 song 再设 show 的网格卡片），
// 非 immediate 的 watch 会错过这次打开，导致 loadDetail 不执行、弹窗空白
watch(show, (v) => {
  void v ? openFlow() : closeFlow()
}, { immediate: true })

// 宿主切换目标 MV/歌曲：followSong 宿主（MV 网格）就地换载新 MV；
// 否则关闭（歌曲切换交给播放器接管，避免音频叠播）
watch(() => `${props.song.source}:${props.song.id}`, () => {
  if (!show.value) return
  if (props.followSong) {
    void openFlow()
  }
  else {
    wasPlaying.value = false
    show.value = false
  }
})

// 宿主带 show=true 卸载（路由离开/条目消失）时走不到 closeFlow，这里兜底
onUnmounted(() => {
  releaseVideo()
  if (wasPlaying.value) {
    wasPlaying.value = false
    void player.resumeForOverlay()
  }
})

async function loadDetail() {
  const mvId = props.song.mvId
  if (!mvId) return
  loading.value = true
  errorMessage.value = ''
  // 换载/重取场景：先停掉旧视频再清数据，避免旧视频音轨与新 MV 叠播
  releaseVideo()
  detail.value = null
  quality.value = ''
  try {
    const adapter = getMusicAdapter(props.song.source)
    const d = await adapter?.getMvDetail?.(mvId)
    if (!d || !Object.keys(d.urls).length) {
      errorMessage.value = '该 MV 暂无可播放地址（可能为 VIP / 区域限制 / 版权下架）'
      return
    }
    detail.value = d
    quality.value = Object.keys(d.urls).sort((a, b) => Number(b) - Number(a))[0] || ''
  }
  catch (e: any) {
    errorMessage.value = e?.message || 'MV 获取失败，请稍后重试'
  }
  finally {
    loading.value = false
  }
}

/** 切换清晰度：换 src 前记录进度，loadedmetadata 后 seek 回去 */
function onQualityChange(q: string) {
  const video = videoRef.value
  const time = video?.currentTime || 0
  quality.value = q
  void nextTick(() => {
    const el = videoRef.value
    if (!el || time <= 0) return
    if (el.readyState >= 1) el.currentTime = time
    else el.addEventListener('loadedmetadata', () => { el.currentTime = time }, { once: true })
  })
}

function onVideoError() {
  if (!show.value) return
  if (!retriedOnOpen) {
    // 签名过期场景：重新拉一次详情换新直链
    retriedOnOpen = true
    void loadDetail()
    return
  }
  showToast({ title: 'MV 加载失败，请稍后重试', icon: 'error' })
}
</script>

<template>
  <n-modal
    v-model:show="show"
    preset="card"
    class="mv-player-modal"
    :title="detail?.name || song.title || 'MV'"
    :style="{ maxWidth: '900px', width: '90vw' }"
  >
    <div class="mv-player">
      <div v-if="loading" class="mv-loading">
        <n-spin size="medium" />
        <span>正在获取 MV…</span>
      </div>
      <template v-else-if="currentUrl">
        <div class="mv-video-wrap">
          <video
            ref="videoRef"
            class="mv-video"
            :src="currentUrl"
            controls
            autoplay
            playsinline
            @error="onVideoError"
          />
        </div>
        <div class="mv-meta">
          <span class="mv-artist">{{ detail?.artist || song.artist }}</span>
          <n-select
            v-if="qualityOptions.length > 1"
            class="mv-quality"
            :value="quality"
            :options="qualityOptions"
            size="tiny"
            :title="'清晰度'"
            @update:value="onQualityChange"
          />
        </div>
      </template>
      <div v-else class="mv-empty">
        <n-empty :description="emptyText" />
      </div>
    </div>
  </n-modal>
</template>

<style scoped>
.mv-player { min-height: 200px; }
.mv-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 200px;
  color: var(--text-muted);
  font-size: 13px;
}
.mv-video-wrap {
  background: #000;
  border-radius: 8px;
  overflow: hidden;
}
.mv-video {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
}
.mv-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
}
.mv-artist {
  font-size: 13px;
  color: var(--text-muted);
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mv-quality { width: 96px; flex: none; }
.mv-empty { padding: 40px 0; }
</style>
