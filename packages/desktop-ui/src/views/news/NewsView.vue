<script setup lang="ts">
import { computed, onActivated, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { NAlert, NButton, NEmpty, NIcon, NSkeleton } from 'naive-ui'
import { RefreshOutline, SettingsOutline } from '@vicons/ionicons5'
import { useNews } from '@zplayer/shared/news'
import type { NewsItem } from '@zplayer/shared/news'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import NewsSourceTabs from '@/components/news/NewsSourceTabs.vue'
import NewsListRow from '@/components/news/NewsListRow.vue'
import NewsCoverCard from '@/components/news/NewsCoverCard.vue'
import { getDesktopPlatform } from '@/platform/current'

defineOptions({ name: 'NewsView' })

const router = useRouter()
const news = useNews()

const groups = computed(() => [
  { label: '热榜', tabs: news.channelTabs.value.map(t => ({ key: t.key, label: t.label, status: t.state?.status })) },
  { label: '订阅', tabs: news.feedTabs.value.map(t => ({ key: t.key, label: t.label, status: t.state?.status })) },
])

const hasAnySource = computed(() =>
  news.channelTabs.value.length > 0 || news.feedTabs.value.length > 0,
)

/** 当前激活源的布局形态（RSS 一律 cover 卡流） */
const activeLayout = computed<'daily' | 'rank' | 'cover'>(() => {
  const tab = news.channelTabs.value.find(t => t.key === news.activeKey.value)
  return tab?.layout ?? 'cover'
})

const activeLabel = computed(() => {
  const key = news.activeKey.value
  return news.channelTabs.value.find(t => t.key === key)?.label
    ?? news.feedTabs.value.find(t => t.key === key)?.label
    ?? '新闻'
})

/** 热度条等比基准：本榜最大 hotValue（zhihu 仅有展示串 → undefined 不画条） */
const maxHotValue = computed(() => {
  if (activeLayout.value !== 'rank') return undefined
  let max = 0
  for (const item of news.activeItems.value) {
    if (item.hotValue != null && item.hotValue > max) max = item.hotValue
  }
  return max > 0 ? max : undefined
})

const updatedAtText = computed(() => {
  const t = news.activeState.value?.fetchedAt
  if (!t) return ''
  const d = new Date(t)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
})

const loadingFirst = computed(() =>
  news.activeState.value?.status === 'loading' && !news.activeItems.value.length,
)

function openUrl(url?: string) {
  if (!url) return
  // 系统默认浏览器打开：Electron IPC / Tauri open_external（P5.1 审核扩 multiWindow），
  // 未注入时降级 window.open（同 PanResultCard / MagnetSearch）
  const invoked = (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow)
    ? getDesktopPlatform().legacy.invoke('zplayer:open-external', url)
    : undefined
  Promise.resolve(invoked)
    .then((handled: unknown) => {
      if (!handled) window.open(url, '_blank', 'noopener')
    })
    .catch(() => window.open(url, '_blank', 'noopener'))
}

/** 按用户偏好的阅读方式打开（设置 → 新闻 → 阅读方式；应用内失败自动降级外部） */
function openWithMode(url?: string) {
  if (!url) return
  if (news.store.readerMode === 'external') {
    openUrl(url)
    return
  }
  // P5.1 审核 P1：双条件（reader_window_open 已接线；单条件时 Tauri 阅读模式静默降级）
  const invoked = (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow)
    ? getDesktopPlatform().legacy.invoke('zplayer:reader:open', url)
    : undefined
  Promise.resolve(invoked)
    .then((handled: unknown) => {
      if (!handled) openUrl(url)
    })
    .catch(() => openUrl(url))
}

function openItem(item: NewsItem) {
  openWithMode(item.url)
}

/** 条目旁 ↗ 按钮：无论偏好如何，始终系统浏览器 */
function openItemExternal(item: NewsItem) {
  openUrl(item.url)
}

function goSettings() {
  router.push('/settings?section=news')
}

onMounted(() => {
  // 激活第一个可用源（热榜优先）
  const first = groups.value.flatMap(g => g.tabs)[0]
  if (first) news.activate(first.key)
})

// keepAlive 回访：页面挂久了数据可能过期，重新激活一次（3 分钟节流 / 60s 按日缓存自会防抖）
onActivated(() => {
  if (news.activeKey.value) news.activate(news.activeKey.value)
})
</script>

<template>
  <div class="news-page -no-drag">
    <PageHeader
      kicker="资讯" title="新闻"
      description="热榜聚合 + RSS 订阅，条目跳转系统浏览器阅读" class="flex-shrink-0"
    >
      <template #side>
        <span v-if="updatedAtText" class="updated-at">更新于 {{ updatedAtText }}</span>
      </template>
    </PageHeader>

    <!-- 未启用任何源 -->
    <div v-if="!hasAnySource" class="center-area flex-shrink-0">
      <n-empty description="热榜频道与订阅源都已停用">
        <template #extra>
          <n-button type="primary" @click="goSettings">
            <template #icon><n-icon aria-hidden="true"><SettingsOutline /></n-icon></template>
            去设置 → 新闻启用源
          </n-button>
        </template>
      </n-empty>
    </div>

    <div v-else class="news-body">
      <NewsSourceTabs :groups="groups" :active-key="news.activeKey.value" @select="news.activate" />

      <div class="news-content">
        <div class="content-head">
          <h2 class="content-title">{{ activeLabel }}</h2>
          <n-button
            size="tiny" quaternary
            :title="news.activeState.value?.status === 'loading' ? '加载中…' : '刷新当前源（3 分钟内自动节流）'"
            @click="news.refreshActive()"
          >
            <template #icon><n-icon aria-hidden="true"><RefreshOutline /></n-icon></template>
            刷新
          </n-button>
        </div>

        <!-- 60s 日报 masthead：日期 + 微语 + 出处 -->
        <div v-if="activeLayout === 'daily' && news.activeState.value?.daily" class="daily-head">
          <div class="daily-date">{{ news.activeState.value.daily.date || '每日晚报' }}</div>
          <p v-if="news.activeState.value.daily.tip" class="daily-tip">
            {{ news.activeState.value.daily.tip }}
          </p>
          <a
            v-if="news.activeState.value.daily.link"
            class="daily-link"
            :href="news.activeState.value.daily.link"
            @click.prevent="openWithMode(news.activeState.value.daily.link)"
          >打开全文 ↗</a>
        </div>

        <!-- 错误条（仅当前激活源失败时；其余源在导航栏标红点） -->
        <n-alert
          v-if="news.activeState.value?.status === 'error'"
          type="error"
          class="error-alert"
          aria-live="polite"
          :title="news.activeState.value.error?.kind === 'parse'
            ? '返回格式异常'
            : news.activeState.value.error?.kind === 'http' ? '服务异常' : '加载失败'"
        >
          <div class="error-body">
            <span>{{ news.activeState.value.error?.message }}</span>
            <n-button size="tiny" type="primary" @click="news.refreshActive()">重试</n-button>
          </div>
        </n-alert>

        <!-- 首载骨架：形态与目标布局一致，避免加载完成瞬间整页跳变 -->
        <div v-if="loadingFirst && activeLayout !== 'cover'" class="list-area">
          <div v-for="i in 8" :key="i" class="skeleton-row">
            <n-skeleton animated text class="sk-line" :width="`${88 - (i % 4) * 9}%`" />
          </div>
        </div>
        <div v-else-if="loadingFirst" class="list-area list-area--grid">
          <div v-for="i in 8" :key="i" class="skeleton-card">
            <n-skeleton animated text class="sk-line" width="88%" />
            <n-skeleton animated text class="sk-line" width="55%" />
            <n-skeleton animated height="72" :sharp="false" class="sk-block" />
          </div>
        </div>

        <!-- 列表 -->
        <template v-else>
          <div v-if="activeLayout === 'daily'" class="list-area">
            <NewsListRow
              v-for="(item, i) in news.activeItems.value"
              :key="item.key"
              :item="item"
              :rank="i + 1"
              variant="daily"
            />
          </div>

          <div v-else-if="activeLayout === 'rank'" class="list-area">
            <NewsListRow
              v-for="(item, i) in news.activeItems.value"
              :key="item.key"
              :item="item"
              :rank="i + 1"
              variant="rank"
              :max-hot-value="maxHotValue"
              @open="openItem"
              @external="openItemExternal"
            />
          </div>

          <div v-else class="list-area list-area--grid">
            <NewsCoverCard
              v-for="item in news.activeItems.value"
              :key="item.key"
              :item="item"
              @open="openItem"
              @external="openItemExternal"
            />
          </div>

          <n-empty
            v-if="news.activeState.value?.status === 'ready' && !news.activeItems.value.length"
            description="暂无内容" size="small" class="list-empty"
          />
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.news-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 24px 28px 0;
}

.center-area {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
}

.updated-at {
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.news-body {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 8px;
}

.news-content {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  padding-bottom: 20px;
}

.content-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  position: sticky;
  top: 0;
  z-index: 1;
  background: color-mix(in oklab, var(--bg) 88%, transparent);
  backdrop-filter: blur(6px);
  padding: 2px 10px 8px;
}
.content-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

/* 60s 日报公告牌：日期大字 + 微语引言 + 出处 */
.daily-head {
  max-width: 860px;
  width: 100%;
  margin: 4px auto 14px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}
.daily-date {
  font-size: 17px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  letter-spacing: 0.02em;
}
.daily-tip {
  margin: 8px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-secondary);
  border-left: 2px solid var(--accent);
  padding-left: 10px;
}
.daily-link {
  display: inline-block;
  margin-top: 8px;
  font-size: 12px;
  color: var(--accent);
  text-decoration: none;
}
.daily-link:hover { text-decoration: underline; }
.daily-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 2px; }

.error-alert {
  max-width: 860px;
  width: 100%;
  margin: 0 auto 12px;
}
.error-body { display: flex; align-items: center; justify-content: space-between; gap: 12px; }

/* 文字流（daily/rank）：限宽阅读列居中 */
.list-area {
  max-width: 860px;
  width: 100%;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* 图文卡（cover）：自适应多列网格铺满内容区，宽窗不再空洞（列数随宽度自动增加） */
.list-area--grid {
  max-width: none;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 12px;
}

.list-empty { margin-top: 24px; }

.skeleton-row { padding: 8px 10px; }
.sk-line { height: 14px; }
.skeleton-card {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--bg-elevated);
}
.sk-block { margin-top: 2px; }
</style>
