<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NModal, NButton } from 'naive-ui'
import { useFavoriteStore, type FavoriteItem } from '@zplayer/shared/video'
import { useHistoryStore, type HistoryItem } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import { proxyResourceUrl } from '@/api/http'

defineOptions({ name: 'Favorites' })

const router = useRouter()
const favoriteStore = useFavoriteStore()
const historyStore = useHistoryStore()
const siteStore = useSiteStore()

const activeTab = ref(0) // 0=收藏, 1=历史
const showClearModal = ref(false)

const tabs = ['收藏', '历史']

// 当前选中的站点（收藏/历史可能属于不同站点）
function switchSite(siteId: string) {
  if (siteId !== siteStore.currentSiteId) siteStore.setCurrentSite(siteId)
}

// 收藏 → 详情
function goFavoriteDetail(item: FavoriteItem) {
  switchSite(item.siteId)
  router.push({ path: `/detail/${item.id}` })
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
  if (activeTab.value === 0) favoriteStore.clearFavorites()
  else historyStore.clearHistory()
  showClearModal.value = false
}

function deleteFavorite(item: FavoriteItem) { favoriteStore.removeFavorite(item.id, item.siteId) }
function deleteHistory(item: HistoryItem) { historyStore.removeHistory(item.id, item.siteId) }

// 切 tab 重置
watch(activeTab, () => {})
</script>

<template>
  <div class="favorites -no-drag">
    <!-- Header -->
    <div class="page-head">
      <div class="page-title-wrap">
        <h1 class="page-title font-display">{{ activeTab === 0 ? '我的片库' : '观看足迹' }}</h1>
        <p class="page-sub">{{ activeTab === 0 ? '收藏的电影与剧集' : '最近看过的内容，接着看' }}</p>
      </div>
      <div class="tab-switch">
        <button
          v-for="(tab, i) in tabs"
          :key="i"
          class="tab-btn"
          :class="{ active: activeTab === i }"
          @click="activeTab = i"
        >
          {{ tab }}
        </button>
      </div>
    </div>

    <!-- 收藏 -->
    <div v-if="activeTab === 0" class="tab-content">
      <div v-if="favoriteStore.favorites.length" class="list-bar">
        <span class="list-count">{{ favoriteStore.favorites.length }} 部收藏</span>
        <button class="clear-link" @click="clearAllFavorites">清空</button>
      </div>

      <n-empty v-if="favoriteStore.favorites.length === 0" description="暂无收藏" class="mt-16">
        <template #extra>
          <button class="btn-primary" @click="router.push('/')">去首页看看</button>
        </template>
      </n-empty>

      <div v-else class="poster-grid">
        <div
          v-for="(item, idx) in favoriteStore.favorites"
          :key="`${item.id}-${item.siteId}`"
          class="poster-card"
          :style="{ '--i': idx }"
          @click="goFavoriteDetail(item)"
        >
          <div class="poster-wrap" :style="item.pic ? { backgroundImage: `url(${proxyResourceUrl(item.pic)})` } : {}">
            <div v-if="!item.pic" class="poster-empty">
              <span class="empty-glyph">◫</span>
              <span class="empty-title">{{ item.name }}</span>
            </div>
            <div class="poster-shade"></div>
            <button class="card-delete" @click.stop="deleteFavorite(item)" title="移除">
              <svg width="14" height="14" viewBox="0 0 14 14"><path d="M4 4l6 6M10 4l-6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
            </button>
          </div>
          <div class="card-meta">
            <div class="card-name">{{ item.name }}</div>
            <div class="card-sub">{{ item.type ? `${item.type} · ` : '' }}{{ getSiteName(item.siteId) }}</div>
          </div>
        </div>
      </div>
    </div>

    <!-- 历史 -->
    <div v-else class="tab-content">
      <div v-if="historyStore.history.length" class="list-bar">
        <span class="list-count">{{ historyStore.history.length }} 条记录</span>
        <button class="clear-link" @click="clearAllHistory">清空</button>
      </div>

      <n-empty v-if="historyStore.history.length === 0" description="暂无播放记录" class="mt-16" />

      <div v-else class="poster-grid">
        <div
          v-for="(item, idx) in historyStore.history"
          :key="`${item.id}-${item.siteId}-${item.playFlag}`"
          class="poster-card"
          :style="{ '--i': idx }"
          @click="goHistoryPlay(item)"
        >
          <div class="poster-wrap" :style="item.pic ? { backgroundImage: `url(${proxyResourceUrl(item.pic)})` } : {}">
            <div v-if="item.pic" class="poster-progress">
              <div class="poster-progress-fill" :style="{ width: `${item.duration ? (item.progress / item.duration) * 100 : 0}%` }"></div>
              <div class="poster-progress-dot" :style="{ left: `${item.duration ? (item.progress / item.duration) * 100 : 0}%` }"></div>
            </div>
            <div v-if="!item.pic" class="poster-empty">
              <span class="empty-glyph">◫</span>
              <span class="empty-title">{{ item.name }}</span>
            </div>
            <div class="poster-shade"></div>
            <button class="card-delete" @click.stop="deleteHistory(item)" title="移除">
              <svg width="14" height="14" viewBox="0 0 14 14"><path d="M4 4l6 6M10 4l-6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
            </button>
          </div>
          <div class="card-meta">
            <div class="card-name">{{ item.name }}</div>
            <div class="card-sub">{{ getSiteName(item.siteId) }} · {{ item.episodeName }}</div>
            <div class="card-extra">
              <span class="card-time">{{ formatTime(item.updatedAt) }}</span>
              <span v-if="item.duration" class="card-progress">{{ formatProgress(item.progress, item.duration) }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 清空确认 -->
    <n-modal v-model:show="showClearModal" preset="dialog" :title="`清空${tabs[activeTab]}`" positive-text="确认清空" negative-text="取消" @positive-click="confirmClear" @negative-click="showClearModal = false">
      <p style="color: var(--text-secondary); margin: 0;">确定要清空所有{{ tabs[activeTab] }}记录吗？此操作不可恢复。</p>
    </n-modal>
  </div>
</template>

<style scoped>
.favorites { padding: 24px; }

/* === 头部 === */
.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  margin-bottom: 20px;
}
.page-title-wrap { display: flex; flex-direction: column; gap: 2px; }
.page-title {
  font-size: 24px;
  font-weight: 800;
  color: var(--text-primary);
  margin: 0;
  letter-spacing: -0.02em;
}
.page-sub { font-size: 12px; color: var(--text-muted); margin: 0; }
.tab-switch {
  display: inline-flex;
  background: var(--bg-elevated);
  border-radius: 999px;
  padding: 3px;
  border: 1px solid var(--border);
}
.tab-btn {
  padding: 8px 24px;
  border-radius: 999px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
}
.tab-btn.active { background: var(--accent); color: #fff; font-weight: 600; box-shadow: 0 2px 10px var(--accent-glow); }

.tab-content { animation: fadeIn 0.25s; }
@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }

.list-bar { display: flex; justify-content: space-between; padding: 4px 0 14px; }
.list-count { font-size: 12px; color: var(--text-muted); }
.clear-link { font-size: 12px; color: var(--accent); background: none; border: none; cursor: pointer; opacity: 0.8; transition: opacity 0.15s; }
.clear-link:hover { opacity: 1; }
.mt-16 { margin-top: 64px; }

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
.poster-card:hover {
  transform: translateY(-4px);
  box-shadow: 0 12px 32px rgba(0,0,0,0.5), 0 0 0 1px var(--accent-glow);
  border-color: var(--accent);
}

.poster-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 2 / 3;
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
}
/* 海报底部渐变遮罩，让文字更清晰 */
.poster-shade {
  position: absolute;
  inset: 0;
  background: linear-gradient(to top, rgba(0,0,0,0.45) 0%, transparent 45%);
  opacity: 0;
  transition: opacity 0.25s;
}
.poster-card:hover .poster-shade { opacity: 1; }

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
.empty-glyph { font-size: 34px; opacity: 0.25; color: var(--text-secondary); }
.empty-title {
  font-size: 11px;
  color: var(--text-muted);
  max-width: 85%;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 删除按钮：hover 显示 */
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
.poster-card:hover .card-delete { opacity: 1; transform: scale(1); }
.card-delete:hover { background: rgba(239, 68, 68, 0.9); color: #fff; }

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
  box-shadow: 0 0 8px var(--accent-glow);
}
.poster-progress-dot {
  position: absolute;
  top: 50%;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 0 8px var(--accent-glow);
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
