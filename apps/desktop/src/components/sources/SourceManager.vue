<script setup lang="ts">
import { ref } from 'vue'
import { NTabs, NTabPane } from 'naive-ui'
import SourcesView from '../../views/Sources.vue'
import NovelSourceManager from './NovelSourceManager.vue'
import ComicSourceManager from './ComicSourceManager.vue'
import MusicSourceManager from './MusicSourceManager.vue'

defineEmits<{ (e: 'go', section: string): void }>()

const activeTab = ref('video')
</script>

<template>
  <n-tabs v-model:value="activeTab" type="line" animated>
    <n-tab-pane name="video" tab="视频源">
      <SourcesView embedded />
    </n-tab-pane>
    <n-tab-pane name="novel" tab="小说源">
      <NovelSourceManager />
    </n-tab-pane>
    <n-tab-pane name="comic" tab="漫画源">
      <ComicSourceManager />
    </n-tab-pane>
    <n-tab-pane name="music" tab="音乐源">
      <MusicSourceManager @go="$emit('go', $event)" />
    </n-tab-pane>
  </n-tabs>
</template>