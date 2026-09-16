<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { NEmpty, NModal, NSelect, NSpin } from 'naive-ui'
import type { MusicSong, MvDetail } from '@zplayer/shared/music'
import { getBilibiliMvFallback, getMusicAdapter } from '@zplayer/shared/music'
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
/** 非 'netease' 源标记（当前仅 'B站' 兜底源），显示在元信息区 */
const sourceLabel = ref('')
/** 加载/解析失败时填入，供空状态分支渲染；保留弹窗由用户手动关闭 */
const errorMessage = ref('')
/** loading 文案：进入 B 站兜底后提示换源，避免用户以为卡死 */
const loadingText = ref('正在获取 MV…')
const videoRef = ref<HTMLVideoElement | null>(null)
/** 打开弹窗时音乐是否在播，关闭时据此恢复 */
const wasPlaying = ref(false)
/** 直链带 wsSecret/wsTime 签名有时效，过期时自动重取一次 */
let retriedOnOpen = false

/** 空状态文案：loading 结束且 currentUrl 为空时展示。区分失败类型给用户可读原因。 */
const emptyText = computed(() => {
  if (errorMessage.value) return errorMessage.value
  return `该 MV 暂无可播放地址（mvId=${props.song.mvId ?? '空'}，源=${props.song.source}）`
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
  sourceLabel.value = ''
  errorMessage.value = ''
  loadingText.value = '正在获取 MV…'
}

// immediate：宿主可能在挂载瞬间就传 show=true（先设 song 再设 show 的网格卡片），
// 非 immediate 的 watch 会错过这次打开，导致 loadDetail 不执行、弹窗空白。
// 注意不能写 `void v ? a() : b()`：void 优先级高于 ?:，会恒走 else 分支（打开时永不加载）。
watch(show, (v) => {
  if (v) void openFlow()
  else closeFlow()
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
  console.log('[mv-modal] loadDetail:', props.song.source, '| mvId =', JSON.stringify(mvId), '| title =', props.song.title)
  if (!mvId) return
  loading.value = true
  errorMessage.value = ''
  sourceLabel.value = ''
  loadingText.value = '正在获取 MV…'
  // 换载/重取场景：先停掉旧视频再清数据，避免旧视频音轨与新 MV 叠播
  releaseVideo()
  detail.value = null
  quality.value = ''
  try {
    const adapter = getMusicAdapter(props.song.source)
    const d = await adapter?.getMvDetail?.(mvId)
    if (!d || !Object.keys(d.urls).length)
      throw new Error('该 MV 暂无可播放地址（可能为 VIP / 区域限制 / 版权下架）')
    detail.value = d
    quality.value = Object.keys(d.urls).sort((a, b) => Number(b) - Number(a))[0] || ''
  }
  catch {
    // 网易云拿不到直链（风控抽空 brs / VIP / 版权）→ B 站搜同款 MV 兜底
    await fallbackToBilibili('源站不可用，正在从 B 站查找替代 MV…')
  }
  finally {
    loading.value = false
    loadingText.value = '正在获取 MV…'
  }
}

/** 手动切换按钮：netease ↔ B 站互切。切 B 站失败保留现场并提示，不破坏当前播放 */
async function switchSource() {
  if (sourceLabel.value === 'B站') {
    retriedOnOpen = false
    await loadDetail()
    return
  }
  loading.value = true
  loadingText.value = '正在从 B 站查找该 MV…'
  releaseVideo()
  detail.value = null
  quality.value = ''
  errorMessage.value = ''
  const bili = await getBilibiliMvFallback({
    title: props.song.title,
    artist: props.song.artist,
    duration: props.song.duration,
  })
  loading.value = false
  if (bili) {
    detail.value = bili
    sourceLabel.value = 'B站'
    quality.value = Object.keys(bili.urls).sort((a, b) => Number(b) - Number(a))[0] || ''
    return
  }
  showToast({ title: 'B 站未找到可替代的该 MV', icon: 'none' })
  await loadDetail()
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
  // 重取仍失败：源站返回过 brs 但直链打不开（IP 绑定 / 风控）——这是
  // loadDetail 兜底覆盖不到的路径（netease 侧算"成功"），这里补 B 站兜底。
  // 已是 B 站源再报错，避免 netease ↔ bili 死循环。
  if (sourceLabel.value !== 'B站') {
    void fallbackToBilibili('源站直链失效，正在从 B 站查找替代 MV…')
    return
  }
  showToast({ title: 'MV 加载失败，请稍后重试', icon: 'error' })
}

/** B 站兜底共用入口：清当前源 → 搜索替换；成功换源返回 true，失败恢复空状态文案 */
async function fallbackToBilibili(loadingHint: string): Promise<boolean> {
  loading.value = true
  loadingText.value = loadingHint
  releaseVideo()
  detail.value = null
  quality.value = ''
  const bili = await getBilibiliMvFallback({
    title: props.song.title,
    artist: props.song.artist,
    duration: props.song.duration,
  })
  loading.value = false
  if (bili) {
    detail.value = bili
    sourceLabel.value = 'B站'
    quality.value = Object.keys(bili.urls).sort((a, b) => Number(b) - Number(a))[0] || ''
    return true
  }
  errorMessage.value = '网易云不可用，B 站也未找到可替代的 MV'
  return false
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
        <span>{{ loadingText }}</span>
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
          <span class="mv-artist">
            <span v-if="sourceLabel" class="mv-source-tag">{{ sourceLabel }}</span>
            {{ detail?.artist || song.artist }}
          </span>
          <button
            class="mv-source-switch"
            :title="sourceLabel === 'B站' ? '切回源站播放' : '切换到 B 站源（同款 MV）'"
            @click="switchSource"
          >
            {{ sourceLabel === 'B站' ? '切回源站' : 'B站源' }}
          </button>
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
.mv-source-tag {
  display: inline-block;
  margin-right: 6px;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 16px;
  color: #fb7299;
  border: 1px solid color-mix(in oklab, #fb7299 45%, transparent);
  vertical-align: 1px;
}
.mv-source-switch {
  flex: none;
  padding: 2px 10px;
  border-radius: 999px;
  border: 1px solid color-mix(in oklab, #fb7299 45%, transparent);
  background: transparent;
  color: #fb7299;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.mv-source-switch:hover {
  background: color-mix(in oklab, #fb7299 12%, transparent);
}
.mv-quality { width: 96px; flex: none; }
.mv-empty { padding: 40px 0; }
</style>
