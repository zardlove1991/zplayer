<script setup lang="ts">
import { NButton } from 'naive-ui'
import CacheManager from './cache/CacheManager.vue'
import { openCachePath } from '@/utils/video-cache/fs-adapter'

defineOptions({ name: 'Cache' })

async function openCacheFolder() {
  const err = await openCachePath('zplayer-cache')
  if (err) console.warn('[cache] openCachePath:', err)
}
</script>

<template>
  <div class="cache-page -no-drag">
    <div class="cache-header">
      <div class="cache-header-copy">
        <h2 class="page-title font-display">全局缓存</h2>
        <span class="cache-sep">/</span>
        <span class="cache-desc">视频、音乐、小说、漫画统一离线缓存管理</span>
      </div>
      <div class="cache-header-actions">
        <n-button size="small" quaternary @click="openCacheFolder">打开目录</n-button>
      </div>
    </div>

    <CacheManager />
  </div>
</template>

<style scoped>
.cache-page {
  padding: 24px;
  max-width: 980px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.cache-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.cache-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.cache-header-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
.page-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: var(--tracking-tighter);
  color: var(--text-primary);
  flex-shrink: 0;
}
.cache-sep {
  color: var(--text-muted);
  flex-shrink: 0;
}
.cache-desc {
  font-size: 13px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
