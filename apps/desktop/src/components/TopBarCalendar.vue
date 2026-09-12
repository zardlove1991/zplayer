<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NIcon, NPopover } from 'naive-ui'
import { CalendarOutline } from '@vicons/ionicons5'
import {
  refreshUpdates,
  useHistoryStore,
  useSiteStore,
  useUpdatesStore,
  loadWeeklySchedule,
  matchSchedule,
  type UpdateEvent,
  type TrackedItem,
  type ScheduleItem,
  type WeeklyIndex,
} from '@zplayer/shared/video'
import { getAppPlatform } from '@zplayer/app-core/platform/context'

// 顶栏追剧日历，两个视图：
// 1. 更新动态 = 最近 14 天收藏/看过的剧集更新时间线（updates store，CMS 事后检测）。
//    CMS 没有未来排片表（store 注释明确「不做、不暗示未来播出表」）。
// 2. 每周放送 = 收藏剧集匹配 bangumi-data 放送表后的未来周更排期（事前，anical.cn 同类）。
//    两个象限互补，排期数据集懒加载 + 24h 内存缓存，失败不影响更新动态。
const router = useRouter()
const updatesStore = useUpdatesStore()
const siteStore = useSiteStore()
const historyStore = useHistoryStore()

const show = ref(false)
const calTab = ref<'updates' | 'weekly'>('updates')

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
  if (calTab.value === 'weekly') void ensureWeekly()
}

// ---- 每周放送（bangumi-data 排期匹配）----

const weeklyIndex = shallowRef<WeeklyIndex | null>(null)
const weeklyLoading = ref(false)
const weeklyError = ref('')

async function ensureWeekly() {
  if (weeklyLoading.value || (weeklyIndex.value && !weeklyError.value)) return
  weeklyLoading.value = true
  weeklyError.value = ''
  try {
    weeklyIndex.value = await loadWeeklySchedule()
  }
  catch (err) {
    weeklyError.value = err instanceof Error ? err.message : String(err)
  }
  finally {
    weeklyLoading.value = false
  }
}

watch(calTab, (tab) => {
  if (tab === 'weekly') void ensureWeekly()
})

interface WeeklyRow {
  key: string
  tracked: TrackedItem
  schedule: ScheduleItem
  alive: boolean
}

interface WeeklyGroup {
  wd: number
  label: string
  rows: WeeklyRow[]
}

const WEEKDAY_MON_FIRST = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

/** 收藏/历史 tracked → 匹配放送表 → 按周几分组（今天起始，跨站同名剧只留一条） */
const weeklyGroups = computed<WeeklyGroup[]>(() => {
  const index = weeklyIndex.value
  if (!index) return []
  const seen = new Map<string, WeeklyRow>()
  for (const t of updatesStore.tracked) {
    const schedule = matchSchedule(index, t.name)
    if (!schedule) continue
    const alive = siteStore.sites.some(s => s.id === t.siteId && s.enabled)
    const dedupeKey = `${schedule.title}|${schedule.beginMs}`
    const prev = seen.get(dedupeKey)
    // 跨站同名剧去重：优先保留源站存活的那条（首条死了但后续站活着时仍可点进详情）
    if (prev && (!alive || prev.alive)) continue
    seen.set(dedupeKey, { key: `${t.siteId}::${t.id}::${dedupeKey}`, tracked: t, schedule, alive })
  }
  const byWd = new Map<number, WeeklyRow[]>()
  for (const row of seen.values()) {
    const list = byWd.get(row.schedule.weekday) ?? []
    list.push(row)
    byWd.set(row.schedule.weekday, list)
  }
  const today = new Date()
  const todayWd = today.getDay() === 0 ? 7 : today.getDay()
  const groups: WeeklyGroup[] = []
  for (let i = 0; i < 7; i++) {
    const wd = ((todayWd - 1 + i) % 7) + 1
    const rows = (byWd.get(wd) ?? []).sort((a, b) => a.schedule.time.localeCompare(b.schedule.time))
    if (!rows.length) continue
    const label = i === 0 ? `今天 · ${WEEKDAY_MON_FIRST[wd - 1]}` : i === 1 ? `明天 · ${WEEKDAY_MON_FIRST[wd - 1]}` : WEEKDAY_MON_FIRST[wd - 1]
    groups.push({ wd, label, rows })
  }
  return groups
})

function openWeekly(row: WeeklyRow) {
  if (!row.alive) return
  show.value = false
  updatesStore.markRead(row.tracked.id, row.tracked.siteId)
  if (row.tracked.siteId !== siteStore.currentSiteId) siteStore.setCurrentSite(row.tracked.siteId)
  // 与更新动态同契约：带历史集数/线路定位
  const t = row.tracked
  const hist = historyStore.history.find(h => h.id === t.id && h.siteId === t.siteId)
  const query: Record<string, string> = {}
  if (hist && Number.isInteger(hist.episodeIndex) && hist.episodeIndex >= 0) {
    query.ep = String(hist.episodeIndex)
    if (hist.playFlag) query.flag = hist.playFlag
  }
  router.push({ path: `/detail/${t.id}`, query })
}

function retryWeekly() {
  void ensureWeekly()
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
        <button v-if="calTab === 'updates' && totalNew > 0" class="cal-readall" @click="markAllRead">全部已读</button>
      </div>

      <div class="cal-tabs">
        <button class="cal-tab" :class="{ 'cal-tab--on': calTab === 'updates' }" @click="calTab = 'updates'">更新动态</button>
        <button class="cal-tab" :class="{ 'cal-tab--on': calTab === 'weekly' }" @click="calTab = 'weekly'">每周放送</button>
      </div>

      <!-- 更新动态：过去 14 天 CMS 实际检出的更新 -->
      <template v-if="calTab === 'updates'">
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
      </template>

      <!-- 每周放送：收藏剧集匹配 bangumi-data 后的未来周更排期（事前，与 CMS 检测互补） -->
      <template v-else>
        <div v-if="weeklyLoading" class="cal-empty">
          <div>正在加载放送表…</div>
          <div class="cal-empty-sub">首次加载约 1~2MB，之后自动缓存免重复加载</div>
        </div>
        <div v-else-if="weeklyError" class="cal-empty">
          <div>放送表加载失败</div>
          <div class="cal-empty-sub">{{ weeklyError }}</div>
          <button class="cal-retry" @click="retryWeekly">重试</button>
        </div>
        <template v-else-if="weeklyGroups.length">
          <div class="cal-list">
            <div v-for="group in weeklyGroups" :key="group.wd" class="cal-day">
              <div class="cal-day-head">{{ group.label }}</div>
              <div
                v-for="row in group.rows"
                :key="row.key"
                class="cal-item"
                :class="{ 'cal-item--dead': !row.alive }"
                @click="openWeekly(row)"
              >
                <div class="cal-poster" :style="posterStyle(row.tracked.pic)"></div>
                <div class="cal-info">
                  <div class="cal-name">{{ row.tracked.name }}</div>
                  <div class="cal-meta">
                    <span>{{ row.schedule.time }} 更新</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div class="cal-foot">排期来自 bangumi-data 社区数据，仅覆盖有固定放送表的动画</div>
        </template>
        <div v-else class="cal-empty">
          <div>{{ updatesStore.tracked.length === 0 ? '收藏或观看过的剧集会自动出现在这里' : '收藏里没有匹配到在播新番' }}</div>
          <div v-if="updatesStore.tracked.length" class="cal-empty-sub">放送表仅覆盖动画新番，且需有固定周更排期</div>
        </div>
      </template>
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
  /* 顶栏浮层不用 --text-muted：深色主题下它是 #5e6773，在 popover 背景上不可读 */
  color: var(--text-secondary);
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
.cal-tabs {
  display: flex;
  gap: 2px;
  padding: 0 4px 6px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 8px;
}
.cal-tab {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  padding: 3px 8px 5px;
  cursor: pointer;
  border-radius: var(--radius-sm) var(--radius-sm) 0 0;
  position: relative;
}
.cal-tab:hover { color: var(--text-primary); }
.cal-tab--on {
  color: var(--accent);
  font-weight: 700;
}
.cal-tab--on::after {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: -1px;
  height: 2px;
  background: var(--accent);
  border-radius: 1px;
}
.cal-retry {
  margin-top: 8px;
  border: 1px solid var(--border-hover);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  padding: 3px 14px;
  border-radius: var(--radius-md);
  cursor: pointer;
}
.cal-retry:hover { color: var(--text-primary); border-color: var(--accent); }
.cal-foot {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
  font-size: 10px;
  color: var(--text-secondary);
  opacity: 0.75;
  text-align: center;
}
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
  color: var(--text-secondary);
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
  color: var(--text-secondary);
}
.cal-empty-sub {
  margin-top: 6px;
  font-size: 11px;
  opacity: 0.75;
}
</style>
