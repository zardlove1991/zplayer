<script setup lang="ts">
import type { WallMediaInfo } from '@/composables/useDavMediaWall'
import type { WebDAVDirEntry } from '@/utils/webdav'
import { computed, onMounted, onUnmounted, ref } from 'vue'

const props = withDefaults(defineProps<{
  entry: WebDAVDirEntry
  /** audio 只显示音乐图标，不进取图管线（TMDB/抽帧对纯音频无意义）。 */
  kind: 'dir' | 'video' | 'audio'
  info?: WallMediaInfo
  active?: boolean
}>(), { active: false })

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
  const bytes = props.entry.size
  if (!bytes || bytes <= 0) return ''
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
})

const metaText = computed(() => {
  if (props.kind === 'dir') return '文件夹'
  const parts: string[] = []
  if (props.info?.year) parts.push(props.info.year)
  if (typeof props.info?.vote === 'number') parts.push(props.info.vote.toFixed(1))
  if (sizeText.value) parts.push(sizeText.value)
  if (extension.value) parts.push(extension.value)
  return parts.join(' · ')
})

onMounted(() => {
  if (props.kind !== 'video' || props.info?.imageUrl) return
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
    :class="{ 'dav-card--dir': kind === 'dir', 'dav-card--audio': kind === 'audio', 'dav-card--active': active }"
    :title="entry.name"
    @click="emit('open')"
  >
    <span class="dav-card-media">
      <img
        v-if="info?.imageUrl"
        class="dav-card-img"
        :src="info.imageUrl"
        :alt="entry.name"
        loading="lazy"
        @error="emit('image-error')"
      >
      <span v-else class="dav-card-icon" :class="`dav-card-icon--${kind}`">
        <svg v-if="kind === 'dir'" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h5l2 2h8A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5v-11Z" />
        </svg>
        <svg v-else-if="kind === 'audio'" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 18V5l11-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="17" cy="16" r="3" />
        </svg>
        <svg v-else viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4" />
        </svg>
      </span>
    </span>

    <span class="dav-card-overlay">
      <span class="dav-card-title">{{ entry.name }}</span>
      <span v-if="metaText" class="dav-card-meta">{{ metaText }}</span>
    </span>
  </button>
</template>

<style scoped>
.dav-card {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 2 / 3;
  padding: 0;
  overflow: hidden;
  text-align: left;
  color: #f3f4f6;
  cursor: pointer;
  background: #1b1d23;
  border: 1px solid rgb(255 255 255 / 8%);
  border-radius: 10px;
  transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
}

.dav-card:hover {
  border-color: rgb(255 255 255 / 18%);
  box-shadow: 0 10px 26px rgb(0 0 0 / 38%);
  transform: translateY(-2px);
}

.dav-card--active {
  border-color: var(--el-color-primary, #63a8ff);
  box-shadow: 0 0 0 1px var(--el-color-primary, #63a8ff);
}

.dav-card-media,
.dav-card-img,
.dav-card-icon {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.dav-card-img {
  object-fit: cover;
  background: #12141a;
}

.dav-card-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgb(255 255 255 / 34%);
  background: linear-gradient(160deg, #22252d, #15171c);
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
  background: linear-gradient(160deg, #2a2b24, #171812);
  color: rgb(255 214 120 / 42%);
}

.dav-card-icon--audio {
  background: linear-gradient(160deg, #262230, #15131a);
  color: rgb(178 156 255 / 52%);
}

.dav-card-overlay {
  position: absolute;
  inset: auto 0 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 26px 9px 8px;
  background: linear-gradient(to top, rgb(0 0 0 / 84%), rgb(0 0 0 / 0%));
}

.dav-card-title {
  display: -webkit-box;
  overflow: hidden;
  font-size: 12.5px;
  line-height: 1.35;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.dav-card-meta {
  overflow: hidden;
  font-size: 10.5px;
  line-height: 1.3;
  color: rgb(255 255 255 / 62%);
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>