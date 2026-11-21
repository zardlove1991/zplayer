<script setup lang="ts">
// 片库页（收藏 + 历史，2026-11-21 按设计稿家族语言还原：
// eyebrow 大标题+计数 pill、下划线 tab、收藏网格卡（悬浮播放/移除星、底部进度条）、
// 历史继续观看 hero + 状态 chips + 折叠已看完 + 按天分组行列表、虚线环空态。
// 设计稿：OpenDesign 9b24961a 项目 favorites.html + history.html（token 映射到主题变量，
// 蓝紫主题下与设计稿一致，其余主题自动跟随——redesign.css 同约定）。
// 数据语义（诚实数据红线）：无假数据控件——记录开关/批量管理/按年份排序（FavoriteItem 无 year）
// 不做，登记为后续项。海报走自愈链（shared poster-heal）+ 字节快照（AppPlatformConfig.poster）。
import { ref, computed, watch, onActivated, reactive } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NModal, NIcon, NPopconfirm } from 'naive-ui'
import {
  FilmOutline,
  TrashOutline,
  Star,
  TimeOutline,
  PlayOutline,
  CheckmarkOutline,
  ChevronDownOutline,
} from '@vicons/ionicons5'
import { useFavoriteStore, useHistoryStore, useSiteStore, refreshUpdates, useUpdatesStore, healVideoPic } from '@zplayer/shared/video'
import type { FavoriteItem, HistoryItem } from '@zplayer/shared/video'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import { scheduleDataSync } from '@/utils/webdav'

defineOptions({ name: 'Library' })

const router = useRouter()
const route = useRoute()
const favoriteStore = useFavoriteStore()
const historyStore = useHistoryStore()
const siteStore = useSiteStore()
const updatesStore = useUpdatesStore()

// 初始 tab 支持 query 指定（?tab=history，顶栏「继续观看 → 查看全部」深链用）；
// KeepAlive 活着时深链再进也要切 tab（watch query）。
const activeTab = ref<'favorites' | 'history'>(route.query.tab === 'history' ? 'history' : 'favorites')
watch(() => route.query.tab, (t) => {
  if (t === 'history') activeTab.value = 'history'
})

onActivated(() => {
  updatesStore.ensureSchema()
  refreshUpdates()
  void loadSnapshotUrls()
})

/* ─── 海报自愈链 + 本地快照（desktop poster 桥恒注入）─── */
const snapshotUrls = reactive(new Map<string, string>())
const failedUrls = reactive(new Set<string>())

function itemKey(id: string, siteId: string) {
  return `${siteId}:${id}`
}

/** 快照解析：进页（KeepAlive 激活）时按收藏∪历史逐条问桥，命中即记录（空串占位防重问）。 */
async function loadSnapshotUrls() {
  const bridge = getAppPlatform().poster
  if (!bridge) return
  const items = [...favoriteStore.favorites, ...historyStore.history]
  for (const item of items) {
    const k = itemKey(item.id, item.siteId)
    if (snapshotUrls.has(k)) continue
    const url = await bridge.resolveSnapshot(item.siteId, item.id)
    snapshotUrls.set(k, url || '')
  }
}

/** 海报 src 解析优先级：本地字节快照 → 网络（imageUrl 已含非凡换域改写）→ heal 换新 → 占位。 */
function posterSrcOf(item: { id: string, pic?: string, siteId: string }): string | undefined {
  const snap = snapshotUrls.get(itemKey(item.id, item.siteId))
  if (snap) return snap
  const net = item.pic ? getAppPlatform().imageUrl(item.pic) : ''
  return net && !failedUrls.has(net) ? net : undefined
}

/** @error：标记 URL 失败（占位浮现）+ 自愈（healVideoPic 内含 single-flight/负缓存/并发闸）。 */
function onPosterError(item: { id: string, pic?: string, siteId: string }) {
  const net = item.pic ? getAppPlatform().imageUrl(item.pic) : ''
  if (net) failedUrls.add(net)
  void healItem(item)
}

/** @load：网络图加载成功 → 预防性字节快照（越用越免疫）；快照 src 不重复捕获。 */
function onPosterLoad(item: { id: string, pic?: string, siteId: string }, el: Event) {
  const src = (el.target as HTMLImageElement)?.src
  const snap = snapshotUrls.get(itemKey(item.id, item.siteId))
  if (snap && src === snap) return
  if (item.pic) getAppPlatform().poster?.save(item.siteId, item.id, item.pic)
}

async function healItem(item: { id: string, pic?: string, siteId: string }) {
  const fresh = await healVideoPic(item.siteId, item.id)
  if (!fresh) return
  favoriteStore.updateFavoritePic(item.id, item.siteId, fresh)
  historyStore.updateHistoryPic(item.id, item.siteId, fresh)
}

/* ─── 收藏：类型 chips + 排序 + 网格卡 ─── */
const catFilter = ref('all')
const sortMode = ref<'recent' | 'title'>('recent')

const catChips = computed(() => {
  const map = new Map<string, number>()
  for (const f of favoriteStore.favorites) {
    const t = f.type || '其他'
    map.set(t, (map.get(t) || 0) + 1)
  }
  const rest = [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, n]) => ({ key: label, label, n }))
  return [{ key: 'all', label: '全部', n: favoriteStore.favorites.length }, ...rest]
})

const filteredFavorites = computed(() => {
  let list = favoriteStore.favorites
  if (catFilter.value !== 'all') {
    list = list.filter(f => (f.type || '其他') === catFilter.value)
  }
  if (sortMode.value === 'title') {
    list = [...list].sort((a, b) => a.name.localeCompare(b.name, 'zh'))
  }
  return list
})

/** 收藏卡「已看 N%」：取该 (id, siteId) 最近一条历史（history[0] 序 = 最近）算进度比。 */
function favPctOf(item: { id: string, siteId: string }): number {
  const h = historyStore.history.find(h => h.id === item.id && h.siteId === item.siteId)
  if (!h || !h.duration) return 0
  return Math.min(100, Math.round((h.progress / h.duration) * 100))
}

/* ─── 历史：状态 chips + 折叠已看完 + 按天分组 ─── */
/** 「已看完」判定：进度/时长 ≥90%（宁缺勿滥——播了几分钟的绝不显示已看完）。 */
const DONE_RATIO = 0.9
function isDoneOf(item: HistoryItem): boolean {
  return item.duration > 0 && item.progress / item.duration >= DONE_RATIO
}

const stateFilter = ref<'all' | 'ing' | 'done'>('all')
const COLLAPSE_KEY = 'zplayer:library-collapse-done'
const collapseDone = ref(localStorage.getItem(COLLAPSE_KEY) !== '0')

function toggleCollapse() {
  collapseDone.value = !collapseDone.value
  localStorage.setItem(COLLAPSE_KEY, collapseDone.value ? '1' : '0')
}

interface HistoryRow {
  item: HistoryItem
  done: boolean
  pct: number
  time: string
}
interface HistoryGroup {
  key: string
  label: string
  date: string
  /** 折叠开态下可见行 = 未看完行；foldCount>0 时组尾追加折叠行 */
  rows: HistoryRow[]
  doneRows: HistoryRow[]
}

const DAY = 86400000
const visibleGroups = computed<HistoryGroup[]>(() => {
  const startOfDay = new Date(new Date().setHours(0, 0, 0, 0)).getTime()
  const buckets: Record<string, HistoryRow[]> = { today: [], yesterday: [], week: [], earlier: [] }
  for (const h of historyStore.history) {
    const ts = h.updatedAt
    const d = new Date(ts)
    const hhmm = d.toTimeString().slice(0, 5)
    let bucket = 'earlier'
    let time = hhmm
    if (ts >= startOfDay) {
      bucket = 'today'
    }
    else if (ts >= startOfDay - DAY) {
      bucket = 'yesterday'
      time = `昨天 ${hhmm}`
    }
    else if (ts >= startOfDay - 6 * DAY) {
      bucket = 'week'
      const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]
      time = `${wd} ${hhmm}`
    }
    else {
      // 更早：M/D HH:mm（不丢日期）
      time = `${d.getMonth() + 1}/${d.getDate()} ${hhmm}`
    }
    const pct = h.duration ? Math.min(100, Math.round((h.progress / h.duration) * 100)) : 0
    buckets[bucket].push({ item: h, done: isDoneOf(h), pct, time })
  }
  const order: Array<[string, string, string]> = [
    ['today', '今天', ''],
    ['yesterday', '昨天', ''],
    ['week', '本周', ''],
    ['earlier', '更早', ''],
  ]
  const foldable = collapseDone.value && stateFilter.value === 'all'
  return order
    .filter(([k]) => buckets[k].length > 0)
    .map(([k, label, date]) => {
      const all = buckets[k].filter(r =>
        stateFilter.value === 'all' || (stateFilter.value === 'ing' ? !r.done : r.done),
      )
      const doneRows = all.filter(r => r.done)
      const rows = foldable ? all.filter(r => !r.done) : all
      return { key: k, label, date, rows, doneRows }
    })
})

/** 继续观看 hero：第一条未看完（全看完则取最新一条，显示「上次看完」）。 */
const resumeHero = computed(() => {
  const list = historyStore.history
  if (!list.length) return null
  const item = list.find(h => !isDoneOf(h)) || list[0]
  const pct = item.duration ? Math.min(100, Math.round((item.progress / item.duration) * 100)) : 0
  const done = isDoneOf(item)
  const when = new Date(item.updatedAt)
  const time = `${when.getMonth() + 1}/${when.getDate()} ${when.toTimeString().slice(0, 5)}`
  return { item, pct, done, time, siteName: getSiteName(item.siteId) }
})

/* ─── 派生量 ─── */
const activeItems = computed(() =>
  activeTab.value === 'favorites' ? favoriteStore.favorites : historyStore.history,
)
const ingCount = computed(() => historyStore.history.filter(h => !isDoneOf(h)).length)
const doneCount = computed(() => historyStore.history.length - ingCount.value)
const foldable = computed(() => collapseDone.value && stateFilter.value === 'all')

/** 折叠开：组内显示未看完行，展开态追加已看完行（fold-row 恒在组尾）。 */
function displayRowsOf(g: HistoryGroup): HistoryRow[] {
  if (!foldable.value || !expandedDays.has(g.key)) return g.rows
  return [...g.rows, ...g.doneRows]
}

/* ─── 动作 ─── */
function switchTab(tab: 'favorites' | 'history') {
  activeTab.value = tab
  // 深链 query 不残留（/favorites?tab=history 切回收藏时清掉，避免下次进页又被带进历史 tab）
  if (route.query.tab && tab === 'favorites') {
    router.replace({ path: '/favorites' })
  }
}

/** 收藏 → 详情（带 ep/flag 深链，详情页直接定位到上次的集与线路）。 */
function goFavoriteDetail(item: FavoriteItem) {
  if (item.siteId !== siteStore.currentSiteId) siteStore.setCurrentSite(item.siteId)
  const hist = historyStore.history.find(
    h => h.id === item.id && h.siteId === item.siteId,
  )
  const query: Record<string, string> = {}
  if (hist && Number.isInteger(hist.episodeIndex) && hist.episodeIndex >= 0) {
    query.ep = String(hist.episodeIndex)
    if (hist.playFlag) query.flag = hist.playFlag
  }
  router.push({ path: `/detail/${item.id}`, query })
}

/** 历史 → 播放（带完整 playUrls 快速链）。 */
function goHistoryPlay(item: HistoryItem) {
  if (!item.playUrls?.length) {
    goFavoriteDetailToSite(item.id, item.siteId)
    return
  }
  if (item.siteId !== siteStore.currentSiteId) siteStore.setCurrentSite(item.siteId)
  router.push({
    path: '/player',
    query: {
      id: item.id,
      name: encodeURIComponent(item.name),
      pic: encodeURIComponent(item.pic || ''),
      flag: encodeURIComponent(item.playFlag),
      index: String(item.episodeIndex),
      urls: encodeURIComponent(JSON.stringify(item.playUrls)),
    },
  })
}

/** 历史行无 playUrls（老记录）→ 详情页兜底，先切站。 */
function goFavoriteDetailToSite(id: string, siteId: string) {
  if (siteId !== siteStore.currentSiteId) siteStore.setCurrentSite(siteId)
  router.push({ path: `/detail/${id}` })
}

function getSiteName(siteId: string): string {
  return siteStore.sites.find(s => s.id === siteId)?.name || '未知源'
}

function toggleFav(item: FavoriteItem) {
  favoriteStore.removeFavorite(item.id, item.siteId)
  getAppPlatform().poster?.forget(item.siteId, item.id)
  scheduleDataSync()
}

function deleteHistory(item: HistoryItem) {
  historyStore.removeHistory(item.id, item.siteId)
  getAppPlatform().poster?.forget(item.siteId, item.id)
  scheduleDataSync()
}

/* ─── 清空确认弹窗 ─── */
const showClearModal = ref(false)
const clearTarget = ref<'favorites' | 'history'>('favorites')
function confirmClear() {
  if (activeTab.value === 'favorites') favoriteStore.clearFavorites()
  else historyStore.clearHistory()
  scheduleDataSync()
  showClearModal.value = false
}

/* ─── 卡片悬浮分享（platform.cardShare 注入才渲染）─── */
const cardShare = getAppPlatform().cardShare
function shareCard(item: FavoriteItem | HistoryItem) {
  cardShare?.({ id: item.id, name: item.name, pic: item.pic }, { siteId: item.siteId })
}

/* ─── 展示辅助 ─── */
function fmtDate(ts: number) {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

function fmtDur(s: number) {
  if (!s || s <= 0) return '0:00'
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = Math.floor(s % 60)
  const pad = (v: number) => String(v).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(ss)}` : `${m}:${pad(ss)}`
}

/** 折叠行展开/收起（组键为 day bucket key）。 */
const expandedDays = reactive(new Set<string>())
function toggleDay(key: string) {
  if (expandedDays.has(key)) expandedDays.delete(key)
  else expandedDays.add(key)
}

/** 更新角标（refreshUpdates 实时更新数）：有新集的收藏卡显示「更新至第 N 集」。 */
function trackedOf(id: string, siteId: string) {
  return updatesStore.tracked.find(t => t.id === id && t.siteId === siteId)
}

const headerTitle = computed(() => (activeTab.value === 'favorites' ? '收藏' : '观看历史'))
const activeCount = computed(() =>
  activeTab.value === 'favorites' ? favoriteStore.favorites.length : historyStore.history.length,
)
</script>

<template>
  <div class="library">
    <div class="library-inner">
      <header class="page-head">
        <div>
          <p class="eyebrow">我的片库</p>
          <h1>{{ headerTitle }} <span class="count num">{{ activeCount }}</span></h1>
        </div>
        <div class="head-actions">
          <span v-if="activeTab === 'favorites' && favoriteStore.favorites.length" class="select-wrap">
            <select v-model="sortMode" aria-label="排序方式">
              <option value="recent">最近收藏</option>
              <option value="title">按名称</option>
            </select>
            <n-icon :size="14" class="sel-chev"><ChevronDownOutline /></n-icon>
          </span>
          <button v-if="activeItems.length" class="btn btn-danger-ghost" @click="showClearModal = true">
            <n-icon :size="15"><TrashOutline /></n-icon>
            <span>清空{{ activeTab === 'favorites' ? '收藏' : '历史' }}</span>
          </button>
        </div>
      </header>

      <nav class="tabs">
        <div class="tabs-main">
          <button class="tab" :class="{ 'is-on': activeTab === 'favorites' }" @click="switchTab('favorites')">
            收藏 <span class="n num">{{ favoriteStore.favorites.length }}</span>
          </button>
          <button class="tab" :class="{ 'is-on': activeTab === 'history' }" @click="switchTab('history')">
            历史 <span class="n num">{{ historyStore.history.length }}</span>
          </button>
        </div>
        <span class="tabs-note"><span class="dot"></span>随播放自动记录 · 进度云同步</span>
      </nav>

      <!-- 收藏 -->
      <template v-if="activeTab === 'favorites'">
        <div v-if="favoriteStore.favorites.length" class="chips">
          <button
            v-for="c in catChips"
            :key="c.key"
            class="chip"
            :class="{ 'is-on': catFilter === c.key }"
            @click="catFilter = c.key"
          >
            {{ c.label }} <span class="n num">{{ c.n }}</span>
          </button>
        </div>

        <section v-if="favoriteStore.favorites.length === 0" class="empty">
          <div class="mark" aria-hidden="true"><span class="mark-ring"></span><span class="tile a"></span><span class="tile front"><n-icon :size="24"><FilmOutline /></n-icon></span></div>
          <h2>还没有收藏</h2>
          <p>在影片详情页点 ★，喜欢的电影与剧集就会留在这里。</p>
          <button class="btn btn-primary" @click="router.push('/')">
            <n-icon :size="15"><FilmOutline /></n-icon><span>去首页逛逛</span>
          </button>
        </section>
        <section v-else-if="filteredFavorites.length === 0" class="empty empty-filter">
          <h2>没有该分类的收藏</h2>
        </section>
        <section v-else class="grid">
          <article
            v-for="item in filteredFavorites"
            :key="`${item.id}-${item.siteId}`"
            class="f-card"
            @click="goFavoriteDetail(item)"
          >
            <div class="f-poster">
              <img
                v-if="posterSrcOf(item)"
                :src="posterSrcOf(item)"
                :alt="item.name"
                loading="lazy"
                decoding="async"
                @error="onPosterError(item)"
                @load="onPosterLoad(item, $event)"
              >
              <div v-else class="poster-fallback"><n-icon :size="26"><FilmOutline /></n-icon></div>
              <button class="f-star" title="取消收藏" @click.stop="toggleFav(item)">
                <n-icon :size="14"><Star /></n-icon>
  </button>
              <button class="f-play" @click.stop="goFavoriteDetail(item)">
                <n-icon :size="12"><PlayOutline /></n-icon><span>播放</span>
              </button>
              <span v-if="favPctOf(item) > 0" class="f-bar"><span :style="{ width: `${favPctOf(item)}%` }"></span></span>
            </div>
            <h3 class="f-title">{{ item.name }}</h3>
            <p class="f-meta">{{ item.type ? `${item.type} · ` : '' }}{{ getSiteName(item.siteId) }}</p>
            <p class="f-date">
              <span>{{ fmtDate(item.addedAt) }}</span>
              <span v-if="trackedOf(item.id, item.siteId)?.newCount" class="update-flag">更新至第{{ trackedOf(item.id, item.siteId)!.lastEpisodeCount }}集</span>
              <span v-if="favPctOf(item) > 0" class="prog">已看 {{ favPctOf(item) }}%</span>
            </p>
          </article>
        </section>
      </template>

      <!-- 历史 -->
      <template v-else>
        <section v-if="resumeHero" class="resume">
          <span class="resume-glow" :style="{ backgroundImage: `url(${posterSrcOf(resumeHero.item) || ''})` }"></span>
          <span class="resume-veil"></span>
          <div class="resume-body">
            <p class="resume-kicker">{{ resumeHero.done ? '上次看完' : '继续观看' }} <b>·</b> <span class="num">{{ resumeHero.time }}</span></p>
            <h2>{{ resumeHero.item.name }} <span v-if="resumeHero.item.episodeName" class="resume-ep num">{{ resumeHero.item.episodeName }}</span></h2>
            <p class="resume-meta">
              {{ resumeHero.siteName }}
              <span class="sep">·</span>
              <span class="num">{{ fmtDur(resumeHero.item.progress) }} / {{ fmtDur(resumeHero.item.duration) }}</span>
            </p>
            <div class="resume-progress"><span class="bar"><span :style="{ width: `${resumeHero.pct}%` }"></span></span><span class="num">{{ resumeHero.pct }}%</span></div>
            <div class="resume-actions">
              <button class="btn btn-primary" @click="goHistoryPlay(resumeHero.item)">
                <n-icon :size="14"><PlayOutline /></n-icon><span>继续播放</span>
              </button>
            </div>
          </div>
          <div class="resume-art">
            <img
              v-if="posterSrcOf(resumeHero.item)"
              :src="posterSrcOf(resumeHero.item)"
              :alt="resumeHero.item.name"
              @error="onPosterError(resumeHero.item)"
              @load="onPosterLoad(resumeHero.item, $event)"
            >
          </div>
        </section>

        <div v-if="historyStore.history.length" class="list-bar">
          <div class="chips">
            <button class="chip" :class="{ 'is-on': stateFilter === 'all' }" @click="stateFilter = 'all'">全部 <span class="n num">{{ historyStore.history.length }}</span></button>
            <button class="chip" :class="{ 'is-on': stateFilter === 'ing' }" @click="stateFilter = 'ing'">未看完 <span class="n num">{{ ingCount }}</span></button>
            <button class="chip" :class="{ 'is-on': stateFilter === 'done' }" @click="stateFilter = 'done'">已看完 <span class="n num">{{ doneCount }}</span></button>
          </div>
          <span v-if="stateFilter === 'all' && historyStore.history.length" class="rec">
            <button class="switch" :class="{ 'is-checked': collapseDone }" role="switch" :aria-checked="collapseDone" @click="toggleCollapse"><span class="knob"></span></button>
            <span>折叠已看完</span>
          </span>
        </div>

        <section v-if="historyStore.history.length === 0" class="empty">
          <div class="mark" aria-hidden="true"><span class="mark-ring"></span><span class="tile a"></span><span class="tile front"><n-icon :size="22"><TimeOutline /></n-icon></span></div>
          <h2>还没有观看记录</h2>
          <p>播放任意影片后，进度与时间会按天整理在这里。</p>
          <button class="btn btn-primary" @click="router.push('/')">
            <n-icon :size="15"><FilmOutline /></n-icon><span>去首页逛逛</span>
          </button>
        </section>
        <section v-else-if="visibleGroups.length === 0" class="empty empty-filter">
          <h2>没有{{ stateFilter === 'ing' ? '未看完' : '已看完' }}的影片</h2>
        </section>
        <template v-else>
          <section v-for="g in visibleGroups" :key="g.key" class="day-group">
            <div class="day-head">
              <h2>{{ g.label }}</h2>
              <span class="day-date num">{{ g.date }}</span>
              <span class="day-n num">{{ g.rows.length + g.doneRows.length }} 条</span>
            </div>
            <div class="rows">
              <article
                v-for="row in displayRowsOf(g)"
                :key="`${row.item.id}-${row.item.siteId}-${row.item.playFlag}`"
                class="h-row"
                :class="{ 'is-done': row.done }"
                @click="goHistoryPlay(row.item)"
              >
                <span class="h-thumb">
                  <img
                    v-if="posterSrcOf(row.item)"
                    :src="posterSrcOf(row.item)"
                    :alt="row.item.name"
                    loading="lazy"
                    decoding="async"
                    @error="onPosterError(row.item)"
                    @load="onPosterLoad(row.item, $event)"
                  >
                </span>
                <div class="h-main">
                  <h3 class="h-title">
                    <span class="t">{{ row.item.name }}</span>
                    <span v-if="row.item.episodeName" class="h-ep num">{{ row.item.episodeName }}</span>
                    <span v-if="row.done" class="done-tag"><n-icon :size="11"><CheckmarkOutline /></n-icon>已看完</span>
                  </h3>
                  <p class="h-meta">{{ getSiteName(row.item.siteId) }} <span class="num">· {{ row.time }} 观看</span></p>
                  <div class="h-progress">
                    <span class="bar"><span :style="{ width: `${row.pct}%` }"></span></span>
                    <span class="time num">{{ fmtDur(row.item.progress) }} / {{ fmtDur(row.item.duration) }}</span>
                    <span class="pct num">{{ row.pct }}%</span>
                  </div>
                </div>
                <div class="h-actions">
                  <button class="h-resume" @click.stop="goHistoryPlay(row.item)">
                    <n-icon :size="12"><PlayOutline /></n-icon><span>{{ row.done ? '重看' : '继续' }}</span>
                  </button>
                  <n-popconfirm @positive-click="deleteHistory(row.item)">
                    <template #trigger>
                      <button class="h-del" @click.stop>
                        <n-icon :size="14"><TrashOutline /></n-icon>
                      </button>
                    </template>
                    删除这条记录？
                  </n-popconfirm>
                </div>
              </article>
              <button
                v-if="foldable && g.doneRows.length"
                class="fold-row"
                :aria-expanded="expandedDays.has(g.key)"
                @click="toggleDay(g.key)"
              >
                <span class="fold-ic"><n-icon :size="11"><CheckmarkOutline /></n-icon></span>
                <span class="fold-text">已看完 <b class="num">{{ g.doneRows.length }}</b> 条</span>
                <span class="fold-action">{{ expandedDays.has(g.key) ? '收起' : '展开' }}<n-icon :size="12" class="fold-chev"><ChevronDownOutline /></n-icon></span>
              </button>
            </div>
          </section>
        </template>
      </template>
    </div>

    <n-modal v-model:show="showClearModal" preset="dialog" :title="`清空${headerTitle}`" positive-text="确认清空" negative-text="取消" @positive-click="confirmClear" @negative-click="showClearModal = false">
      <p style="color: var(--text-secondary); margin: 0;">确定要清空所有{{ headerTitle }}记录吗？此操作不可恢复。</p>
    </n-modal>
  </div>
</template>

<style scoped>
/* 设计稿 token → 主题变量映射（redesign.css 同约定）：field=bg-elevated 45% 混 bg-base、
   wash=白 4%、text-3=secondary 80% 混 muted、gold=--rating、shadow=shadow-lg */
.library {
  height: 100%;
  overflow-y: auto;
  padding: 30px 28px 40px;
}
.library-inner {
  max-width: 1120px;
  margin: 0 auto;
}
.num {
  font-family: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

/* ─── 页头 ─── */
.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
}
.eyebrow {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 11.5px;
  letter-spacing: 0.14em;
  color: var(--text-muted);
  margin: 0;
}
.eyebrow::before {
  content: '';
  width: 14px;
  height: 1px;
  background: var(--border-hover);
}
.page-head h1 {
  font-size: 30px;
  font-weight: 750;
  letter-spacing: -0.02em;
  line-height: 1.1;
  margin: 9px 0 0;
  display: flex;
  align-items: center;
  gap: 12px;
}
.count {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 5px 9px;
}
.head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 22px;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 38px;
  padding: 0 16px;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.btn-danger-ghost {
  border-color: color-mix(in oklab, var(--danger) 22%, transparent);
  color: var(--danger);
}
.btn-danger-ghost:hover {
  border-color: var(--danger);
  background: color-mix(in oklab, var(--danger) 12%, transparent);
}
.btn-primary {
  background: var(--accent-gradient, var(--accent));
  color: #fff;
}
.btn-primary:hover {
  filter: brightness(1.08);
}

/* ─── tabs ─── */
.tabs {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  margin-top: 26px;
  border-bottom: 1px solid var(--border);
}
.tabs-main {
  display: flex;
  gap: 30px;
}
.tab {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 0 1px 13px;
  font-size: 14px;
  color: var(--text-secondary);
  cursor: pointer;
}
.tab:hover {
  color: var(--text-primary);
}
.tab.is-on {
  color: var(--text-primary);
  font-weight: 600;
}
.tab.is-on::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  border-radius: 2px 2px 0 0;
  background: var(--accent);
}
.tab .n {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: 999px;
  min-width: 24px;
  text-align: center;
  padding: 4px 6px;
}
.tab.is-on .n {
  color: var(--text-secondary);
  border-color: var(--border-hover);
}
.tabs-note {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--text-muted);
  padding-bottom: 13px;
  white-space: nowrap;
}
.tabs-note .dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--text-muted);
}

/* ─── chips / 排序 ─── */
.chips {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 20px;
}
.chip {
  height: 32px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12.5px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.chip:hover {
  color: var(--text-primary);
  border-color: var(--border-hover);
}
.chip.is-on {
  color: var(--text-primary);
  background: var(--bg-hover);
  border-color: var(--border-hover);
  font-weight: 600;
}
.chip .n {
  font-size: 11px;
  color: var(--text-muted);
}
.chip.is-on .n {
  color: var(--text-secondary);
}
.select-wrap {
  position: relative;
  display: flex;
  align-items: center;
}
.select-wrap select {
  appearance: none;
  -webkit-appearance: none;
  height: 38px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  font-size: 12.5px;
  padding: 0 34px 0 12px;
  color: var(--text-secondary);
  cursor: pointer;
}
.select-wrap select:hover {
  border-color: var(--border-hover);
  color: var(--text-primary);
}
.sel-chev {
  position: absolute;
  right: 10px;
  pointer-events: none;
  color: var(--text-muted);
}

/* ─── list-bar（状态 chips + 折叠开关）─── */
.list-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-top: 20px;
}
.list-bar .chips {
  margin-top: 0;
}
.rec {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 12.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.switch {
  width: 36px;
  height: 20px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-hover);
  position: relative;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
  flex: none;
}
.switch .knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--text-muted);
  transition: transform 0.15s, background 0.15s;
}
.switch.is-checked {
  background: var(--text-primary);
  border-color: var(--text-primary);
}
.switch.is-checked .knob {
  transform: translateX(16px);
  background: var(--bg-base);
}

/* ─── 继续观看 hero ─── */
.resume {
  position: relative;
  overflow: hidden;
  isolation: isolate;
  margin-top: 20px;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--bg-surface);
  display: grid;
  grid-template-columns: minmax(0, 1fr) 250px;
  min-height: 248px;
}
.resume-glow {
  position: absolute;
  inset: -60px;
  z-index: 0;
  background-size: cover;
  background-position: center 30%;
  filter: blur(44px) saturate(1.35) brightness(1.06);
  opacity: 0.68;
  transform: scale(1.15);
}
.resume-veil {
  position: absolute;
  inset: 0;
  z-index: 1;
  background:
    linear-gradient(90deg,
      color-mix(in oklab, var(--bg-base) 97%, transparent) 0%,
      color-mix(in oklab, var(--bg-base) 90%, transparent) 46%,
      color-mix(in oklab, var(--bg-base) 34%, transparent) 78%,
      color-mix(in oklab, var(--bg-base) 8%, transparent) 100%),
    linear-gradient(0deg,
      color-mix(in oklab, var(--bg-surface) 74%, transparent),
      transparent 52%);
}
.resume-body {
  position: relative;
  z-index: 2;
  padding: 28px 10px 28px 32px;
  min-width: 0;
}
.resume-kicker {
  font-size: 12px;
  color: var(--text-secondary);
  letter-spacing: 0.02em;
  margin: 0;
}
.resume-kicker b {
  color: var(--text-muted);
  font-weight: 400;
}
.resume h2 {
  font-size: 26px;
  font-weight: 750;
  letter-spacing: -0.015em;
  margin: 9px 0 0;
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.resume-ep {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  border: 1px solid var(--border-hover);
  border-radius: 6px;
  padding: 5px 8px;
  background: color-mix(in oklab, var(--bg-base) 55%, transparent);
}
.resume-meta {
  font-size: 12.5px;
  color: var(--text-secondary);
  margin: 8px 0 0;
}
.resume-meta .sep {
  color: var(--text-muted);
  margin: 0 6px;
}
.resume-progress {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 16px;
  max-width: 400px;
}
.resume-progress .bar {
  flex: 1;
  height: 4px;
  border-radius: 2px;
  background: color-mix(in oklab, var(--text-primary) 15%, transparent);
  overflow: hidden;
}
.resume-progress .bar > span {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: var(--text-primary);
}
.resume-progress .num {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.resume-actions {
  display: flex;
  gap: 10px;
  margin-top: 20px;
  flex-wrap: wrap;
}
.resume-art {
  position: relative;
  z-index: 2;
  padding: 24px 30px 24px 0;
  justify-self: center;
}
.resume-art img {
  width: 152px;
  height: auto;
  display: block;
  border-radius: 10px;
  border: 1px solid var(--border-hover);
  box-shadow: var(--shadow-lg);
}

/* ─── 收藏网格卡 ─── */
.grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 26px 20px;
  margin-top: 22px;
  align-items: start;
}
.f-card {
  min-width: 0;
  cursor: pointer;
}
.f-poster {
  position: relative;
  aspect-ratio: 2/3;
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  transition: transform 0.18s, border-color 0.18s, box-shadow 0.18s;
}
.f-card:hover .f-poster {
  transform: translateY(-3px);
  border-color: var(--border-hover);
  box-shadow: var(--shadow-lg);
}
.f-poster img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.poster-fallback {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--text-muted);
}
.f-poster::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(to top,
    color-mix(in oklab, var(--bg-base) 92%, transparent),
    transparent 46%);
  opacity: 0;
  transition: opacity 0.18s;
  pointer-events: none;
}
.f-card:hover .f-poster::after {
  opacity: 1;
}
.f-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  background: color-mix(in oklab, var(--text-primary) 14%, transparent);
  z-index: 2;
}
.f-bar > span {
  display: block;
  height: 100%;
  background: color-mix(in oklab, var(--text-primary) 82%, transparent);
}
.f-star {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 4;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  background: color-mix(in oklab, var(--bg-surface) 62%, transparent);
  backdrop-filter: blur(8px);
  border: 1px solid var(--border-hover);
  color: var(--rating);
  opacity: 0;
  transition: opacity 0.15s, background 0.15s, color 0.15s;
}
.f-card:hover .f-star {
  opacity: 1;
}
.f-star:hover {
  color: var(--text-primary);
  background: var(--bg-elevated);
}
.f-play {
  position: absolute;
  left: 12px;
  bottom: 14px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 13px;
  border-radius: 9px;
  background: color-mix(in oklab, var(--bg-surface) 62%, transparent);
  backdrop-filter: blur(8px);
  border: 1px solid var(--border-hover);
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 600;
  opacity: 0;
  transform: translateY(5px);
  transition: opacity 0.15s, transform 0.15s, background 0.15s;
}
.f-card:hover .f-play {
  opacity: 1;
  transform: none;
}
.f-play:hover {
  background: var(--bg-elevated);
}
.f-title {
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  margin: 12px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.f-meta {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 2px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.f-date {
  font-size: 11px;
  color: var(--text-muted);
  margin: 3px 0 0;
  display: flex;
  gap: 7px;
  align-items: center;
  flex-wrap: wrap;
}
.f-date .prog {
  color: color-mix(in oklab, var(--text-secondary) 85%, transparent);
}
.f-date .update-flag {
  color: var(--accent);
  font-weight: 600;
}

/* ─── 历史按天分组行列表 ─── */
.day-group {
  margin-top: 32px;
}
.day-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.day-head h2 {
  font-size: 15px;
  font-weight: 650;
  letter-spacing: -0.01em;
  margin: 0;
}
.day-date,
.day-n {
  font-size: 11px;
  color: var(--text-muted);
}
.day-n {
  margin-left: auto;
}
.rows {
  display: flex;
  flex-direction: column;
}
.h-row {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr) auto;
  gap: 16px;
  align-items: center;
  padding: 14px 12px;
  margin: 0 -12px;
  border-radius: 11px;
  transition: background 0.15s;
  cursor: pointer;
}
.h-row + .h-row,
.h-row + .fold-row {
  box-shadow: 0 -1px 0 var(--border);
}
.h-row:hover {
  background: color-mix(in oklab, var(--text-primary) 4%, transparent);
}
.h-thumb {
  width: 64px;
  height: 88px;
  border-radius: 9px;
  overflow: hidden;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  flex: none;
}
.h-thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.h-main {
  min-width: 0;
}
.h-title {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.h-title .t {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.h-ep {
  font-size: 10.5px;
  color: var(--text-secondary);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 1px 6px;
  flex: none;
}
.done-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  color: var(--rating);
  flex: none;
}
.h-meta {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 3px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.h-meta .num {
  color: var(--text-muted);
}
.h-progress {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 9px;
}
.h-progress .bar {
  flex: 1;
  max-width: 560px;
  height: 3px;
  border-radius: 2px;
  background: color-mix(in oklab, var(--text-primary) 12%, transparent);
  overflow: hidden;
}
.h-progress .bar > span {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: color-mix(in oklab, var(--text-primary) 82%, transparent);
}
.h-progress .time,
.h-progress .pct {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}
.h-progress .pct {
  min-width: 30px;
  text-align: right;
}
.is-done .h-progress .bar > span {
  background: color-mix(in oklab, var(--text-primary) 34%, transparent);
}
.h-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.h-resume {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid var(--border);
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.h-resume:hover {
  color: var(--text-primary);
  border-color: var(--border-hover);
  background: color-mix(in oklab, var(--text-primary) 4%, transparent);
}
.h-del {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  color: var(--text-muted);
  opacity: 0;
  cursor: pointer;
  transition: opacity 0.15s, background 0.15s, color 0.15s;
}
.h-row:hover .h-del,
.h-del:focus-visible {
  opacity: 1;
}
.h-del:hover {
  color: var(--danger);
  background: color-mix(in oklab, var(--danger) 12%, transparent);
}
.fold-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px;
  margin: 0 -12px;
  border-radius: 11px;
  color: var(--text-secondary);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.fold-row:hover {
  background: color-mix(in oklab, var(--text-primary) 4%, transparent);
  color: var(--text-secondary);
}
.fold-ic {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  display: grid;
  place-items: center;
  color: var(--rating);
  flex: none;
}
.fold-text b {
  color: var(--text-secondary);
  font-weight: 600;
}
.fold-action {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-muted);
  font-size: 12px;
}
.fold-row:hover .fold-action {
  color: var(--text-primary);
}
.fold-chev {
  transition: transform 0.15s;
}
.fold-row[aria-expanded='true'] .fold-chev {
  transform: rotate(180deg);
}

/* ─── 空态 ─── */
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 64px 24px 40px;
}
.empty-filter {
  padding: 40px 24px 20px;
}
.empty h2 {
  font-size: 19px;
  font-weight: 650;
  letter-spacing: -0.01em;
  margin: 0;
}
.empty p {
  color: var(--text-secondary);
  font-size: 13px;
  margin: 8px 0 0;
  max-width: 46ch;
}
.empty .btn {
  margin-top: 22px;
}
.mark {
  position: relative;
  width: 96px;
  height: 96px;
  margin-bottom: 24px;
}
.mark-ring {
  position: absolute;
  inset: 0;
  border: 1.5px dashed var(--border-hover);
  border-radius: 50%;
  animation: spin-slow 30s linear infinite;
}
.tile {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 50px;
  height: 38px;
  border-radius: 10px;
  border: 1px solid var(--border-hover);
  background: var(--bg-elevated);
}
.tile.a {
  transform: translate(-50%, -50%) translate(-9px, -11px) rotate(-9deg);
  opacity: 0.5;
}
.tile.front {
  transform: translate(-50%, -50%);
  display: grid;
  place-items: center;
  color: var(--text-secondary);
  box-shadow: var(--shadow-lg);
}
.tile.front .n-icon {
  color: var(--rating);
}
@keyframes spin-slow {
  to { transform: rotate(360deg); }
}

@media (max-width: 1100px) {
  .grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 920px) {
  .resume {
    grid-template-columns: minmax(0, 1fr);
    min-height: 0;
  }
  .resume-art {
    display: none;
  }
  .resume-body {
    padding: 24px 22px 26px;
  }
  .resume h2 {
    font-size: 22px;
  }
}
@media (max-width: 760px) {
  .grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (prefers-reduced-motion: reduce) {
  .mark-ring {
    animation: none;
  }
}
</style>
