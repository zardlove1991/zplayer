<script setup lang="ts">
import { ref } from 'vue'
import SourcesView from '../../views/Sources.vue'
import NovelSourceManager from './NovelSourceManager.vue'
import ComicSourceManager from './ComicSourceManager.vue'
import MusicSourceManager from './MusicSourceManager.vue'

const tabs = [
  { id: 'video', label: '视频源' },
  { id: 'novel', label: '小说源' },
  { id: 'comic', label: '漫画源' },
  { id: 'music', label: '音乐源' },
]
const activeTab = ref('video')
</script>

<template>
  <div class="source-mgr">
    <h2 class="rz-panel-title font-display">源管理</h2>
    <div class="type-tabs">
      <button
        v-for="t in tabs"
        :key="t.id"
        type="button"
        class="type-tab"
        :class="{ active: activeTab === t.id }"
        @click="activeTab = t.id"
      >
        {{ t.label }}
        <span v-if="activeTab === t.id" class="type-tab-underline"></span>
      </button>
    </div>
    <div class="type-tabs-divider"></div>
    <div class="tab-body">
      <SourcesView embedded v-if="activeTab === 'video'" />
      <NovelSourceManager v-else-if="activeTab === 'novel'" />
      <ComicSourceManager v-else-if="activeTab === 'comic'" />
      <MusicSourceManager v-else />
    </div>
  </div>
</template>

<style scoped>
.source-mgr { padding: 4px 8px; }

/* 下划线式类型 tab（设计稿 Type Tabs）：active 渐变下划线 + 加粗，无框无底色。
   下划线 40×2.5 固定宽（pen fit_content 父级不能有 fill_container 子级的坑） */
.type-tabs { display: flex; align-items: center; gap: 24px; }
.type-tab {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 0;
  background: none;
  border: none;
  cursor: pointer;
  font-family: var(--font-body);
  font-size: 14px;
  color: var(--text-secondary);
}
.type-tab:hover { color: var(--text-primary); }
.type-tab.active { color: var(--text-primary); font-weight: 700; }
.type-tab-underline {
  width: 40px;
  height: 2.5px;
  border-radius: 2px;
  background: var(--accent-gradient);
}
.type-tabs-divider { height: 1px; margin: 12px 0 14px; background: var(--border); }
</style>
