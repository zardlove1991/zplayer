<script setup lang="ts">
import { computed } from 'vue'
import { NIcon } from 'naive-ui'
import { HeadsetOutline, BookOutline, RadioOutline } from '@vicons/ionicons5'
import type { AudioShow } from '@zplayer/shared/audio'
import { resolveImageSrc } from '@/composables/useFetchImage'

const props = defineProps<{ show: AudioShow }>()
defineEmits<{ click: [AudioShow] }>()

const mediumBadge = computed(() => {
  if (props.show.medium === 'audiobook') return { label: '有声书', icon: BookOutline }
  if (props.show.medium === 'music') return { label: '音乐', icon: RadioOutline }
  return { label: '播客', icon: HeadsetOutline }
})
</script>

<template>
  <div class="show-card" @click="$emit('click', show)">
    <div class="cover">
      <img v-if="show.cover" :src="resolveImageSrc(show.cover)" :alt="show.title" loading="lazy" decoding="async" />
      <div v-else class="cover-empty">
        <n-icon size="36"><HeadsetOutline /></n-icon>
      </div>
    </div>
    <div class="meta">
      <div class="title" :title="show.title">{{ show.title }}</div>
      <div class="author" :title="show.author">{{ show.author || '未知主播' }}</div>
    </div>
    <div class="badge">
      <n-icon size="11" :component="mediumBadge.icon" />
      <span>{{ mediumBadge.label }}</span>
    </div>
  </div>
</template>

<style scoped>
.show-card {
  display: flex;
  flex-direction: column;
  cursor: pointer;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  overflow: hidden;
  transition: transform 0.18s, border-color 0.18s, box-shadow 0.18s;
  outline: none;
}
.show-card:hover { transform: translateY(-2px); border-color: var(--border-hover); box-shadow: 0 4px 14px rgba(0, 0, 0, 0.08); }
.show-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.cover {
  position: relative;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  background: var(--bg-elevated);
}
.cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.3s;
}
.show-card:hover .cover img { transform: scale(1.05); }
.cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: var(--text-muted);
}

.meta { padding: 10px 12px 6px; min-width: 0; }
.title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 2.8em;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--text-primary);
}
.author {
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 8px;
  margin: 0 12px 10px;
  width: fit-content;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 10px;
  color: var(--text-secondary);
}
</style>
