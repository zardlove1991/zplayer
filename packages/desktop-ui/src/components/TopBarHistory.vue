<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon, NPopover } from 'naive-ui'
import { TimeOutline, FilmOutline } from '@vicons/ionicons5'
import { useHistoryStore, useSiteStore, type HistoryItem } from '@zplayer/shared/video'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import { useTopBarDragBypass } from '../composables/useTopBarDragBypass'

// 顶栏「继续观看」快捷入口：浮层列出最近几条历史，点条目零跳转续播。
// expanded 仅桌面首页顶栏传入，把纯图标升级为「图标 + 文字 + 真实条数」。
const props = withDefaults(defineProps<{ expanded?: boolean }>(), { expanded: false })
const router = useRouter()
const historyStore = useHistoryStore()
const siteStore = useSiteStore()

const show = ref(false)
// 弹层打开期间顶栏条带临时 no-drag：否则标题栏空白点击被拖拽区吞掉，点空白关不掉
useTopBarDragBypass(show)
const MAX_ITEMS = 5

// 同一部剧多线路会各存一条 (id, siteId, playFlag)，浮层按 id+siteId 去重只留最近一条
const recent = computed<HistoryItem[]>(() => {
  const seen = new Set<string>()
  const out: HistoryItem[] = []
  for (const h of historyStore.history) {
    const key = `${h.id}::${h.siteId}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(h)
    if (out.length >= MAX_ITEMS) break
  }
  return out
})

function percent(item: HistoryItem): number {
  if (!item.duration) return 0
  return Math.min(100, Math.round((item.progress / item.duration) * 100))
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function posterStyle(item: HistoryItem) {
  return item.pic ? { backgroundImage: `url(${getAppPlatform().imageUrl(item.pic)})` } : {}
}

// 复用收藏页历史 tab 的续播参数拼法（带完整 playUrls 直跳播放页）
function resume(item: HistoryItem) {
  show.value = false
  if (!item.playUrls?.length) {
    router.push(`/detail/${item.id}`)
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

function goAllHistory() {
  show.value = false
  router.push({ path: '/favorites', query: { tab: 'history' } })
}
</script>

<template>
  <n-popover v-model:show="show" trigger="click" placement="bottom-end" :width="324" :show-arrow="false">
    <template #trigger>
      <button
        class="tb-btn"
        :class="{ 'tb-btn--expanded': props.expanded }"
        :aria-label="props.expanded ? `继续观看，${recent.length} 条记录` : '继续观看'"
        :title="props.expanded ? undefined : '继续观看'"
      >
        <n-icon :component="TimeOutline" size="16" />
        <template v-if="props.expanded">
          <span class="tb-history-label">继续观看</span>
          <span v-if="recent.length" class="tb-history-count">{{ recent.length }}</span>
        </template>
      </button>
    </template>

    <div class="hist-pop">
      <div class="hist-head">继续观看</div>

      <template v-if="recent.length">
        <div v-for="item in recent" :key="`${item.id}::${item.siteId}`" class="hist-item" @click="resume(item)">
          <div class="hist-poster" :style="posterStyle(item)">
            <n-icon v-if="!item.pic" :component="FilmOutline" size="18" />
          </div>
          <div class="hist-info">
            <div class="hist-name">{{ item.name }}</div>
            <div class="hist-meta">
              <span>第{{ item.episodeIndex + 1 }}集</span>
              <span class="hist-dot">·</span>
              <span>{{ formatTime(item.updatedAt) }}</span>
            </div>
            <div class="hist-bar">
              <div class="hist-bar-fill" :style="{ width: `${percent(item)}%` }"></div>
            </div>
          </div>
          <span class="hist-pct">{{ percent(item) }}%</span>
        </div>

        <button class="hist-all" @click="goAllHistory">查看全部</button>
      </template>
      <div v-else class="hist-empty">暂无观看记录</div>
    </div>
  </n-popover>
</template>

<style scoped>
.tb-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s, box-shadow 0.15s;
  flex-shrink: 0;
}
.tb-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
  box-shadow: inset 0 0 0 1px var(--border-hover);
}
/* 首页顶栏：纯图标升级为「图标 + 文字 + 条数」胶囊 */
.tb-btn--expanded {
  width: auto;
  height: 36px;
  gap: 7px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-elevated);
}
.tb-btn--expanded:hover {
  box-shadow: none;
  border-color: var(--border-hover);
}
.tb-history-label {
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
}
.tb-history-count {
  display: grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--accent-gradient);
  color: var(--on-primary);
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.hist-pop {
  display: flex;
  flex-direction: column;
}
.hist-head {
  font-size: 12px;
  font-weight: 700;
  /* 同日历浮层：muted 在深色 popover 背景上不可读，用 secondary */
  color: var(--text-secondary);
  padding: 2px 4px 8px;
}
.hist-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 4px;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color 0.15s;
}
.hist-item:hover {
  background: var(--bg-hover);
}
.hist-poster {
  width: 40px;
  height: 54px;
  flex-shrink: 0;
  border-radius: 6px;
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
}
.hist-info {
  flex: 1;
  min-width: 0;
}
.hist-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hist-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-secondary);
  margin-top: 2px;
}
.hist-dot { opacity: 0.6; }
.hist-bar {
  height: 3px;
  margin-top: 6px;
  border-radius: 2px;
  background: var(--bg-hover);
  overflow: hidden;
}
.hist-bar-fill {
  height: 100%;
  border-radius: 2px;
  background: var(--accent);
}
.hist-pct {
  flex-shrink: 0;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}
.hist-all {
  margin-top: 6px;
  padding: 7px 0 2px;
  border: none;
  border-top: 1px solid var(--border);
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
  transition: opacity 0.15s;
}
.hist-all:hover { opacity: 0.8; }
.hist-empty {
  padding: 18px 0 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
