<script setup lang="ts">
// 漫画库「推荐」tab：每周免费/每周更新双区（原漫画库页 sections 原样搬入）。
// 源切换/源列表变化由容器 revision/site 注入触发重拉，本 tab 只管数据与双区布局。
import { ref, shallowRef, watch, onMounted } from 'vue'
import {
  getComicHome,
  getAllComicAdapters,
  useComicSettingStore,
  type ComicListItem,
} from '@zplayer/shared/comic'
import ComicCardGrid from '@/components/comic/ComicCardGrid.vue'

const props = defineProps<{ revision: number }>()

const comicSettingStore = useComicSettingStore()
const loading = ref(false)
const weeklyFree = shallowRef<ComicListItem[]>([])
const weeklyUpdates = shallowRef<ComicListItem[]>([])
let skippedEmpty = false

async function load() {
  if (!getAllComicAdapters().length) {
    skippedEmpty = true
    loading.value = false
    return
  }
  skippedEmpty = false
  loading.value = true
  try {
    const home = await getComicHome()
    weeklyFree.value = home.weeklyFree
    weeklyUpdates.value = home.weeklyUpdates
  }
  catch (e) {
    console.error('[Comic] 首页加载失败:', e)
  }
  finally {
    loading.value = false
  }
}

// 容器注入：源列表 revision 变化（插件导入/源开关）→ 空壳时重试，有源时重拉
watch(() => props.revision, () => {
  if (skippedEmpty && getAllComicAdapters().length > 0) void load()
  else if (!skippedEmpty) void load()
})

// 全局源切换 → 重拉（与分类/排行 tab 同语义）
watch(() => comicSettingStore.currentSite, () => { void load() })

onMounted(() => { void load() })
</script>

<template>
  <div class="home-tab">
    <section class="section">
      <div class="section-header">
        <h2 class="section-title">每周免费</h2>
        <span class="section-count">{{ weeklyFree.length }} 部</span>
      </div>
      <ComicCardGrid :items="weeklyFree" :loading="loading" empty-text="暂无每周免费" />
    </section>

    <section class="section">
      <div class="section-header">
        <h2 class="section-title">每周更新</h2>
        <span class="section-count">{{ weeklyUpdates.length }} 部</span>
      </div>
      <ComicCardGrid :items="weeklyUpdates" :loading="loading" empty-text="暂无每周更新" />
    </section>
  </div>
</template>

<style scoped>
.home-tab { padding-top: 4px; }
.section { margin-bottom: 20px; }
.section-header { display: flex; align-items: baseline; gap: 8px; margin-bottom: 10px; }
.section-title { font-family: var(--font-display); font-size: 17px; font-weight: 700; color: var(--text-primary); }
.section-count { font-size: 12px; color: var(--text-muted); }
</style>
