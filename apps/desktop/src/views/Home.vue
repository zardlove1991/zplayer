<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { NSpin, NEmpty, NTabs, NTabPane } from 'naive-ui'
import VideoCard from '../components/VideoCard.vue'
import { useSource } from '@/composables/useSource'
import { useFilm } from '@/composables/useFilm'
import { useSiteStore } from '@/stores/site'

const REC_TAG = '__rec__'

const siteStore = useSiteStore()
const { currentAdapter } = useSource()
const { getCategories, getVideoList } = useFilm()

// 默认始终有"推荐" tab（对齐 H5 逻辑：推荐 tab 用空 tid 加载全部视频）
const categories = ref<{ id: string, name: string }[]>([{ id: REC_TAG, name: '推荐' }])
const activeCategory = ref(REC_TAG)
const videoList = ref<any[]>([])
const loadingCategories = ref(false)
const loadingList = ref(false)
const currentPage = ref(1)
const pageCount = ref(1)
const errorMsg = ref('')

const currentSiteName = computed(() => siteStore.currentSite?.name || '')

async function loadCategories() {
  if (!currentAdapter.value) { categories.value = [{ id: REC_TAG, name: '推荐' }]; activeCategory.value = REC_TAG; return }
  loadingCategories.value = true
  errorMsg.value = ''
  try {
    const cats = await getCategories() || []
    // 推荐 tab 始终在最前面，后面追加 API 返回的分类
    categories.value = [{ id: REC_TAG, name: '推荐' }, ...cats]
    // 有真实分类时，自动选中第一个真实分类（推荐 tab 用空 tid 很多源不支持）
    if (cats.length > 0) {
      activeCategory.value = cats[0].id
    } else {
      activeCategory.value = REC_TAG
    }
    console.log('[home] categories loaded:', cats.length, 'active:', activeCategory.value)
  } catch (e: any) {
    // 分类加载失败也保留推荐 tab
    categories.value = [{ id: REC_TAG, name: '推荐' }]
    activeCategory.value = REC_TAG
    console.error('[home] loadCategories error:', e)
  } finally { loadingCategories.value = false }
  // 分类加载完触发一次视频 loadVideoList(1)
}

async function loadVideoList(page = 1) {
  if (!currentAdapter.value || !activeCategory.value) { videoList.value = []; return }
  loadingList.value = true
  errorMsg.value = ''
  try {
    // 推荐 tab 用空 tid 加载全部视频
    const tid = activeCategory.value === REC_TAG ? '' : activeCategory.value
    console.log('[home] loadVideoList tid=', JSON.stringify(tid), 'page=', page)
    const res = await getVideoList(tid, page)
    console.log('[home] loadVideoList res:', res ? `list=${res.list?.length}, page=${res.page}, pageCount=${res.pageCount}` : 'null')
    if (res) {
      videoList.value = res.list || []
      pageCount.value = res.pageCount || 1
      currentPage.value = res.page || 1
    }
  } catch (e: any) {
    videoList.value = []
    errorMsg.value = `加载影片失败: ${e.message || '未知错误'}`
    console.error('[home] loadVideoList error:', e)
  } finally { loadingList.value = false }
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
      <!-- 错误提示 -->
      <div v-if="errorMsg" class="error-banner">{{ errorMsg }}</div>

      <!-- 分类 tabs -->
      <div v-if="loadingCategories" class="flex justify-center py-10"><n-spin /></div>
      <div v-else class="category-bar">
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

.error-banner {
  padding: 10px 16px;
  margin-bottom: 12px;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.25);
  border-radius: var(--radius-sm);
  color: var(--danger);
  font-size: 12px;
}
</style>
