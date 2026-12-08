<script setup lang="ts">
import type { WallMediaInfo } from '@/composables/useDavMediaWall'
import type { DavAudioInfo } from '@/composables/useDavAudioMeta'
import type { DavFolderCoverInfo } from '@/composables/useDavFolderCover'
import type { DavImageThumb } from '@/composables/useDavImageThumbs'
import type { WebDAVDirEntry } from '@/utils/webdav'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  entry: WebDAVDirEntry
  kind: 'dir' | 'video' | 'audio' | 'image'
  info?: WallMediaInfo
  /** 图片卡：原图地址（走本机 /dav 代理），缩略图失败时兜底 */
  imageSrc?: string
  /** 图片卡缩略图（降采样 + 缓存）；不传则直接用 imageSrc */
  thumb?: DavImageThumb
  /** 音频刮削结果：封面/歌手/时长（标签 → sidecar → 在线） */
  audioInfo?: DavAudioInfo
  /** 文件夹封面：按目录名（歌手名）搜到的歌手头像 */
  folderCover?: DavFolderCoverInfo
  active?: boolean
  /** 剧集卡：覆盖标题（用聚合出的片名，而不是某个单集文件名） */
  displayTitle?: string
  /** 剧集卡：集数（>1 时右上角出角标，信息栏显示「N 集」） */
  episodeCount?: number
  /** 剧集卡：整组文件总大小 */
  totalSize?: number
  /** 已观看进度（0-100）：卡片封面底部细进度条；0 / 不传不渲染 */
  progress?: number
}>(), { active: false, progress: 0 })

const emit = defineEmits<{
  (e: 'open'): void
  (e: 'request'): void
  (e: 'image-error'): void
}>()

const root = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
let requested = false
let unmounted = false

const requestOnce = () => {
  if (requested || unmounted) return
  requested = true
  emit('request')
}

const extension = computed(() => {
  const i = props.entry.name.lastIndexOf('.')
  return i >= 0 ? props.entry.name.slice(i + 1).toUpperCase() : ''
})

const sizeText = computed(() => {
  const bytes = props.kind === 'video' && props.episodeCount && props.episodeCount > 1
    ? props.totalSize
    : props.entry.size
  if (!bytes || bytes <= 0) return ''
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
})

const isSeries = computed(() => (props.episodeCount || 0) > 1)

function fmtDuration(seconds: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return ''
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

const metaText = computed(() => {
  if (props.kind === 'dir') return '文件夹'
  if (props.kind === 'image') {
    return [sizeText.value, extension.value].filter(Boolean).join(' · ')
  }
  if (props.kind === 'audio') {
    const parts: string[] = []
    if (props.audioInfo?.artist) parts.push(props.audioInfo.artist)
    const duration = fmtDuration(props.audioInfo?.duration || 0)
    if (duration) parts.push(duration)
    if (sizeText.value) parts.push(sizeText.value)
    if (extension.value) parts.push(extension.value)
    return parts.join(' · ')
  }
  const parts: string[] = []
  if (isSeries.value) parts.push(`${props.episodeCount} 集`)
  if (props.info?.year) parts.push(props.info.year)
  if (typeof props.info?.vote === 'number') parts.push(props.info.vote.toFixed(1))
  if (sizeText.value) parts.push(sizeText.value)
  if (extension.value) parts.push(extension.value)
  return parts.join(' · ')
})

/** 卡片主标题：剧集卡用聚合片名，单文件用原文件名（避免刮错标题误导）。 */
const titleText = computed(() =>
  props.kind === 'audio' ? (props.audioInfo?.title || props.entry.name) : (props.displayTitle || props.entry.name))
/** tooltip：剧集卡给出集数，方便悬停确认 */
const titleAttr = computed(() => (isSeries.value ? `${titleText.value}（${props.episodeCount} 集）` : props.entry.name))

/** 封面左上角类型标签（配色区分：视频=主题色 / 剧集=紫 / 音乐=绿 / 文件夹=琥珀） */
const typeMeta = computed(() => {
  if (props.kind === 'dir') return { label: '文件夹', key: 'dir' }
  if (props.kind === 'audio') return { label: '音乐', key: 'audio' }
  if (props.kind === 'image') return { label: '图片', key: 'image' }
  return isSeries.value ? { label: '剧集', key: 'series' } : { label: '视频', key: 'video' }
})

/** 封面右上角规格徽标：从片名/文件名里识别分辨率，音频取无损扩展名 */
const qualityText = computed(() => {
  if (props.kind === 'audio') {
    return ['FLAC', 'APE', 'WAV', 'DSD', 'ALAC'].includes(extension.value) ? extension.value : ''
  }
  if (props.kind !== 'video') return ''
  const source = `${titleText.value} ${props.entry.name}`
  if (/(?:^|[^a-z0-9])(?:2160p|4k|uhd)(?:[^a-z0-9]|$)/i.test(source)) return '4K'
  const m = source.match(/(?:^|[^a-z0-9])(1080p|720p|480p)(?:[^a-z0-9]|$)/i)
  return m ? m[1].toUpperCase() : ''
})

/** 进度条宽度：夹在 0-100，避免脏数据溢出 */
const progressWidth = computed(() => Math.min(100, Math.max(0, props.progress)))

/** 有图可渲染：视频走媒体墙管线，音频走音乐刮削结果，文件夹走歌手头像。 */
const hasImage = computed(() => {
  if (props.kind === 'video') return !!props.info?.imageUrl
  if (props.kind === 'audio') return !!props.audioInfo?.coverUrl
  if (props.kind === 'image') return !!imageUrl.value && !srcFailed.value
  return !!props.folderCover?.url
})
/** 仍在取图管线里（未入队 / pending）：显示骨架，而不是「无封面」图标。 */
const showSkeleton = computed(() => {
  if (hasImage.value) return false
  if (props.kind === 'video') return props.info?.state !== 'icon'
  if (props.kind === 'audio') return props.audioInfo?.state === 'pending'
  // 图片卡：还没进视口（未请求）/ 缩略图生成中，都显示骨架
  if (props.kind === 'image') return !srcFailed.value
  return props.folderCover?.state === 'pending'
})
/** sidecar / 目录内置封面都是用户自己的图（比例未知）：模糊背景 + 完整前景，绝不裁切内容。 */
const isSidecar = computed(() =>
  props.info?.imageKind === 'sidecar'
  || props.audioInfo?.coverKind === 'sidecar'
  || props.folderCover?.kind === 'local')
const imageUrl = computed(() => {
  if (props.kind === 'video') return props.info?.imageUrl || ''
  if (props.kind === 'audio') return props.audioInfo?.coverUrl || ''
  if (props.kind === 'image') {
    // 缩略图优先；管线判失败（拉不到/超大）时回退原图
    if (!props.thumb) return props.imageSrc || ''
    if (props.thumb.url) return props.thumb.url
    return props.thumb.state === 'failed' ? (props.imageSrc || '') : ''
  }
  return props.folderCover?.url || ''
})
/** 模糊底图加载失败：去掉底图，只留前景（避免出现破图标） */
const backdropFailed = ref(false)
/** 图片卡地址加载失败：回退图标态（地址是死的，没有降级管线可走） */
const srcFailed = ref(false)
watch(() => [props.imageSrc, props.thumb?.url], () => { srcFailed.value = false })

function onImageError() {
  if (props.kind === 'image') {
    // 缩略图失败 → 让父组件标记失败，下一帧回退原图；原图也失败 → 图标态
    if (props.thumb?.url) {
      emit('image-error')
      return
    }
    srcFailed.value = true
    return
  }
  emit('image-error')
}

onMounted(() => {
  // 图片卡：地址已知，但缩略图要进视口才生成（走同一条懒加载）
  if (props.kind === 'image' && props.thumb?.url) return
  if (props.kind === 'dir' && props.folderCover?.url) return
  if (props.kind === 'video' && props.info?.imageUrl) return
  if (props.kind === 'audio' && props.audioInfo?.coverUrl) return
  if (typeof IntersectionObserver === 'undefined') {
    requestOnce()
    return
  }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some(entry => entry.isIntersecting)) return
    requestOnce()
    observer?.disconnect()
    observer = null
  })
  if (root.value) observer.observe(root.value)
  else requestOnce()
})

onUnmounted(() => {
  unmounted = true
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <button
    ref="root"
    type="button"
    class="dav-card"
    :class="{ 'dav-card--dir': kind === 'dir', 'dav-card--audio': kind === 'audio', 'dav-card--square': kind === 'audio' || kind === 'image', 'dav-card--active': active, 'dav-card--series': isSeries }"
    :title="titleAttr"
    @click="emit('open')"
  >
    <span class="dav-card-thumb">
      <span class="dav-card-media">
        <template v-if="hasImage">
          <img
            v-if="isSidecar && !backdropFailed"
            class="dav-card-img dav-card-img--backdrop"
            :src="imageUrl"
            alt=""
            aria-hidden="true"
            @error="backdropFailed = true"
          >
          <img
            class="dav-card-img"
            :class="{ 'dav-card-img--contain': isSidecar }"
            :src="imageUrl"
            :alt="titleText"
            loading="lazy"
            @error="onImageError"
          >
        </template>
        <span v-else-if="showSkeleton" class="dav-card-skeleton" aria-hidden="true" />
        <span v-else class="dav-card-icon" :class="`dav-card-icon--${kind}`">
          <svg v-if="kind === 'dir'" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h5l2 2h8A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5v-11Z" />
          </svg>
          <svg v-else-if="kind === 'audio'" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 18V5l11-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="17" cy="16" r="3" />
          </svg>
          <svg v-else-if="kind === 'image'" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <circle cx="8.5" cy="10" r="1.5" />
            <path d="M21 16l-5-5L6 19" />
          </svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4" />
          </svg>
        </span>
      </span>

      <!-- 左上类型角标（设计稿：深底药丸 + 类型色圆点） -->
      <span class="dav-card-type" :class="`dav-card-type--${typeMeta.key}`">
        <i class="dav-card-type-dot" />
        {{ typeMeta.label }}
      </span>
      <!-- 右上规格徽标：分辨率 / 无损格式 -->
      <span v-if="qualityText" class="dav-card-quality">{{ qualityText }}</span>

      <!-- 已观看进度：封面底部细线 -->
      <span v-if="progressWidth > 0" class="dav-card-progress" aria-hidden="true">
        <i :style="{ width: `${progressWidth}%` }" />
      </span>

      <!-- 音乐卡：右下播放按钮只是视觉引导，点击冒泡到整卡播放 -->
      <span v-if="kind === 'audio'" class="dav-card-play" aria-hidden="true">
        <svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" /></svg>
      </span>
    </span>

    <span class="dav-card-info">
      <span class="dav-card-title">{{ titleText }}</span>
      <span v-if="metaText" class="dav-card-meta">{{ metaText }}</span>
    </span>
  </button>
</template>

<style scoped>
.dav-card {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: 0;
  overflow: hidden;
  text-align: left;
  color: var(--text-primary);
  cursor: pointer;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 10px;
  transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
}

/* 封面区：设计稿 173×200 比例；标题/元信息独立成底部信息栏，不再压在图上 */
.dav-card-thumb {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 173 / 200;
  overflow: hidden;
  background: var(--bg-base);
}

.dav-card:hover {
  border-color: var(--border-hover);
  box-shadow: var(--shadow-lg);
  transform: translateY(-2px);
}

.dav-card--active {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}

.dav-card-media,
.dav-card-img,
.dav-card-icon,
.dav-card-skeleton {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.dav-card-img {
  object-fit: cover;
  background: var(--bg-base);
}

/* sidecar（用户自己的图，比例未知）：前景完整 contain，背景放大模糊填充 —— 不裁切任何内容 */
.dav-card-img--contain {
  object-fit: contain;
  background: transparent;
}

.dav-card-img--backdrop {
  object-fit: cover;
  filter: blur(20px) brightness(0.55) saturate(1.15);
  transform: scale(1.12);
  background: var(--bg-base);
}

/* 取图中的骨架：与「无封面图标」区分开，让用户知道还在加载 */
.dav-card-skeleton {
  background: linear-gradient(100deg, var(--bg-elevated) 28%, var(--bg-hover) 48%, var(--bg-elevated) 68%);
  background-size: 240% 100%;
  animation: dav-shimmer 1.5s ease-in-out infinite;
}

@keyframes dav-shimmer {
  0% { background-position: 130% 0; }
  100% { background-position: -30% 0; }
}

@media (prefers-reduced-motion: reduce) {
  .dav-card-skeleton { animation: none; }
}

.dav-card-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  background: linear-gradient(160deg, var(--bg-elevated), var(--bg-base));
}

.dav-card-icon svg {
  width: 44px;
  height: 44px;
  fill: none;
  stroke: currentcolor;
  stroke-width: 1.4;
  stroke-linejoin: round;
}

.dav-card-icon--dir {
  background: linear-gradient(160deg, color-mix(in oklab, var(--warning) 14%, var(--bg-elevated)), var(--bg-base));
  color: color-mix(in oklab, var(--warning) 48%, transparent);
}

.dav-card-icon--audio {
  background: linear-gradient(160deg, color-mix(in oklab, var(--accent) 14%, var(--bg-elevated)), var(--bg-base));
  color: color-mix(in oklab, var(--accent) 52%, transparent);
}

/* 类型角标：压在封面左上（深色药丸 + 类型色圆点，任何主题都读得清） */
.dav-card-type {
  position: absolute;
  top: 7px;
  left: 7px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: 6px;
  background: rgb(13 15 19 / 78%);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
  backdrop-filter: blur(4px);
}
.dav-card-type-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--accent);
}
.dav-card-type--series .dav-card-type-dot { background: #8b5cf6; }
.dav-card-type--audio .dav-card-type-dot { background: #10b981; }
.dav-card-type--dir .dav-card-type-dot { background: #f5b82e; }
.dav-card-type--image .dav-card-type-dot { background: #38bdf8; }

/* 规格徽标：分辨率 / 无损格式，压在封面右上 */
.dav-card-quality {
  position: absolute;
  top: 7px;
  right: 7px;
  z-index: 2;
  padding: 3px 6px;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: 5px;
  background: rgb(13 15 19 / 78%);
  color: #fff;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.02em;
  backdrop-filter: blur(4px);
}

/* 观看进度：封面底部细线（设计稿 3px 轨道） */
.dav-card-progress {
  position: absolute;
  right: 8px;
  bottom: 8px;
  left: 8px;
  z-index: 2;
  height: 3px;
  overflow: hidden;
  border-radius: 999px;
  background: rgb(255 255 255 / 22%);
}
.dav-card-progress i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
}

/* 音乐卡播放按钮：视觉引导，点击冒泡到整卡 */
.dav-card-play {
  position: absolute;
  right: 8px;
  bottom: 8px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 4px 10px rgb(0 0 0 / 35%);
}
.dav-card-play svg {
  width: 13px;
  height: 13px;
  fill: currentcolor;
  stroke: none;
}

/* 底部信息栏（独立于封面，标题最多两行） */
.dav-card-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-height: 56px;
  padding: 8px 10px 9px;
  background: var(--bg-elevated);
}

.dav-card-title {
  display: -webkit-box;
  overflow: hidden;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.dav-card-meta {
  overflow: hidden;
  font-size: 10.5px;
  line-height: 1.3;
  color: var(--text-muted);
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
