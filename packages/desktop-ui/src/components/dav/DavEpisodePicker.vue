<script setup lang="ts">
// 剧集选集面板：媒体墙把同一部剧的多个文件聚合成一张卡，点开在这里选集。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { CloseOutline } from '@vicons/ionicons5'
import { extractEpisodeInfo } from '@/utils/dav-media'
import type { DavSeries } from '@/utils/dav-group'
import type { WebDAVDirEntry } from '@/utils/webdav'

const props = defineProps<{
  series: DavSeries
  /** 正在播放的文件 href：对应集高亮，方便接着看 */
  activeHref?: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'pick', entry: WebDAVDirEntry): void
}>()

const panelRef = ref<HTMLElement | null>(null)

/** 集号：文件名里能识别就用识别到的，否则按顺序兜底；有季号时显示成 S2E01 免得跨季重号 */
const episodes = computed(() => props.series.files.map((file, index) => {
  const info = extractEpisodeInfo(file.name)
  const no = info.episode !== undefined ? info.episode : index + 1
  const label = info.season !== undefined
    ? `S${info.season}E${String(no).padStart(2, '0')}`
    : String(no).padStart(2, '0')
  return {
    entry: file,
    label,
    name: file.name,
    size: file.size || 0,
  }
}))

/** Esc 关闭：面板打开后接管焦点，避免用户只能摸鼠标 */
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') emit('close')
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  panelRef.value?.focus()
})
onUnmounted(() => document.removeEventListener('keydown', onKeydown))

function fmtSize(size: number): string {
  if (!size) return ''
  if (size > 1024 ** 3) return `${(size / 1024 ** 3).toFixed(1)} GB`
  if (size > 1024 ** 2) return `${(size / 1024 ** 2).toFixed(0)} MB`
  return `${Math.max(1, Math.round(size / 1024))} KB`
}
</script>

<template>
  <div class="dav-picker" @click.self="emit('close')">
    <div ref="panelRef" class="dav-picker-panel" role="dialog" aria-modal="true" tabindex="-1" :aria-label="`${series.title} 选集`">
      <header class="dav-picker-head">
        <div class="dav-picker-title">
          <strong>{{ series.title }}</strong>
          <span class="dav-picker-sub">{{ series.episodeCount }} 集</span>
        </div>
        <button class="dav-picker-close" title="关闭" aria-label="关闭" @click="emit('close')">
          <component :is="CloseOutline" class="dav-picker-close-icon" />
        </button>
      </header>
      <div class="dav-picker-grid">
        <button
          v-for="ep in episodes"
          :key="ep.entry.href"
          class="dav-picker-item"
          :class="{ active: activeHref === ep.entry.href }"
          :aria-current="activeHref === ep.entry.href ? 'true' : undefined"
          @click="emit('pick', ep.entry)"
        >
          <span class="dav-picker-no">{{ ep.label }}</span>
          <span class="dav-picker-name" :title="ep.name">{{ ep.name }}</span>
          <span v-if="ep.size" class="dav-picker-size">{{ fmtSize(ep.size) }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dav-picker {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgb(0 0 0 / 55%);
}

.dav-picker-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: min(720px, 100%);
  max-height: 80vh;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
  box-shadow: var(--shadow-lg);
}

.dav-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.dav-picker-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.dav-picker-title strong {
  overflow: hidden;
  font-size: 15px;
  color: var(--text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dav-picker-sub {
  flex-shrink: 0;
  font-size: 11.5px;
  color: var(--text-muted);
}

.dav-picker-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--radius-sm);
  background: var(--bg-hover);
  color: var(--text-secondary);
  cursor: pointer;
}

.dav-picker-close:hover { color: var(--text-primary); background: var(--bg-active); }
.dav-picker-close-icon { width: 14px; height: 14px; }

.dav-picker-panel:focus { outline: none; }

.dav-picker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
  /* flex 子项的默认 min-height:auto 会把网格撑出面板，滚不动 */
  min-height: 0;
  overflow-y: auto;
}

.dav-picker-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.dav-picker-item:hover {
  border-color: var(--accent);
  background: var(--accent-bg);
}

/* 正在播放的集：强调边框 + 浅色底，和卡片高亮同一套 token */
.dav-picker-item.active {
  border-color: var(--accent);
  background: var(--accent-bg);
  box-shadow: 0 0 0 1px var(--accent);
}

.dav-picker-no {
  font-size: 13px;
  font-weight: 700;
  color: var(--accent-text);
}

.dav-picker-name {
  overflow: hidden;
  font-size: 11px;
  color: var(--text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dav-picker-size {
  font-size: 10px;
  color: var(--text-muted);
}
</style>
