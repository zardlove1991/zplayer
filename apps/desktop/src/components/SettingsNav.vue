<script setup lang="ts">
import { NIcon } from 'naive-ui'
import { ColorPaletteOutline, PlayOutline, FolderOpenOutline, InformationCircleOutline } from '@vicons/ionicons5'
import { ImagesOutline } from '@vicons/ionicons5'

defineProps<{ modelValue: string }>()
const emit = defineEmits(['update:modelValue'])

const navItems = [
  { id: 'appearance', label: '外观', icon: ColorPaletteOutline },
  { id: 'wallpaper', label: '壁纸', icon: ImagesOutline },
  { id: 'playback', label: '播放', icon: PlayOutline },
  { id: 'data', label: '数据', icon: FolderOpenOutline },
  { id: 'about', label: '关于', icon: InformationCircleOutline },
]

function select(id: string) {
  emit('update:modelValue', id)
}
</script>

<template>
  <nav class="settings-nav">
    <div
      v-for="item in navItems"
      :key="item.id"
      class="nav-item"
      :class="{ active: modelValue === item.id }"
      @click="select(item.id)"
    >
      <n-icon size="18"><component :is="item.icon" /></n-icon>
      <span class="nav-label">{{ item.label }}</span>
    </div>
  </nav>
</template>

<style scoped>
.settings-nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  cursor: pointer;
  color: var(--text-secondary);
  transition: all 0.2s;
}
.nav-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.nav-item.active {
  background: var(--accent);
  color: #fff;
  box-shadow: 0 2px 10px var(--accent-glow);
}
.nav-label { font-size: 13px; font-weight: 500; }
</style>
