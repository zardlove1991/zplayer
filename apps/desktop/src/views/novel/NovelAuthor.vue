<script setup lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NEmpty, NIcon } from 'naive-ui'
import { ArrowBackOutline, WarningOutline } from '@vicons/ionicons5'
import {
  authorNameMatches,
  fetchNovelAuthorInfo,
  probeAuthorWorks,
  probeBookSources,
  setBookHandoff,
  type MergedSearchResult,
  type NovelAuthorInfo,
} from '@zplayer/shared/novel'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import NovelCard from '@/components/novel/NovelCard.vue'

defineOptions({ name: 'NovelAuthor' })

const route = useRoute()
const router = useRouter()

const authorName = String(route.query.name || '')

const worksLoading = shallowRef(true)
const works = shallowRef<MergedSearchResult[]>([])
const warnings = shallowRef<Record<string, string>>({})
const authorInfo = shallowRef<NovelAuthorInfo | null>(null)
const photoFailed = shallowRef(false)
const descExpanded = shallowRef(false)

/** 全源聚合搜索按作者过滤 —— 混合检索源（书名+作者）搜作者名即作品集；title 撞名的杂音被 author 过滤掉 */
const matchedWorks = computed(() => works.value.filter(r => authorNameMatches(r.author, authorName)))

const warningText = computed(() => {
  const names = Object.keys(warnings.value)
  if (!names.length) return ''
  return `${names.slice(0, 3).join('、')}${names.length > 3 ? ` 等 ${names.length} 个` : ''}书源未返回结果`
})

const emptyText = computed(() => {
  if (!authorName) return '未指定作者'
  return '各书源暂未搜到该作者的作品'
})

function loadWorks() {
  if (!authorName) {
    worksLoading.value = false
    return
  }
  // 渐进上屏：hover 预热命中时首个快照立即到（近秒开）；冷启动时每源落定推一帧，
  // 不再等最慢源（旧模型全源 allSettled 才渲染，网格最坏白等 8s）
  const probe = probeAuthorWorks(authorName)
  probe.subscribe((snapshot) => {
    // 首个带结果的快照才撤骨架；全空结果等最终落定后亮空态
    if (snapshot.results.length) {
      works.value = snapshot.results
      warnings.value = snapshot.warnings
      worksLoading.value = false
    }
  })
  probe.promise.then((final) => {
    works.value = final.results
    warnings.value = final.warnings
    worksLoading.value = false
  })
}

function loadAuthorInfo() {
  // 尽力而为：拿不到（无词条/网络失败/被反爬）静默隐藏资料区，不阻塞作品列表
  void fetchNovelAuthorInfo(authorName).then((info) => {
    authorInfo.value = info
  })
}

function openBook(result: MergedSearchResult) {
  // 交接跨源候选给详情页（各源自带 bookId）：换源列表零延迟上屏，免全源重搜
  setBookHandoff(result.sources, result.title || '', result.author || '')
  router.push({
    path: '/novel/detail',
    query: {
      site: result.preferredSite,
      bookId: result.primary.bookId,
      title: result.title || '',
      author: result.author || '',
    },
  })
}

/** hover 预热跨源换源探测（与小说页/榜单卡片同一套 Promise 级 memo，进详情秒出换源列表） */
function prefetchSources(result: MergedSearchResult) {
  if (result.title) void probeBookSources(result.title, result.author || '').catch(() => {})
}

/** 返回上一级（详情页/搜索页进来的历史回退）；直开页面无历史时兜底回小说首页 */
function goBack() {
  if (window.history.length > 1) router.back()
  else router.push('/novel')
}

onMounted(() => {
  loadWorks()
  loadAuthorInfo()
})
</script>

<template>
  <div class="author-page -no-drag">
    <div class="nav-bar">
      <button class="nav-back" type="button" aria-label="返回" @click="goBack">
        <n-icon :component="ArrowBackOutline" size="20" />
      </button>
    </div>

    <PageHeader
      kicker="小说"
      title="作者主页"
      :description="authorName || '未指定作者'"
      class="page-header"
    >
      <template #side>
        <span v-if="!worksLoading && matchedWorks.length" class="result-count">{{ matchedWorks.length }} 部作品</span>
      </template>
    </PageHeader>

    <!-- 作者资料（360百科，尽力而为：无词条/加载失败整块隐藏） -->
    <section v-if="authorInfo" class="author-bio">
      <div class="bio-avatar">
        <img
          v-if="authorInfo.imageUrl && !photoFailed"
          :src="authorInfo.imageUrl"
          :alt="authorInfo.name"
          @error="photoFailed = true"
        />
        <span v-else class="bio-avatar-ph">{{ (authorInfo.name || authorName)[0] }}</span>
      </div>
      <div class="bio-body">
        <div class="bio-name-row">
          <span class="bio-name">{{ authorInfo.name || authorName }}</span>
          <span class="bio-source">资料来自 360百科</span>
        </div>
        <div v-if="authorInfo.facts.length" class="bio-facts">
          <span v-for="fact in authorInfo.facts" :key="fact.label" class="bio-fact">
            <span class="bio-fact-label">{{ fact.label }}</span>{{ fact.value }}
          </span>
        </div>
        <p
          v-if="authorInfo.description"
          class="bio-desc"
          :class="{ 'bio-desc--clamped': !descExpanded }"
          @click="descExpanded = !descExpanded"
        >{{ authorInfo.description }}</p>
      </div>
    </section>

    <div v-if="warningText" class="warning-bar">
      <n-icon size="14"><WarningOutline /></n-icon>
      <span>{{ warningText }}</span>
    </div>

    <section class="works-section">
      <h2 v-if="authorName" class="works-title">作品集</h2>

      <div v-if="worksLoading" class="works-grid" aria-busy="true">
        <div v-for="index in 10" :key="index" class="nv-skel skeleton-card" />
      </div>

      <n-empty v-else-if="!matchedWorks.length" :description="emptyText" class="empty-state" />

      <div v-else class="works-grid">
        <div
          v-for="result in matchedWorks"
          :key="result.key"
          @click="openBook(result)"
          @mouseenter="prefetchSources(result)"
        >
          <NovelCard
            :cover-url="result.coverUrl"
            :title="result.title"
            :author="result.author"
            :latest-chapter="result.latestChapter"
          />
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.author-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: 24px 28px 0;
}

.page-header {
  flex-shrink: 0;
}

/* 返回上一级：与 ComicDetail/阅读链路同款导航条 */
.nav-bar {
  flex-shrink: 0;
  margin-bottom: 10px;
}

.nav-back {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  color: var(--text-secondary);
  cursor: pointer;
  transition: all 0.15s;
}

.nav-back:hover {
  color: var(--text-primary);
  border-color: var(--border-hover);
}

.result-count {
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.author-bio {
  display: flex;
  gap: 16px;
  padding: 16px;
  margin: 16px 0 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  flex-shrink: 0;
}

.bio-avatar {
  width: 96px;
  height: 96px;
  flex-shrink: 0;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-hover);
}

.bio-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.bio-avatar-ph {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 32px;
  font-weight: 700;
  color: var(--accent);
}

.bio-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bio-name-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.bio-name {
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
}

.bio-source {
  font-size: 11px;
  color: var(--text-muted);
}

.bio-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
}

.bio-fact {
  font-size: 12px;
  color: var(--text-secondary);
}

.bio-fact-label {
  color: var(--text-muted);
  margin-right: 4px;
}

.bio-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-secondary);
  cursor: default;
}

.bio-desc--clamped {
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
  cursor: pointer;
}

.warning-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 10px 0 4px;
  padding: 7px 10px;
  border: 1px solid color-mix(in oklab, var(--warning) 28%, transparent);
  border-radius: var(--radius-sm);
  background: color-mix(in oklab, var(--warning) 9%, transparent);
  color: var(--warning);
  font-size: 12px;
  flex-shrink: 0;
}

.works-section {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 22px;
}

.works-title {
  margin: 14px 0 12px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}

.works-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 18px;
}

.skeleton-card {
  aspect-ratio: 3 / 4.6;
  border-radius: var(--radius-md);
}

.empty-state {
  min-height: 240px;
  display: flex;
  align-items: center;
  justify-content: center;
}

@media (max-width: 720px) {
  .author-page {
    padding: 18px 16px 0;
  }

  .bio-avatar {
    width: 72px;
    height: 72px;
  }
}
</style>
