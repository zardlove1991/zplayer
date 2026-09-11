<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NIcon, NPopover } from 'naive-ui'
import { CalendarOutline } from '@vicons/ionicons5'
import { refreshUpdates, useHistoryStore, useSiteStore, useUpdatesStore, type UpdateEvent } from '@zplayer/shared/video'
import { getAppPlatform } from '@zplayer/app-core/platform/context'

// 顶栏追剧日历：最近 14 天收藏/看过的剧集更新时间线（数据 = updates store）。
// CMS 没有未来排片表（store 注释明确「不做、不暗示未来播出表」），浮层只展示已发生的更新。
const router = useRouter()
const updatesStore = useUpdatesStore()
const siteStore = useSiteStore()
const historyStore = useHistoryStore()

const show = ref(false)

// 角标：有新更新的跟踪项数量（不是事件数，避免一剧多集爆数字）
const totalNew = computed(() => updatesStore.tracked.filter(t => t.newCount > 0).length)

interface CalEntry {
  key: string
  id: string
  siteId: string
  name: string
  pic?: string
  text: string
  /** 站方更新时间（unix 秒），缺省 0；同日内排序用 */
  sortAt: number
  /** timeSource='local'：日期是本机检查日而非站方时间，UI 标「今日发现」不撒谎 */
  local: boolean
  isNew: boolean
  /** 源已删除/禁用：置灰不可点（详情拉不到，刷新也跳过） */
  alive: boolean
}

interface CalDay {
  date: string
  label: string
  entries: CalEntry[]
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function fmtDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

const days = computed<CalDay[]>(() => {
  const map = new Map<string, CalEntry[]>()
  for (const t of updatesStore.tracked) {
    const alive = siteStore.sites.some(s => s.id === t.siteId && s.enabled)
    t.events.forEach((e: UpdateEvent, idx) => {
      // 上一条（更早的）事件的集数即本次更新前基数 → 「12 → 14 集」；没有更早事件就只报当前数
      const prevCount = idx + 1 < t.events.length ? t.events[idx + 1].episodeCount : undefined
      const text = e.remark || (prevCount && prevCount > 0 && prevCount < e.episodeCount ? `${prevCount} → ${e.episodeCount} 集` : `共 ${e.episodeCount} 集`)
      const list = map.get(e.date) ?? []
      list.push({
        key: `${t.siteId}::${t.id}::${e.date}::${idx}`,
        id: t.id,
        siteId: t.siteId,
        name: t.name,
        pic: t.pic,
        text,
        sortAt: e.updateTime ?? 0,
        local: e.timeSource === 'local',
        isNew: t.newCount > 0,
        alive,
      })
      map.set(e.date, list)
    })
  }
  const todayStr = fmtDate(new Date())
  const yesterdayStr = fmtDate(new Date(Date.now() - 86400_000))
  return [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([date, entries]) => {
      entries.sort((a, b) => b.sortAt - a.sortAt)
      const d = new Date(`${date}T00:00:00`)
      const label = date === todayStr
        ? '今天'
        : date === yesterdayStr
          ? '昨天'
          : `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]}`
      return { date, label, entries }
    })
})

function posterStyle(pic?: string) {
  return pic ? { backgroundImage: `url(${getAppPlatform().imageUrl(pic)})` } : {}
}

function onShowChange(val: boolean) {
  if (!val) return
  updatesStore.ensureSchema()
  // 打开时静默刷一轮（30 分钟节流内建，收藏页同款调度）
  void refreshUpdates()
}

function openEntry(entry: CalEntry) {
  if (!entry.alive) return
  show.value = false
  updatesStore.markRead(entry.id, entry.siteId)
  if (entry.siteId !== siteStore.currentSiteId) siteStore.setCurrentSite(entry.siteId)
  // 与收藏页 goFavoriteDetail 同契约：带历史集数/线路，详情页可直接定位
  const hist = historyStore.history.find(h => h.id === entry.id && h.siteId === entry.siteId)
  const query: Record<string, string> = {}
  if (hist && Number.isInteger(hist.episodeIndex) && hist.episodeIndex >= 0) {
    query.ep = String(hist.episodeIndex)
    if (hist.playFlag) query.flag = hist.playFlag
  }
  router.push({ path: `/detail/${entry.id}`, query })
}

function markAllRead() {
  updatesStore.markAllRead()
}

// 空态分四态，不做超出数据能力的断言（store 零事件 ≠ 现实没更新：
// 首检只建基线不生成事件、30 分钟节流、源站 vod_time 不动都不产生事件）
type EmptyState = 'none' | 'checking' | 'pending' | 'quiet'
const emptyState = computed<EmptyState>(() => {
  if (updatesStore.tracked.length === 0) return 'none'
  if (updatesStore.refreshing) return 'checking'
  // 有从未检查过的跟踪项（刚收藏，首检只建基线）→ 还不能下「没有更新」的结论
  if (updatesStore.tracked.some(t => t.lastCheckedAt === 0)) return 'pending'
  return 'quiet'
})

const EMPTY_TEXT: Record<EmptyState, string> = {
  none: '收藏或观看过的剧集会自动出现在这里',
  checking: '正在检查更新…',
  pending: '还有刚收藏的剧集待检查，稍后自动检测',
  quiet: '暂未检测到更新',
}
</script>

<template>
  <n-popover v-model:show="show" trigger="click" placement="bottom-end" :width="340" :show-arrow="false" @update:show="onShowChange">
    <template #trigger>
      <button class="tb-cal-btn" title="更新日历">
        <n-icon :component="CalendarOutline" size="16" />
        <span v-if="totalNew > 0" class="tb-cal-badge">{{ totalNew > 99 ? '99+' : totalNew }}</span>
      </button>
    </template>

    <div class="cal-pop">
      <div class="cal-head">
        <span class="cal-title">更新日历</span>
        <button v-if="totalNew > 0" class="cal-readall" @click="markAllRead">全部已读</button>
      </div>

      <template v-if="days.length">
        <div class="cal-list">
          <div v-for="day in days" :key="day.date" class="cal-day">
            <div class="cal-day-head">{{ day.label }}</div>
            <div
              v-for="entry in day.entries"
              :key="entry.key"
              class="cal-item"
              :class="{ 'cal-item--dead': !entry.alive }"
              @click="openEntry(entry)"
            >
              <div class="cal-poster" :style="posterStyle(entry.pic)"></div>
              <div class="cal-info">
                <div class="cal-name">
                  {{ entry.name }}
                  <span v-if="entry.isNew" class="cal-new-dot" title="有新更新"></span>
                </div>
                <div class="cal-meta">
                  <span>{{ entry.text }}</span>
                  <span v-if="entry.local" class="cal-local-tag" title="源站未提供更新时间，日期为本机检查日">今日发现</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
      <div v-else class="cal-empty">
        <div>{{ EMPTY_TEXT[emptyState] }}</div>
        <div v-if="emptyState === 'quiet'" class="cal-empty-sub">打开日历时会自动检查收藏剧集的更新</div>
      </div>
    </div>
  </n-popover>
</template>

<style scoped>
.tb-cal-btn {
  position: relative;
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
.tb-cal-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
  box-shadow: inset 0 0 0 1px var(--border-hover);
}
.tb-cal-badge {
  position: absolute;
  top: 2px;
  right: 0;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background: var(--danger, #e74c3c);
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
  pointer-events: none;
}

.cal-pop {
  display: flex;
  flex-direction: column;
}
.cal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 4px 8px;
}
.cal-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-muted);
}
.cal-readall {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
  padding: 2px 4px;
}
.cal-readall:hover { opacity: 0.8; }
.cal-list {
  max-height: 420px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.cal-day-head {
  font-size: 11px;
  font-weight: 700;
  color: var(--accent);
  padding: 2px 4px 4px;
}
.cal-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 4px;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color 0.15s;
}
.cal-item:hover { background: var(--bg-hover); }
.cal-item--dead {
  opacity: 0.45;
  cursor: not-allowed;
}
.cal-poster {
  width: 38px;
  height: 51px;
  flex-shrink: 0;
  border-radius: 6px;
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
}
.cal-info {
  flex: 1;
  min-width: 0;
}
.cal-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: flex;
  align-items: center;
  gap: 6px;
}
.cal-new-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--danger, #e74c3c);
  flex-shrink: 0;
}
.cal-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 3px;
}
.cal-local-tag {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--bg-hover);
  font-size: 10px;
}
.cal-empty {
  padding: 24px 0 16px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}
.cal-empty-sub {
  margin-top: 6px;
  font-size: 11px;
  opacity: 0.8;
}
</style>
