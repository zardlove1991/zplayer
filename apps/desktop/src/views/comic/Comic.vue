<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NInput, NEmpty } from 'naive-ui'
import { getComicHome, type ComicListItem } from '@zplayer/shared/comic'
import ComicCard from '../../components/comic/ComicCard.vue'

const router = useRouter()
const keyword = ref('')
const loading = ref(true)
const weeklyFree = ref<ComicListItem[]>([])
const weeklyUpdates = ref<ComicListItem[]>([])

async function load() {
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

function doSearch() {
  const q = keyword.value.trim()
  if (!q) return
  router.push({ path: '/comic/search', query: { q } })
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

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">漫画</h1>
      <div class="search-box">
        <n-input
          v-model:value="keyword"
          placeholder="搜索漫画…"
          clearable
          @keyup.enter="doSearch"
        />
        <n-button type="primary" @click="doSearch">搜索</n-button>
      </div>
    </header>

    <template v-if="loading">
      <div v-for="i in 2" :key="'sec' + i" class="section">
        <div class="nv-skel nv-skel-title" style="width: 160px; margin-bottom: 14px;" />
        <div class="comic-grid">
          <div v-for="j in 10" :key="'sk' + i + '-' + j" class="comic-skel" />
        </div>
      </div>
    </template>

    <template v-else>
      <section class="section">
        <div class="section-header">
          <h2 class="section-title">每周免费</h2>
          <span class="section-count">{{ weeklyFree.length }} 部</span>
        </div>
        <n-empty v-if="!weeklyFree.length" description="暂无每周免费" class="empty" />
        <div v-else class="comic-grid">
          <div
            v-for="b in weeklyFree"
            :key="b.bookId"
            class="comic-item"
            @click="openComic(b)"
          >
            <ComicCard :cover-url="b.coverUrl" :title="b.title" :authors="b.authors" :last-chapter="b.lastChapter" />
          </div>
        </div>
      </section>

      <section class="section">
        <div class="section-header">
          <h2 class="section-title">每周更新</h2>
          <span class="section-count">{{ weeklyUpdates.length }} 部</span>
        </div>
        <n-empty v-if="!weeklyUpdates.length" description="暂无每周更新" class="empty" />
        <div v-else class="comic-grid">
          <div
            v-for="b in weeklyUpdates"
            :key="b.bookId"
            class="comic-item"
            @click="openComic(b)"
          >
            <ComicCard :cover-url="b.coverUrl" :title="b.title" :authors="b.authors" :last-chapter="b.lastChapter" />
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; flex-direction: column; gap: 12px; margin-bottom: 24px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 800; color: var(--text-primary); }
.search-box { display: flex; gap: 8px; max-width: 480px; }
.section { margin-bottom: 28px; }
.section-header { display: flex; align-items: baseline; gap: 8px; margin-bottom: 14px; }
.section-title { font-family: var(--font-display); font-size: 17px; font-weight: 700; color: var(--text-primary); }
.section-count { font-size: 12px; color: var(--text-muted); }
.empty { padding: 40px 0; }
.comic-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 18px; }
.comic-item { cursor: pointer; }
.comic-skel { aspect-ratio: 2 / 3; border-radius: var(--radius-md); background: var(--bg-elevated); }
</style>