<script setup lang="ts">
import { NIcon } from 'naive-ui'
import { FolderOpenOutline } from '@vicons/ionicons5'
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
        <h1 class="cache-title">全局缓存</h1>
        <p class="cache-sub">统一管理视频、音乐、小说与漫画的离线内容</p>
      </div>
      <button class="open-dir-btn" @click="openCacheFolder">
        <n-icon :size="14"><FolderOpenOutline /></n-icon>
        打开目录
      </button>
    </div>
    <CacheManager />
  </div>
</template>

<style scoped>
.cache-page {
  min-height: 100%;
  display: flex;
  flex-direction: column;
  padding: 24px 28px 28px;
}

.cache-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 18px;
  flex-shrink: 0;
}

.cache-header-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cache-title {
  margin: 0;
  font-size: 26px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: var(--tracking-tighter, -0.02em);
}

.cache-sub {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.open-dir-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 36px;
  padding: 0 16px;
  border: 0;
  border-radius: 9px;
  background: var(--accent);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  font-family: var(--font-body);
  cursor: pointer;
  transition: background var(--duration-fast, 150ms);
}

.open-dir-btn:hover { background: var(--accent-hover); }
</style>
