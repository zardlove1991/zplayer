<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { NSpin, NEmpty, NTabs, NTabPane } from 'naive-ui'
import VideoCard from '../components/VideoCard.vue'
import { useSource } from '@/composables/useSource'
import { useFilm } from '@/composables/useFilm'
import { useSiteStore } from '@/stores/site'

const siteStore = useSiteStore()
const { currentAdapter } = useSource()
const { getCategories, getVideoList } = useFilm()

const categories = ref<{ id: string, name: string }[]>([])
const activeCategory = ref('')
const videoList = ref<any[]>([])
const loadingCategories = ref(false)
const loadingList = ref(false)
const currentPage = ref(1)
const pageCount = ref(1)

const currentSiteName = computed(() => siteStore.currentSite?.name || '')

async function loadCategories() {
  if (!currentAdapter.value) { categories.value = []; return }
  loadingCategories.value = true
  try {
    const cats = await getCategories() || []
    categories.value = cats
    if (cats.length > 0 && !cats.find(c => c.id === activeCategory.value)) {
      activeCategory.value = cats[0].id
    }
  } catch { categories.value = [] } finally { loadingCategories.value = false }
}

async function loadVideoList(page = 1) {
  if (!currentAdapter.value || !activeCategory.value) { videoList.value = []; return }
  loadingList.value = true
  try {
    const res = await getVideoList(activeCategory.value, page)
    if (res) {
      videoList.value = res.list || []
      pageCount.value = res.pageCount || 1
      currentPage.value = res.page || 1
    }
  } catch { videoList.value = [] } finally { loadingList.value = false }
}

watch(activeCategory, () => loadVideoList(1))
watch(currentAdapter, () => loadCategories())
onMounted(() => loadCategories())

function goSources() {
  window.dispatchEvent(new CustomEvent('zplayer-nav', { detail: '/sources' }))
}
</script>

<template>
  <div class="home -no-drag">
    <!-- 顶部欢迎区 -->
    <div class="home-hero">
      <div class="hero-text">
        <h1 class="hero-title font-display">{{ currentSiteName ? `探索「${currentSiteName}」` : 'ZPlayer' }}</h1>
        <p class="hero-sub">{{ currentSiteName ? '浏览 CMS 源中的视频内容' : '添加 CMS 源，开始探索视频内容' }}</p>
      </div>
      <button v-if="!currentAdapter" class="btn-primary" @click="goSources">添加 CMS 源</button>
    </div>

    <!-- 未配置源 -->
    <n-empty v-if="!currentAdapter" description="暂无 CMS 源，请先添加" class="mt-24">
      <template #extra>
        <button class="btn-primary" @click="goSources">前往源管理</button>
      </template>
    </n-empty>

    <template v-else>
      <!-- 分类 tabs -->
      <div v-if="loadingCategories" class="flex justify-center py-10"><n-spin /></div>
      <div v-else-if="categories.length > 0" class="category-bar">
        <n-tabs v-model:value="activeCategory" type="bar" animated size="small">
          <n-tab-pane v-for="cat in categories" :key="cat.id" :name="cat.id" :tab="cat.name" />
        </n-tabs>
      </div>

      <!-- 海报网格 -->
      <div v-if="loadingList" class="flex justify-center py-10"><n-spin /></div>
      <div v-else class="poster-grid">
        <VideoCard v-for="film in videoList" :key="film.id" :film="film" />
      </div>

      <div v-if="pageCount > 1" class="page-hint">
        第 {{ currentPage }} / {{ pageCount }} 页
      </div>
    </template>
  </div>
</template>

<style scoped>
.home {
  padding: 20px 24px;
  min-height: 100%;
}

/* === 顶部欢迎区 === */
.home-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20px;
  padding: 16px 20px;
  background: linear-gradient(135deg, var(--bg-surface) 0%, var(--bg-elevated) 100%);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}
.hero-title {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
  margin: 0;
  letter-spacing: -0.02em;
}
.hero-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin: 3px 0 0;
}

/* === 分类 bar === */
.category-bar {
  margin-bottom: 16px;
  position: sticky;
  top: 0;
  z-index: 5;
  background: var(--bg-base);
  padding: 4px 0;
}

/* === 海报网格 === */
.poster-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(145px, 1fr));
  gap: 16px;
}

.page-hint {
  text-align: center;
  padding: 24px 0;
  font-size: 12px;
  color: var(--text-muted);
}

.mt-24 { margin-top: 96px; }
</style>
