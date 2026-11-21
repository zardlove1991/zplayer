<script setup lang="ts">
import { ref, computed, onActivated, reactive } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NModal, NIcon } from 'naive-ui'
import { FilmOutline, TrashOutline, ShareSocialOutline } from '@vicons/ionicons5'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import TabBar from '@zplayer/app-core/components/TabBar.vue'
import EmptyState from '@zplayer/app-core/components/EmptyState.vue'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import { useFavoriteStore, type FavoriteItem } from '@zplayer/shared/video'
import { useHistoryStore, type HistoryItem } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import { refreshUpdates, useUpdatesStore } from '@zplayer/shared/video'
import { healVideoPic } from '@zplayer/shared/video'

// 收藏/历史页（desktop 与 tv 共用，期 2 下沉）。
// 端差异经 AppPlatformConfig 注入：imageUrl（TV 受限域转 data-url）与
// syncAfterMutation（desktop WebDAV 同步，TV 无）。TV 焦点用 data-tv-focus
// 属性标记（desktop 无副作用），.tv-focused 态与 :hover 并列（desktop 空匹配）。

defineOptions({ name: 'Favorites' })

const router = useRouter()
const route = useRoute()
const favoriteStore = useFavoriteStore()
const historyStore = useHistoryStore()
const siteStore = useSiteStore()

// 初始 tab 支持 query 指定（?tab=history，顶栏「继续观看 → 查看全部」深链用）
const activeTab = ref<'favorites' | 'history'>(route.query.tab === 'history' ? 'history' : 'favorites')
const showClearModal = ref(false)

// 更新检测：进页静默刷新（30 分钟节流），有新集的收藏排前 + 列表角标
const updatesStore = useUpdatesStore()
onActivated(() => {
  updatesStore.ensureSchema()
  refreshUpdates()
  void loadSnapshotUrls()
})

/** 某收藏/历史条目的更新跟踪信息（无则 undefined） */
function trackedOf(id: string, siteId: string) {
  return updatesStore.tracked.find(t => t.id === id && t.siteId === siteId)
}
// 收藏 tab 排序：有更新的排前（其余保持原有 addedAt 倒序）
const sortedFavorites = computed(() => {
  const list = favoriteStore.favorites
  const withUpdate = list.filter(f => (trackedOf(f.id, f.siteId)?.newCount ?? 0) > 0)
  if (withUpdate.length === 0) return list
  return [...withUpdate, ...list.filter(f => !withUpdate.includes(f))]
})

const tabs = computed(() => [
  { key: 'favorites', label: '收藏', count: favoriteStore.favorites.length },
  { key: 'history', label: '历史', count: historyStore.history.length },
])

const headerTitle = computed(() => activeTab.value === 'favorites' ? '收藏' : '历史')
const headerDesc = computed(() =>
  activeTab.value === 'favorites'
    ? '收藏的电影与剧集，随时回来'
    : '最近看过的内容，接着看',
)
const activeItems = computed(() =>
  activeTab.value === 'favorites' ? favoriteStore.favorites : historyStore.history,
)

// ── 海报自愈链 + 本地快照（2026-11-21 收藏海报防碎图）──
// 卡片海报解析优先级：本地字节快照（poster 桥，desktop 有 / TV 缺省无）→ 网络 URL
// （imageUrl 已含非凡系换域改写）→ heal 换新 pic → 占位图。background-image 没有
// @error 通路，改 <img>（视觉等价：absolute + object-fit:cover，DiscoverRail 先例）。
const snapshotUrls = reactive(new Map<string, string>())
const failedUrls = reactive(new Set<string>())

function itemKey(id: string, siteId: string) {
  return `${siteId}:${id}`
}

/** 快照解析：进页（KeepAlive 激活）时按收藏∪历史逐条问桥，命中即记录。 */
async function loadSnapshotUrls() {
  const bridge = getAppPlatform().poster
  if (!bridge) return
  const items = [...favoriteStore.favorites, ...historyStore.history]
  for (const item of items) {
    const k = itemKey(item.id, item.siteId)
    if (snapshotUrls.has(k)) continue
    const url = await bridge.resolveSnapshot(item.siteId, item.id)
    if (url) snapshotUrls.set(k, url)
    else snapshotUrls.set(k, '') // 未命中也占位，避免同 key 重复问桥
  }
}

function posterSrcOf(item: { id: string, pic?: string, siteId: string }): string | undefined {
  const snap = snapshotUrls.get(itemKey(item.id, item.siteId))
  if (snap) return snap
  const net = item.pic ? getAppPlatform().imageUrl(item.pic) : ''
  return net && !failedUrls.has(net) ? net : undefined
}

async function healItem(item: { id: string, pic?: string, siteId: string }) {
  const fresh = await healVideoPic(item.siteId, item.id)
  if (!fresh) return
  // 写回 store（favorite/history 双写，两 tab 同片共用一张海报）
  favoriteStore.updateFavoritePic(item.id, item.siteId, fresh)
  historyStore.updateHistoryPic(item.id, item.siteId, fresh)
}

/** @error：标记 URL 失败（占位图浮现）+ 触发自愈。healVideoPic 内含 single-flight/
 *  负缓存/并发闸，N 卡同时碎图不会打爆源站。 */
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

// 当前选中的站点（收藏/历史可能属于不同站点）
function switchSite(siteId: string) {
  if (siteId !== siteStore.currentSiteId) siteStore.setCurrentSite(siteId)
}

// 收藏 → 详情
// 携带上次观看的集数 + 线路作为 query,详情页可直接 scrollIntoView 到指定集
// (不依赖 setTimeout 150ms + history 查找的脆弱时序)
function goFavoriteDetail(item: FavoriteItem) {
  switchSite(item.siteId)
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

// 历史 → 播放（带完整 playUrls）
function goHistoryPlay(item: HistoryItem) {
  if (!item.playUrls?.length) { goFavoriteDetail(item); return }
  switchSite(item.siteId)
  const urls = JSON.stringify(item.playUrls)
  router.push({
    path: '/player',
    query: {
      id: item.id,
      name: encodeURIComponent(item.name),
      pic: encodeURIComponent(item.pic || ''),
      flag: encodeURIComponent(item.playFlag),
      index: String(item.episodeIndex),
      urls: encodeURIComponent(urls),
    },
  })
}

function getSiteName(siteId: string): string {
  return siteStore.sites.find(s => s.id === siteId)?.name || '未知源'
}

function formatTime(ts: number) {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatProgress(progress: number, duration: number) {
  if (!duration) return ''
  return `${Math.round((progress / duration) * 100)}%`
}

function clearAllFavorites() {
  if (!favoriteStore.favorites.length) return
  showClearModal.value = true
}

function clearAllHistory() {
  if (!historyStore.history.length) return
  showClearModal.value = true
}

function confirmClear() {
  if (activeTab.value === 'favorites') favoriteStore.clearFavorites()
  else historyStore.clearHistory()
  getAppPlatform().syncAfterMutation?.()
  showClearModal.value = false
}

function deleteFavorite(item: FavoriteItem) {
  favoriteStore.removeFavorite(item.id, item.siteId)
  getAppPlatform().poster?.forget(item.siteId, item.id)
  getAppPlatform().syncAfterMutation?.()
}
function deleteHistory(item: HistoryItem) {
  historyStore.removeHistory(item.id, item.siteId)
  getAppPlatform().poster?.forget(item.siteId, item.id)
  getAppPlatform().syncAfterMutation?.()
}

// ── 卡片悬浮分享（desktop 专属：platform.cardShare 注入才渲染，TV 自然隐藏）──
// 收藏/历史条目属于各自来源站（不一定是当前站），siteId 随 opts 透传给分享桥按源解析
const cardShare = getAppPlatform().cardShare
function shareCard(item: FavoriteItem | HistoryItem) {
  cardShare?.({ id: item.id, name: item.name, pic: item.pic }, { siteId: item.siteId })
}
</script>

<template>
  <div class="favorites -no-drag">
    <PageHeader kicker="我的片库" :title="headerTitle" :description="headerDesc">
      <template #side>
        <button v-if="activeItems.length" class="btn-ghost clear-btn" data-tv-focus @click="activeTab === 'favorites' ? clearAllFavorites() : clearAllHistory()">
          <n-icon :size="15"><TrashOutline /></n-icon>
          清空
        </button>
      </template>
    </PageHeader>

    <div class="page-toolbar">
      <TabBar :tabs="tabs" v-model="activeTab" />
    </div>

    <!-- 收藏 -->
    <section v-if="activeTab === 'favorites'" class="tab-content">
      <EmptyState
        v-if="favoriteStore.favorites.length === 0"
        :icon="FilmOutline"
        title="还没有收藏"
        hint="去视频/漫画/小说详情页点 ★，把喜欢的作品收进这里"
        action-label="去首页看看"
        :action-handler="() => router.push('/')"
      />

      <div v-else class="poster-grid">
        <div
          v-for="(item, idx) in sortedFavorites"
          :key="`${item.id}-${item.siteId}`"
          class="poster-card"
          :style="{ '--i': idx }"
          @click="goFavoriteDetail(item)"
        >
          <div class="poster-wrap">
            <img
              v-if="posterSrcOf(item)"
              class="poster-img"
              :src="posterSrcOf(item)"
              :alt="item.name"
              loading="lazy"
              decoding="async"
              @error="onPosterError(item)"
              @load="onPosterLoad(item, $event)"
            >
            <div v-else class="poster-empty">
              <n-icon :size="30" class="empty-glyph"><FilmOutline /></n-icon>
              <span class="empty-title">{{ item.name }}</span>
            </div>
            <div class="poster-shade"></div>
            <button v-if="cardShare" class="card-share" title="分享海报，手机扫码选集" @click.stop="shareCard(item)">
              <n-icon :size="14"><ShareSocialOutline /></n-icon>
            </button>
            <button class="card-delete" data-tv-focus @click.stop="deleteFavorite(item)" title="移除">
              <n-icon :size="14"><TrashOutline /></n-icon>
            </button>
          </div>
          <div class="card-meta">
            <div class="card-name">{{ item.name }}</div>
            <div class="card-sub">
              {{ item.type ? `${item.type} · ` : '' }}{{ getSiteName(item.siteId) }}
              <span v-if="(trackedOf(item.id, item.siteId)?.newCount ?? 0) > 0" class="update-flag">
                更新至第{{ trackedOf(item.id, item.siteId)!.lastEpisodeCount }}集
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 历史 -->
    <section v-else class="tab-content">
      <EmptyState
        v-if="historyStore.history.length === 0"
        :icon="FilmOutline"
        title="还没有观看记录"
        hint="播放过的视频会自动出现在这里，方便接着看"
      />

      <div v-else class="poster-grid">
        <div
          v-for="(item, idx) in historyStore.history"
          :key="`${item.id}-${item.siteId}-${item.playFlag}`"
          class="poster-card"
          :style="{ '--i': idx }"
          @click="goHistoryPlay(item)"
        >
          <div class="poster-wrap">
            <img
              v-if="posterSrcOf(item)"
              class="poster-img"
              :src="posterSrcOf(item)"
              :alt="item.name"
              loading="lazy"
              decoding="async"
              @error="onPosterError(item)"
              @load="onPosterLoad(item, $event)"
            >
            <div v-if="item.pic" class="poster-progress">
              <div class="poster-progress-fill" :style="{ width: `${item.duration ? (item.progress / item.duration) * 100 : 0}%` }"></div>
              <div class="poster-progress-dot" :style="{ left: `${item.duration ? (item.progress / item.duration) * 100 : 0}%` }"></div>
            </div>
            <div v-if="!posterSrcOf(item)" class="poster-empty">
              <n-icon :size="30" class="empty-glyph"><FilmOutline /></n-icon>
              <span class="empty-title">{{ item.name }}</span>
            </div>
            <div class="poster-shade"></div>
            <button v-if="cardShare" class="card-share" title="分享海报，手机扫码选集" @click.stop="shareCard(item)">
              <n-icon :size="14"><ShareSocialOutline /></n-icon>
            </button>
            <button class="card-delete" data-tv-focus @click.stop="deleteHistory(item)" title="移除">
              <n-icon :size="14"><TrashOutline /></n-icon>
            </button>
          </div>
          <div class="card-meta">
            <div class="card-name">{{ item.name }}</div>
            <div class="card-sub">{{ getSiteName(item.siteId) }} · {{ item.episodeName }}</div>
            <div class="card-extra">
              <span class="card-time">{{ formatTime(item.updatedAt) }}</span>
              <span v-if="item.duration" class="card-progress">{{ formatProgress(item.progress, item.duration) }}</span>
              <span v-if="(trackedOf(item.id, item.siteId)?.newCount ?? 0) > 0" class="update-flag">有新集</span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 清空确认 -->
    <n-modal v-model:show="showClearModal" preset="dialog" :title="`清空${headerTitle}`" positive-text="确认清空" negative-text="取消" @positive-click="confirmClear" @negative-click="showClearModal = false">
      <p style="color: var(--text-secondary); margin: 0;">确定要清空所有{{ headerTitle }}记录吗？此操作不可恢复。</p>
    </n-modal>
  </div>
</template>

<style scoped>
.favorites { padding: 24px 28px 32px; }

/* === 标签栏 === */
.page-toolbar {
  position: sticky;
  top: 0;
  z-index: 10;
  padding: 4px 0 14px;
  background: var(--bg-base);
}
.tab-content { margin-top: 4px; animation: fadeIn 0.25s; }
@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }

.clear-btn { color: var(--text-secondary); }
.update-flag {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--accent);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  vertical-align: middle;
}
.tab-empty { padding: 64px 0; }

/* === 海报网格（auto-fill 自适应，对齐首页） === */
.poster-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 16px;
}
.poster-card {
  display: flex;
  flex-direction: column;
  cursor: pointer;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  transition: transform 0.25s, box-shadow 0.25s, border-color 0.25s;
  animation: cardIn 0.4s ease both;
  animation-delay: calc(var(--i, 0) * 35ms);
}
@keyframes cardIn {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
/* .tv-focused 供 TV 焦点引擎使用；desktop 无元素获得该 class，空匹配无副作用 */
.poster-card:hover,
.poster-card.tv-focused {
  transform: translateY(-4px);
  box-shadow: var(--shadow-lg),
    inset 0 0 0 1px color-mix(in oklab, var(--accent) 40%, transparent);
  border-color: var(--accent);
}

.poster-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 2 / 3;
  background-color: var(--bg-elevated);
  overflow: hidden;
}
/* 海报图：background-image 换 <img>（拿 @error 通路喂自愈链），absolute 铺满等价原视觉 */
.poster-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
/* 海报底部渐变遮罩，让文字更清晰 */
.poster-shade {
  position: absolute;
  inset: 0;
  background: linear-gradient(to top, rgba(0,0,0,0.45) 0%, transparent 45%);
  opacity: 0;
  transition: opacity 0.25s;
}
.poster-card:hover .poster-shade,
.poster-card.tv-focused .poster-shade { opacity: 1; }

/* 无图占位：档案柜风格 */
.poster-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background:
    radial-gradient(circle at 30% 20%, var(--bg-hover) 0%, transparent 55%),
    var(--bg-elevated);
}
.empty-glyph { opacity: 0.25; color: var(--text-secondary); }
.empty-title {
  font-size: 11px;
  color: var(--text-muted);
  max-width: 85%;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 删除按钮：hover / TV 焦点态显示 */
.card-delete {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: none;
  background: rgba(0,0,0,0.55);
  backdrop-filter: blur(4px);
  color: var(--text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transform: scale(0.8);
  transition: all 0.2s;
  z-index: 2;
}
.poster-card:hover .card-delete,
.poster-card.tv-focused .card-delete { opacity: 1; transform: scale(1); }
.card-delete:hover { background: color-mix(in oklab, var(--danger) 90%, transparent); color: #fff; }

/* 悬浮分享入口（desktop 专属 cardShare 注入才渲染）：与 .card-delete 同族，右移并排 */
.card-share {
  position: absolute;
  top: 8px;
  right: 40px;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: none;
  background: rgba(0,0,0,0.55);
  backdrop-filter: blur(4px);
  color: var(--text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transform: scale(0.8);
  transition: all 0.2s;
  z-index: 2;
}
.poster-card:hover .card-share,
.poster-card.tv-focused .card-share { opacity: 1; transform: scale(1); }
.card-share:hover { background: var(--accent); color: #fff; }

/* 观看进度条（细线 + 发光圆点） */
.poster-progress {
  position: absolute;
  bottom: 0; left: 0; right: 0;
  height: 4px;
  background: rgba(0,0,0,0.5);
  z-index: 1;
}
.poster-progress-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--accent-hover));
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 22%, transparent);
}
.poster-progress-dot {
  position: absolute;
  top: 50%;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #fff;
  box-shadow: inset 0 1px 0 color-mix(in oklab, var(--accent) 20%, transparent),
    0 1px 4px color-mix(in oklab, var(--accent) 28%, transparent);
  transform: translate(-50%, -50%);
  transition: left 0.2s;
}

.card-meta { padding: 10px 12px 12px; }
.card-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-bottom: 3px;
}
.card-sub { font-size: 10.5px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-extra { display: flex; gap: 10px; margin-top: 4px; }
.card-time { font-size: 10.5px; color: var(--text-muted); }
.card-progress { font-size: 10.5px; color: var(--accent); font-weight: 500; }
</style>
