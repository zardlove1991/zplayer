<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty, NSelect } from 'naive-ui'
import {
  getAllComicAdapters,
  getComicRanking,
  useComicSettingStore,
  type ComicListItem,
} from '@zplayer/shared/comic'
import ComicCard from '../../components/comic/ComicCard.vue'

defineOptions({ name: 'ComicRanking' })

const router = useRouter()
const settingStore = useComicSettingStore()
const items = ref<ComicListItem[]>([])
const page = ref(1)
const loading = ref(false)
const loadingMore = ref(false)
const hasMore = ref(true)
const pageSize = ref(20)
let loadSeq = 0

const rankAdapters = computed(() => getAllComicAdapters().filter(adapter => adapter.capabilities.rank))
const siteOptions = computed(() => rankAdapters.value.map(adapter => ({
  label: adapter.name,
  value: adapter.key,
})))

async function load(reset = true) {
  if (loading.value || loadingMore.value) return
  const seq = ++loadSeq
  const nextPage = reset ? 1 : page.value + 1
  if (reset) {
    loading.value = true
    hasMore.value = true
  }
  else {
    loadingMore.value = true
  }
  try {
    const list = await getComicRanking(nextPage, settingStore.currentSite)
    if (seq !== loadSeq) return
    if (reset) pageSize.value = Math.max(1, list.length)
    items.value = reset ? list : [...items.value, ...list]
    page.value = nextPage
    hasMore.value = list.length > 0
  }
  catch (error) {
    console.error('[Comic] 排行榜加载失败:', error)
    if (reset) items.value = []
    hasMore.value = false
  }
  finally {
    if (seq === loadSeq) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

function onSiteChange(key: string | number) {
  const site = String(key)
  if (!site || site === settingStore.currentSite) return
  settingStore.currentSite = site
  void load(true)
}

function openComic(item: ComicListItem) {
  router.push({
    path: '/comic/detail',
    query: {
      site: item.site,
      bookId: item.bookId,
      title: item.title || '',
      authors: item.authors?.join(' / ') || '',
    },
  })
}

onMounted(() => {
  if (rankAdapters.value.length && !rankAdapters.value.some(adapter => adapter.key === settingStore.currentSite)) {
    settingStore.currentSite = rankAdapters.value[0].key
  }
  void load(true)
})
</script>

<template>
  <div class="rank-page">
    <header class="page-header">
      <div class="header-copy">
        <h1 class="page-title">漫画排行</h1>
        <span class="page-subtitle">按当前漫画源实时拉取</span>
      </div>
      <div class="header-actions">
        <n-select
          :value="settingStore.currentSite"
          :options="siteOptions"
          size="small"
          style="width: 160px"
          @update:value="onSiteChange"
        />
        <n-button size="small" :loading="loading" @click="load(true)">刷新</n-button>
      </div>
    </header>

    <div v-if="loading" class="comic-grid">
      <div v-for="i in 12" :key="'sk' + i" class="comic-skel" />
    </div>

    <template v-else>
      <div v-if="items.length" class="comic-grid">
        <div
          v-for="(item, index) in items"
          :key="`${item.site}:${item.bookId}`"
          class="rank-item"
          @click="openComic(item)"
        >
          <span class="rank-no" :class="{ 'rank-no--top': (page - 1) * pageSize + index < 3 }">{{ (page - 1) * pageSize + index + 1 }}</span>
          <ComicCard
            :cover-url="item.coverUrl"
            :title="item.title"
            :authors="item.authors"
            :last-chapter="item.lastChapter"
          />
        </div>
      </div>
      <n-empty v-else description="暂无排行数据" class="empty" />

      <div v-if="items.length" class="load-more-row">
        <n-button size="small" :loading="loadingMore" :disabled="!hasMore" @click="load(false)">
          {{ hasMore ? '加载更多' : '没有更多了' }}
        </n-button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.rank-page { padding: 18px 24px; }
.page-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
.header-copy { min-width: 0; }
.page-title { margin: 0; font-family: var(--font-display); font-size: 18px; font-weight: 600; letter-spacing: var(--tracking-tighter); color: var(--text-primary); }
.page-subtitle { display: block; margin-top: 4px; font-size: 12px; color: var(--text-muted); }
.header-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.comic-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 14px; }
.rank-item { position: relative; cursor: pointer; }
.rank-no {
  position: absolute;
  z-index: 1;
  top: 8px;
  left: 8px;
  min-width: 26px;
  height: 22px;
  padding: 0 7px;
  border-radius: var(--radius-sm);
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  line-height: 22px;
  text-align: center;
}
.rank-no--top { background: var(--accent); color: #fff; }
.comic-skel { aspect-ratio: 2 / 3; border-radius: var(--radius-md); background: var(--bg-elevated); }
.empty { padding: 56px 0; }
.load-more-row { display: flex; justify-content: center; padding: 20px 0 4px; }
</style>
