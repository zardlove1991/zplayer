<script setup lang="ts">
import { ref, shallowRef, computed, onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NInput, NEmpty, NPopover, NSelect } from 'naive-ui'
import {
  getComicHome,
  useComicSourceHealthStore,
  useComicSourceHealth,
  getAllComicAdapters,
  useComicSourceStore,
  useComicSettingStore,
  comicDotClassFor,
  comicFormatRelativeTime,
  summarizeComicHealth,
  type ComicListItem,
} from '@zplayer/shared/comic'
import ComicCard from '../../components/comic/ComicCard.vue'
import { openComicCardShare } from '@/composables/useSharePoster'
import { getDesktopPlatform } from '@/platform/current'

const router = useRouter()
const keyword = ref('')
const loading = ref(true)
const weeklyFree = ref<ComicListItem[]>([])
const weeklyUpdates = ref<ComicListItem[]>([])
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

function doSearch() {
  const q = keyword.value.trim()
  if (!q) return
  router.push({ path: '/comic/search', query: { q } })
}

// ── 卡片悬浮分享（desktop 专属）：拉章节目录 → 海报，手机扫码选话看图 ──
const canShare = getDesktopPlatform().capabilities.legacyServices
const sharingComicKey = ref('')
function shareComic(item: ComicListItem, key: string) {
  if (sharingComicKey.value) return
  sharingComicKey.value = key
  void openComicCardShare(item).finally(() => { sharingComicKey.value = '' })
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

// 漫画源健康检测
const healthStore = useComicSourceHealthStore()
const { checkOne } = useComicSourceHealth()
const comicSourceStore = useComicSourceStore()
const adapterRevision = shallowRef(0)
watch(
  () => ({
    customRules: comicSourceStore.customRules,
    enabledBuiltinKeys: comicSourceStore.enabledBuiltinKeys,
  }),
  () => {
    adapterRevision.value++
  },
  { deep: true },
)
const allAdapters = computed(() => {
  void adapterRevision.value
  return getAllComicAdapters()
})

// 漫画源切换（同族镜像：copymanga / rela1-3）
const comicSettingStore = useComicSettingStore()
const siteOptions = computed(() =>
  allAdapters.value.map(a => ({ label: a.name, value: a.key })),
)

function onSiteChange(key: string) {
  if (!key) return
  if (key !== comicSettingStore.currentSite) {
    comicSettingStore.currentSite = key
  }
  load()
  checkOne(key)
}

function onHealthDotClick(siteId: string) {
  checkOne(siteId)
}

onMounted(load)
watch(allAdapters, (adapters) => {
  if (skippedEmpty && adapters.length > 0) void load()
})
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
        <n-select
          :value="comicSettingStore.currentSite"
          :options="siteOptions"
          size="small"
          style="width: 150px; flex-shrink: 0;"
          @update:value="onSiteChange"
        />
        <n-button type="primary" @click="doSearch">搜索</n-button>
      </div>
    </header>

    <!-- 漫画源健康状态 -->
    <div class="source-health-bar">
      <n-popover
        v-for="adapter in allAdapters"
        :key="adapter.key"
        trigger="hover"
        placement="bottom"
      >
        <template #trigger>
          <div class="source-health-pill" @click="onHealthDotClick(adapter.key)">
            <span class="health-dot" :class="comicDotClassFor(adapter.key, healthStore.results)" />
            <span class="source-health-name">{{ adapter.name }}</span>
          </div>
        </template>
        <div class="health-tooltip">
          <template v-if="healthStore.results[adapter.key]">
            <div class="tt-status">{{ summarizeComicHealth(healthStore.results[adapter.key]) }}</div>
            <div class="tt-time">检测于 {{ comicFormatRelativeTime(healthStore.results[adapter.key].checkedAt) }}</div>
          </template>
          <div v-else class="tt-unknown">未检测</div>
          <n-button
            size="tiny"
            :loading="healthStore.isCheckingId(adapter.key)"
            @click="checkOne(adapter.key)"
          >重新检测</n-button>
        </div>
      </n-popover>
    </div>

    <template v-if="loading">
      <div v-for="i in 2" :key="'sec' + i" class="section">
        <div class="nv-skel nv-skel-title" style="width: 160px; margin-bottom: 10px;" />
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
            <button
              v-if="canShare"
              class="comic-share"
              title="分享漫画，手机扫码选话阅读"
              :disabled="sharingComicKey === `${b.site}:${b.bookId}`"
              @click.stop="shareComic(b, `${b.site}:${b.bookId}`)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="#fff"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92 1.61 0 2.92-1.31 2.92-2.92s-1.31-2.92-2.92-2.92z"/></svg>
            </button>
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
            <button
              v-if="canShare"
              class="comic-share"
              title="分享漫画，手机扫码选话阅读"
              :disabled="sharingComicKey === `${b.site}:${b.bookId}`"
              @click.stop="shareComic(b, `${b.site}:${b.bookId}`)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="#fff"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92 1.61 0 2.92-1.31 2.92-2.92s-1.31-2.92-2.92-2.92z"/></svg>
            </button>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.page { padding: 18px 24px; }
.page-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 14px; }
.page-title { font-family: var(--font-display); font-size: 18px; font-weight: 600; letter-spacing: var(--tracking-tighter); color: var(--text-primary); margin: 0; flex-shrink: 0; }
.search-box { display: flex; gap: 8px; max-width: 480px; flex-shrink: 0; }

/* 漫画源健康状态 */
.source-health-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; flex-shrink: 0; }
.source-health-pill {
  display: flex; align-items: center; gap: 6px;
  padding: 4px 12px; border-radius: 999px;
  background: var(--bg-elevated); border: 1px solid var(--border);
  cursor: pointer; transition: all 0.15s;
}
.source-health-pill:hover { border-color: var(--border-hover); }
.health-dot { width: 8px; height: 8px; border-radius: 50%; background: #ccc; flex-shrink: 0; }
.source-health-name { font-size: 12px; color: var(--text-secondary); }
.health-tooltip { display: flex; flex-direction: column; gap: 6px; max-width: 220px; }
.tt-status { font-size: 13px; color: var(--text-primary); }
.tt-time { font-size: 12px; color: var(--text-muted); }
.tt-unknown { font-size: 13px; color: var(--text-muted); }

/* 色点状态 */
:deep(.dot-healthy) { background: var(--health-ok) !important; }
:deep(.dot-degraded) { background: var(--health-warn) !important; }
:deep(.dot-unhealthy) { background: var(--health-bad) !important; }
:deep(.dot-unknown) { background: #ccc !important; }

.section { margin-bottom: 20px; }
.section-header { display: flex; align-items: baseline; gap: 8px; margin-bottom: 10px; }
.section-title { font-family: var(--font-display); font-size: 17px; font-weight: 700; color: var(--text-primary); }
.section-count { font-size: 12px; color: var(--text-muted); }
.empty { padding: 40px 0; }
.comic-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 12px; }
.comic-item { cursor: pointer; position: relative; }
/* 悬浮分享入口（desktop 专属 canShare 才渲染）：右上角，hover 浮现 */
.comic-share {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  cursor: pointer;
  opacity: 0;
  transform: scale(0.8);
  transition: opacity 0.18s, transform 0.18s, background 0.15s;
}
.comic-item:hover .comic-share,
.comic-item:focus-within .comic-share {
  opacity: 1;
  transform: scale(1);
}
.comic-share:hover:not(:disabled) { background: var(--accent); }
.comic-share:disabled { opacity: 0.6; cursor: default; }
.comic-skel { aspect-ratio: 2 / 3; border-radius: var(--radius-md); background: var(--bg-elevated); }
</style>
