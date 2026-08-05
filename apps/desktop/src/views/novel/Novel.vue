<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NSpin, NRadioGroup, NRadioButton } from 'naive-ui'
import { RANK_TABS, fetchRankingEntries, resolveRankingProgressive, type RankBook } from '@zplayer/shared/novel'
import type { Gender, RankKey } from '@zplayer/shared/novel'
import NovelCard from '../../components/novel/NovelCard.vue'

const router = useRouter()
const gender = ref<Gender>('male')
const activeRank = ref<RankKey>('hot')
const loading = ref(false)
const books = ref<RankBook[]>([])

const rankTabs = RANK_TABS

async function load() {
  loading.value = true
  books.value = []
  try {
    console.log('[Novel] loadRanking 开始:', gender.value, activeRank.value)
    const raw = await fetchRankingEntries(gender.value, activeRank.value, { topN: 30 })
    console.log('[Novel] loadRanking 结果:', raw.length, '条')
    books.value = raw
    resolveRankingProgressive(raw, { resolveConcurrency: 6 }).catch(() => {})
  }
  catch (e) {
    console.error('[Novel] 榜单加载失败:', e)
  }
  finally {
    loading.value = false
  }
}

function openBook(book: RankBook) {
  const r = book.resolved
  if (r) {
    router.push({ path: '/novel/detail', query: { site: r.site, bookId: r.bookId, title: book.title || '', author: book.author || '' } })
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">小说</h1>
      <div class="page-actions">
        <n-radio-group v-model:value="gender" size="small" @update:value="load">
          <n-radio-button value="male">男频</n-radio-button>
          <n-radio-button value="female">女频</n-radio-button>
        </n-radio-group>
      </div>
    </header>

    <div class="rank-tabs">
      <button
        v-for="t in rankTabs"
        :key="t.key"
        class="rank-tab"
        :class="{ 'rank-tab--active': t.key === activeRank }"
        @click="activeRank = t.key; load()"
      >
        {{ t.name }}
      </button>
    </div>

    <n-spin :show="loading">
      <div v-if="!books.length && !loading" class="empty">
        <n-empty description="暂无榜单数据" />
      </div>
      <div v-else class="book-grid">
        <div v-for="(b, i) in books" :key="i" class="book-item" @click="openBook(b)">
          <span class="book-rank">{{ b.rankIndex }}</span>
          <NovelCard
            :cover-url="b.coverUrl"
            :title="b.title"
            :author="b.author"
            :latest-chapter="b.resolved?.latestChapter"
          />
          <span class="book-status">{{ b.resolved ? '已关联' : '解析中…' }}</span>
        </div>
      </div>
    </n-spin>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 800; color: var(--text-primary); }
.rank-tabs { display: flex; gap: 6px; margin-bottom: 20px; }
.rank-tab {
  padding: 6px 16px; border-radius: 999px; font-size: 13px;
  background: var(--bg-elevated); color: var(--text-secondary);
  border: 1px solid var(--border); cursor: pointer; transition: all 0.15s;
}
.rank-tab:hover { color: var(--text-primary); border-color: var(--accent); }
.rank-tab--active { background: var(--accent-bg); color: var(--accent); border-color: var(--accent); }
.book-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 18px; }
.book-item { position: relative; }
.book-rank {
  position: absolute; top: -6px; left: -6px; z-index: 1;
  width: 24px; height: 24px; border-radius: 8px;
  background: var(--accent); color: #fff; font-size: 12px; font-weight: 700;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 2px 6px var(--accent-glow);
}
.book-status {
  position: absolute; bottom: 6px; right: 6px; z-index: 1;
  font-size: 11px; padding: 2px 8px; border-radius: 999px;
  background: rgba(0,0,0,0.55); color: #fff;
}
.empty { padding: 80px 0; }
</style>
