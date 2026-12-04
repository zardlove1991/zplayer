<script setup lang="ts">
import { computed, onMounted, ref, type CSSProperties } from 'vue'
import { NIcon } from 'naive-ui'
import { MusicalNotesOutline, PlayOutline } from '@vicons/ionicons5'
import { useFetchImage } from '@/composables/useFetchImage'
import { useCardTilt } from '@motion-effects/vue/engines'

interface AlbumCardData {
  name: string
  artist: string
  cover: string
  count: number
  source: string
}

const props = withDefaults(defineProps<{
  album: AlbumCardData
}>(), {})

const emit = defineEmits<{ select: [] }>()
const { src: coverSrc } = useFetchImage(() => props.album.cover)

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    emit('select')
  }
}

// 专辑卡 hover 时倾斜感比电影海报稍强（专辑封面 1:1，倾斜更明显）
const tiltRef = ref<HTMLElement | null>(null)
const tilt = useCardTilt({ maxAngle: 12, scale: 1.05, perspective: 800 })
onMounted(() => { if (tiltRef.value) tilt.bind(tiltRef.value) })

// tilt.style 是 ComputedRef<CSSProperties>,显式取 .value 转成普通对象给 :style 绑。
const tiltStyle = computed<CSSProperties>(() => tilt.style.value)
</script>

<template>
  <div
    ref="tiltRef"
    class="album-tilt"
    :style="tiltStyle"
    role="button"
    tabindex="0"
    @click="emit('select')"
    @keydown="onKeydown"
  >
    <div class="album-card">
      <div class="album-cover">
        <img
          v-if="coverSrc"
          :src="coverSrc"
          :alt="album.name"
          loading="lazy"
          class="album-cover-img"
        />
        <div v-else class="album-cover-empty">
          <n-icon size="30"><MusicalNotesOutline /></n-icon>
        </div>
        <span class="album-count">{{ album.count }} 首</span>
        <span class="album-play" aria-hidden="true">
          <n-icon size="18"><PlayOutline /></n-icon>
        </span>
      </div>
      <div class="album-meta">
        <h3 class="album-name">{{ album.name }}</h3>
        <p class="album-artist">{{ album.artist || '未知歌手' }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.album-tilt {
  display: block;
  border-radius: var(--radius-md);
}

.album-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
  font: inherit;
  color: inherit;
}

.album-cover {
  position: relative;
  aspect-ratio: 1 / 1;
  width: 100%;
  border-radius: var(--radius-md);
  overflow: hidden;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  box-shadow: var(--shadow-sm);
  transition: transform 0.18s cubic-bezier(0.2, 0.7, 0.2, 1),
              border-color 0.18s,
              box-shadow 0.18s;
}
.album-card:hover .album-cover {
  border-color: var(--border-active);
  box-shadow: var(--shadow-md), 0 0 0 1px color-mix(in oklab, var(--accent) 30%, transparent);
}
.album-card:focus-within .album-cover {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.album-cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.album-cover-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}

.album-count {
  position: absolute;
  left: 8px;
  bottom: 8px;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  backdrop-filter: blur(6px);
}

.album-play {
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  opacity: 0;
  transform: translateY(4px);
  transition: opacity 0.18s, transform 0.18s;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
}
.album-card:hover .album-play {
  opacity: 1;
  transform: translateY(0);
}

.album-meta {
  min-width: 0;
  padding: 0 2px;
}
.album-name {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.album-artist {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
