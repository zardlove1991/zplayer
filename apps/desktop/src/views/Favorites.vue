<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NModal, NButton } from 'naive-ui'
import { useFavoriteStore, type FavoriteItem } from '@/stores/favorite'
import { useHistoryStore, type HistoryItem } from '@/stores/history'
import { useSiteStore } from '@/stores/site'
import { proxyResourceUrl } from '@/api/http'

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
        <span class="list-count">{{ favoriteStore.favorites.length }} 条收藏</span>
        <button class="clear-link" @click="clearAllFavorites">清空</button>
      </div>

      <n-empty v-if="favoriteStore.favorites.length === 0" description="暂无收藏" class="mt-16">
        <template #extra>
          <button class="btn-primary" @click="router.push('/')">去首页看看</button>
        </template>
      </n-empty>

      <div v-else class="list">
        <div
          v-for="item in favoriteStore.favorites"
          :key="`${item.id}-${item.siteId}`"
          class="list-item"
          @click="goFavoriteDetail(item)"
        >
          <div class="item-poster" :style="item.pic ? { backgroundImage: `url(${proxyResourceUrl(item.pic)})` } : {}">
            <div v-if="!item.pic" class="item-poster-empty">🎬</div>
          </div>
          <div class="item-info">
            <div class="item-name">{{ item.name }}</div>
            <div v-if="item.type" class="item-sub">{{ item.type }}</div>
            <div class="item-sub">{{ getSiteName(item.siteId) }}</div>
          </div>
          <button class="item-delete" @click.stop="deleteFavorite(item)" title="移除">
            <svg width="14" height="14" viewBox="0 0 14 14"><path d="M4 4l6 6M10 4l-6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          </button>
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

      <div v-else class="list">
        <div
          v-for="item in historyStore.history"
          :key="`${item.id}-${item.siteId}-${item.playFlag}`"
          class="list-item"
          @click="goHistoryPlay(item)"
        >
          <div class="item-poster" :style="item.pic ? { backgroundImage: `url(${proxyResourceUrl(item.pic)})` } : {}">
            <div v-if="item.pic" class="item-progress-bar">
              <div class="item-progress-fill" :style="{ width: `${item.duration ? (item.progress / item.duration) * 100 : 0}%` }"></div>
            </div>
            <div v-if="!item.pic" class="item-poster-empty">🎬</div>
          </div>
          <div class="item-info">
            <div class="item-name">{{ item.name }}</div>
            <div class="item-sub">{{ getSiteName(item.siteId) }} · {{ item.episodeName }}</div>
            <div class="item-meta">
              <span class="item-time">{{ formatTime(item.updatedAt) }}</span>
              <span v-if="item.duration" class="item-progress">{{ formatProgress(item.progress, item.duration) }}</span>
            </div>
          </div>
          <button class="item-delete" @click.stop="deleteHistory(item)" title="移除">
            <svg width="14" height="14" viewBox="0 0 14 14"><path d="M4 4l6 6M10 4l-6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          </button>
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
.page-head { margin-bottom: 18px; }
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
.tab-btn.active { background: var(--accent); color: #fff; font-weight: 600; }

.tab-content { animation: fadeIn 0.2s; }
@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }

.list-bar { display: flex; justify-content: space-between; padding: 4px 0 12px; }
.list-count { font-size: 12px; color: var(--text-muted); }
.clear-link { font-size: 12px; color: var(--accent); background: none; border: none; cursor: pointer; opacity: 0.8; }
.clear-link:hover { opacity: 1; }
.mt-16 { margin-top: 64px; }

.list { display: flex; flex-direction: column; gap: 8px; max-width: 720px; }
.list-item {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.list-item:hover { border-color: var(--border-hover); box-shadow: var(--shadow-sm); }

.item-poster {
  width: 56px;
  height: 78px;
  border-radius: var(--radius-sm);
  flex-shrink: 0;
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}
.item-poster-empty { font-size: 20px; opacity: 0.15; }
.item-progress-bar {
  position: absolute;
  bottom: 0; left: 0; right: 0;
  height: 3px;
  background: rgba(0,0,0,0.3);
}
.item-progress-fill { height: 100%; background: var(--accent); }

.item-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.item-name { font-size: 13px; font-weight: 500; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item-sub { font-size: 11px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item-meta { display: flex; gap: 10px; margin-top: 2px; }
.item-time { font-size: 11px; color: var(--text-muted); }
.item-progress { font-size: 11px; color: var(--accent); font-weight: 500; }

.item-delete {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: all 0.15s;
}
.item-delete:hover { background: rgba(239, 68, 68, 0.1); color: var(--danger); }
</style>
