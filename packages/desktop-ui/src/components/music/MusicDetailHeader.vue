<script setup lang="ts">
import { NButton, NIcon } from 'naive-ui'
import { ArrowBackOutline, PlayCircleOutline } from '@vicons/ionicons5'
import { useFetchImage } from '@/composables/useFetchImage'

const props = withDefaults(defineProps<{
  title: string
  count?: number
  loading?: boolean
  avatar?: string
  subtitle?: string
  squareCover?: boolean
}>(), {
  count: 0,
  loading: false,
  avatar: '',
  subtitle: '',
  squareCover: false,
})

const emit = defineEmits<{ back: []; playAll: [] }>()
const { src: avatarSrc } = useFetchImage(() => props.avatar)
</script>

<template>
  <header class="detail-hero">
    <button class="back-btn" type="button" @click="emit('back')" title="返回">
      <n-icon size="16"><ArrowBackOutline /></n-icon>
      <span>返回</span>
    </button>
    <img v-if="avatarSrc" class="detail-avatar" :class="{ 'detail-avatar--square': squareCover }" :src="avatarSrc" :alt="title" />
    <div class="detail-heading">
      <h1 class="detail-title">{{ title }}</h1>
      <p class="detail-sub">{{ subtitle || (loading ? '加载中…' : `${count} 首歌曲`) }}</p>
    </div>
    <div class="header-actions">
      <n-button v-if="count > 0 && !loading" type="primary" @click="emit('playAll')">
        <template #icon><n-icon><PlayCircleOutline /></n-icon></template>
        播放全部
      </n-button>
      <slot name="actions" />
    </div>
  </header>
</template>

<style scoped>
.detail-hero {
  position: relative;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 18px 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}
.detail-hero::before {
  content: '';
  position: absolute;
  left: 0;
  top: 14px;
  bottom: 14px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
}
.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.back-btn:hover {
  color: var(--text-primary);
  border-color: var(--border-hover);
  background: var(--bg-hover);
}
.detail-avatar {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}
.detail-avatar--square { width: 84px; height: 84px; border-radius: var(--radius-md); }
.detail-heading { min-width: 0; }
.detail-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: var(--tracking-tighter);
  letter-spacing: 0;
}
.detail-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}
.header-actions { margin-left: auto; display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
</style>
