<script setup lang="ts">
// 换源弹窗（2026-11-21 redesign，对齐 OpenDesign source-switch-dialog.html）：
// 头部标题+副标题（片名·第N集·选集自动对齐）→ 关键词搜索 → 当前源/可用率 meta 行
// → 排序 seg（延迟/画质/名称，纯视图排序，编排仍归 useSourceSwitchPanel）→ 只看完全匹配过滤
// → 候选行（彩色站点徽章 + 推荐 tag + 画质 pill + 延迟点 + 匹配列 + 切换按钮）→ 底部提示。
// 逻辑全部在 composables/useSourceSwitchPanel.ts（AGENTS：勿回填 Player.vue），
// 本组件只做渲染 + 客户端排序/过滤视图变换；点击候选交给父级（Player）执行切换。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { NModal } from 'naive-ui'
import { candidateKey, compactRemarks, describeQualityBadge, type SourceSwitchCandidate, type CandidateMeasure, type QualityBadgeView } from '@zplayer/shared/video'
import { useSourceSwitchPanel, type SourceSwitchRow } from '../composables/useSourceSwitchPanel'

const props = defineProps<{
  filmName: string
  year?: string
  /** 当前源站点 id（结果里排除） */
  currentSiteId: string
  currentSiteName?: string
  /** 当前集标签（副标题「第 N 集」），缺省只显示片名 */
  episodeLabel?: string
  /** 父级正在执行切换：锁行 + 行内 loading，成功/失败由父级收尾 */
  switching: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'select', candidate: SourceSwitchCandidate, measure?: CandidateMeasure): void
}>()

const panel = useSourceSwitchPanel(() => ({
  filmName: props.filmName,
  year: props.year,
  currentSiteId: props.currentSiteId,
}))

/** 视图层排序/过滤（纯展示变换，不动 rows 原序——原序即测速排序）。 */
const sortMode = ref<'latency' | 'quality' | 'name'>('latency')
const onlyMatch = ref(false)

const pickedKey = ref('')

/** 画质排序权重：测速失败垫底；无画质结论的按 0 处理回落测速 ms。 */
function qualityRank(row: SourceSwitchRow): number {
  if (row.measure && !row.measure.ok) return -1
  const h = row.quality?.height
  return h && h > 0 ? h : 0
}

const viewRows = computed<SourceSwitchRow[]>(() => {
  let list = panel.rows.value.slice()
  if (onlyMatch.value) list = list.filter(r => r.candidate.score >= 100)
  if (sortMode.value === 'quality') {
    list.sort((a, b) => {
      const d = qualityRank(b) - qualityRank(a)
      if (d) return d
      const ma = a.measure?.ok ? (a.measure.ms ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY
      const mb = b.measure?.ok ? (b.measure.ms ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY
      return ma - mb
    })
  }
  else if (sortMode.value === 'name') {
    list.sort((a, b) => a.candidate.siteName.localeCompare(b.candidate.siteName, 'zh')
      || (a.candidate.video.name || '').localeCompare(b.candidate.video.name || '', 'zh'))
  }
  return list
})

/** 推荐 tag：测速最快的 ok 源（rows 原序第一个 ok）——排序/过滤切走后仍归属同一源。 */
const recommendKey = computed(() => {
  const top = panel.rows.value.find(r => r.measure?.ok)
  return top ? candidateKey(top.candidate) : ''
})

/** meta 行右侧：可用率（rows 口径，不受视图过滤影响）。 */
const okCount = computed(() => panel.rows.value.filter(r => r.measure?.ok).length)

const countText = computed(() => {
  if (panel.phase.value === 'searching' || panel.phase.value === 'testing') return '检索中…'
  return `共 ${viewRows.value.length} 个来源`
})

/** 行徽标视图（四态语义见 shared quality.ts::describeQualityBadge）。 */
function badge(row: SourceSwitchRow): QualityBadgeView | undefined {
  return describeQualityBadge(row.quality, row.qualityProbing)
}

function scoreLabel(score: number): string {
  if (score >= 100) return '完全匹配'
  if (score >= 70) return '同名'
  if (score >= 40) return '可能相关'
  return ''
}

/** 延迟点三档：<300 绿 / <800 琥珀 / ≥800 红（对齐设计稿 latClass）。 */
function latClass(ms: number | undefined): string {
  if (ms == null) return ''
  if (ms < 300) return 'fast'
  if (ms < 800) return 'mid'
  return 'slow'
}

/** 选中态绑稳定 key（siteId|vodId），测速重排后仍指向同一个源——绑下标会指错 */
function rowKey(row: SourceSwitchRow): string {
  return candidateKey(row.candidate)
}

function rowRemark(row: SourceSwitchRow): string | undefined {
  return compactRemarks(row.candidate.video.last || row.candidate.video.note)
}

/** 副标题：年份 · 备注 · 集数——分隔符只出现在相邻两项之间（年份对齐 TV/移动端行）。 */
function rowSubtitle(row: SourceSwitchRow): string {
  return [
    row.candidate.video.year || '',
    rowRemark(row) || '',
    row.measure?.episodes ? `${row.measure.episodes} 集` : '',
  ].filter(Boolean).join(' · ')
}

/** 站点徽章：按源名稳定取色（哈希进固定色板）+ 去掉通用后缀取前两字。 */
const BADGE_PALETTE = ['#4c61e8', '#3aa86a', '#c85c9a', '#d08a3c', '#3d7fe8', '#7a6ce0', '#3aa0a0', '#c85c5c']
function badgeColor(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
  return BADGE_PALETTE[h % BADGE_PALETTE.length]
}
function badgeText(name: string): string {
  return name.replace(/资源|影院|动漫/, '').slice(0, 2)
}

function pick(row: SourceSwitchRow) {
  if (props.switching) return
  pickedKey.value = rowKey(row)
  // 测速结论随行带出：handleSwitchSource 用 measure.detail 免一轮重复 getVideoDetail
  emit('select', row.candidate, row.measure)
}

onMounted(() => panel.run())
onUnmounted(() => panel.dispose())
</script>

<template>
  <n-modal
    :show="true"
    preset="card"
    :closable="false"
    style="width: 680px; max-height: min(86vh, 760px)"
    class="ssw-card"
    @close="emit('close')"
    @mask-click="emit('close')"
    @esc="emit('close')"
  >
    <div class="ssw-head">
      <div class="ssw-head-main">
        <div class="ssw-title">换源播放</div>
        <div class="ssw-subtitle">
          <b>{{ filmName }}</b><template v-if="episodeLabel"> · {{ episodeLabel }}</template> · 选集自动对齐
        </div>
      </div>
      <button class="ssw-close" aria-label="关闭" @click="emit('close')">
        <svg class="ssw-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
      </button>
    </div>

    <div class="ssw-search">
      <div class="ssw-sinput">
        <svg class="ssw-ic" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="11" cy="11" r="6.5" /><path d="m19.5 19.5-3.3-3.3" /></g></svg>
        <input
          v-model="panel.keyword.value"
          type="text"
          placeholder="输入片名重新搜索…"
          aria-label="搜索片名"
          :disabled="panel.loading.value"
          @keydown.enter="panel.run()"
        >
      </div>
      <button class="ssw-search-btn" :disabled="panel.loading.value" @click="panel.run()">
        <svg class="ssw-ic" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="11" cy="11" r="6.5" /><path d="m19.5 19.5-3.3-3.3" /></g></svg>
        {{ panel.loading.value ? '检索中…' : '搜索' }}
      </button>
    </div>

    <div class="ssw-meta">
      <span class="ssw-cur"><span class="ssw-dot" />当前源：<b>{{ currentSiteName || '未知' }}</b></span>
      <span class="ssw-avail ssw-num">{{ okCount }} / {{ panel.rows.value.length }} 源可用</span>
    </div>

    <div class="ssw-tools">
      <div class="ssw-seg" role="group" aria-label="排序方式">
        <button :class="{ 'is-on': sortMode === 'latency' }" @click="sortMode = 'latency'">
          <svg class="ssw-ic-xs" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5v14M7 19l-3-3M17 19V5M17 5l3 3" /></g></svg>延迟
        </button>
        <button :class="{ 'is-on': sortMode === 'quality' }" @click="sortMode = 'quality'">画质</button>
        <button :class="{ 'is-on': sortMode === 'name' }" @click="sortMode = 'name'">名称</button>
      </div>
      <label class="ssw-filter">
        <input v-model="onlyMatch" type="checkbox">只看完全匹配
      </label>
      <span class="ssw-count">{{ countText }}</span>
    </div>

    <div class="ssw-list">
      <div v-if="panel.error.value" class="ssw-error">{{ panel.error.value }}</div>

      <div v-if="panel.phase.value === 'searching'" class="ssw-loading">
        <span class="ssw-spin" />
        <span>正在检索各来源的「{{ panel.keyword.value.trim() || filmName }}」…</span>
      </div>

      <div v-else-if="panel.phase.value === 'done' && panel.rows.value.length === 0" class="ssw-empty">
        <div class="ssw-empty-ic">
          <svg class="ssw-ic" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="11" cy="11" r="6.5" /><path d="m19.5 19.5-3.3-3.3" /></g></svg>
        </div>
        <div>其他站点没有搜到同款资源，可修改关键词重试</div>
        <div class="ssw-empty-hint">试试更换片名后重新搜索</div>
      </div>

      <div v-else-if="panel.rows.value.length > 0 && viewRows.length === 0" class="ssw-empty">
        <div class="ssw-empty-ic">
          <svg class="ssw-ic" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="11" cy="11" r="6.5" /><path d="m19.5 19.5-3.3-3.3" /></g></svg>
        </div>
        <div>没有符合条件的来源</div>
        <div class="ssw-empty-hint">试试更换片名，或取消「只看完全匹配」</div>
      </div>

      <template v-else>
        <div
          v-for="row in viewRows"
          :key="rowKey(row)"
          :data-key="rowKey(row)"
          class="ssw-row"
          :class="{ busy: switching && pickedKey === rowKey(row) }"
          @click="pick(row)"
        >
          <span class="ssw-badge" :style="{ background: badgeColor(row.candidate.siteName) }" :title="row.candidate.siteName">{{ badgeText(row.candidate.siteName) }}</span>

          <div class="ssw-main">
            <div class="ssw-top">
              <span class="ssw-name" :title="row.candidate.video.name">{{ row.candidate.video.name }}</span>
              <span v-if="rowKey(row) === recommendKey" class="ssw-tag ssw-tag-rec">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m12 4.5 2.2 4.5 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L4.8 9.7l5-.7z" /></svg>推荐
              </span>
              <span v-if="switching && pickedKey === rowKey(row)" class="ssw-tag ssw-tag-busy">切换中…</span>
            </div>
            <div class="ssw-sub ssw-num" :title="rowSubtitle(row)">{{ rowSubtitle(row) }}</div>
          </div>

          <div class="ssw-metrics">
            <!-- 画质徽标四态：数值 / 探测中 / 未知（灰不可点）/ 未测到（琥珀可点重试） -->
            <span v-if="badge(row)?.kind === 'loading'" class="ssw-pill is-loading" title="正在探测画质…">…</span>
            <span
              v-else-if="badge(row)?.kind === 'value'"
              class="ssw-pill"
              :class="{ low: (row.quality?.height ?? 0) > 0 && (row.quality?.height ?? 0) < 480 }"
              :title="badge(row)?.title"
            >{{ badge(row)?.label }}</span>
            <span v-else-if="badge(row)?.kind === 'unknown'" class="ssw-pill is-unknown" :title="badge(row)?.title">未知</span>
            <button
              v-else-if="badge(row)?.kind === 'failed'"
              class="ssw-pill is-failed"
              :title="badge(row)?.title"
              @click.stop="panel.retryQuality(row)"
            >
              未测到<template v-if="badge(row)?.reason">·{{ badge(row)?.reason }}</template>
            </button>

            <!-- 测速结论：延迟点三档 / 失败可重测（仍可切换，宁滥勿缺） -->
            <span
              v-if="row.measure?.ok"
              class="ssw-lat"
              :class="latClass(row.measure.ms)"
              :title="`${row.measure.ms}ms`"
            ><i />{{ row.measure.ms }}ms</span>
            <button
              v-else-if="row.measure"
              class="ssw-lat-retry"
              :title="`测速未通过：${row.measure.error || '详情接口失败'}。仍可尝试切换`"
              @click.stop="panel.retest(row)"
            >
              {{ panel.retestingKey.value === rowKey(row) ? '重测中…' : (row.measure.episodes ? `未过·${row.measure.episodes}集 ↻` : '不可用 ↻') }}
            </button>
            <span v-else-if="panel.phase.value === 'testing'" class="ssw-lat is-pending">测速中…</span>

            <span class="ssw-match" :class="{ ok: row.candidate.score >= 100 }">{{ scoreLabel(row.candidate.score) }}</span>
            <button class="ssw-play" :disabled="switching" @click.stop="pick(row)">切换</button>
          </div>
        </div>
      </template>
    </div>

    <div class="ssw-foot">
      <svg class="ssw-ic" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="8.3" /><path d="M12 11v5M12 8v.2" /></g></svg>
      <span>延迟越低越流畅；切换后将从当前位置续播，选集自动对齐。</span>
    </div>
  </n-modal>
</template>

<style scoped>
/* 卡片本体：纵向 flex，列表区滚动（max-height 由 style prop 给出） */
.ssw-card :deep(.n-card__content) {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
  overflow: hidden;
  padding-top: 4px;
}
.ssw-card :deep(.n-card-header) {
  padding-top: 6px;
}

/* —— 头部 —— */
.ssw-head {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 4px 0 14px;
}
.ssw-head-main {
  min-width: 0;
}
.ssw-title {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}
.ssw-subtitle {
  font-size: 12.5px;
  color: var(--text-muted);
  margin-top: 3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ssw-subtitle b {
  color: var(--text-secondary);
  font-weight: 500;
}
.ssw-close {
  margin-left: auto;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  color: var(--text-muted);
  flex: none;
  transition: background 0.15s, color 0.15s;
}
.ssw-close:hover {
  background: var(--skeleton-bg);
  color: var(--text-primary);
}

/* —— 搜索行 —— */
.ssw-search {
  display: flex;
  gap: 9px;
}
.ssw-sinput {
  position: relative;
  flex: 1;
}
.ssw-sinput > svg {
  position: absolute;
  left: 11px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-muted);
  width: 16px;
  height: 16px;
  pointer-events: none;
}
.ssw-sinput input {
  width: 100%;
  height: 40px;
  background: var(--bg-base);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 0 12px 0 36px;
  font-size: 13.5px;
  color: var(--text-primary);
  transition: border-color 0.15s, box-shadow 0.15s;
}
.ssw-sinput input::placeholder {
  color: var(--text-disabled);
}
.ssw-sinput input:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
}
.ssw-sinput input:disabled {
  opacity: 0.6;
}
.ssw-search-btn {
  height: 40px;
  padding: 0 20px;
  border-radius: 9px;
  background: var(--accent);
  color: #fff;
  font-size: 13.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: none;
  transition: background 0.15s;
}
.ssw-search-btn:hover:not(:disabled) {
  background: var(--accent-hover);
}
.ssw-search-btn:disabled {
  opacity: 0.7;
  cursor: default;
}

/* —— meta 行 —— */
.ssw-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 0 10px;
  font-size: 12px;
  color: var(--text-muted);
  flex-wrap: wrap;
}
.ssw-cur {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ssw-cur b {
  color: var(--text-secondary);
  font-weight: 600;
}
.ssw-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--success);
}
.ssw-avail {
  margin-left: auto;
  font-size: 11.5px;
}

/* —— 工具条 —— */
.ssw-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 12px;
  flex-wrap: wrap;
}
.ssw-seg {
  display: flex;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 2px;
  background: var(--bg-base);
}
.ssw-seg button {
  height: 26px;
  padding: 0 11px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: background 0.15s, color 0.15s;
}
.ssw-seg button:hover {
  color: var(--text-primary);
}
.ssw-seg button.is-on {
  background: var(--bg-elevated);
  color: var(--text-primary);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
}
.ssw-filter {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  padding: 5px 9px;
  border-radius: 7px;
  border: 1px solid transparent;
}
.ssw-filter:hover {
  background: var(--skeleton-bg);
}
.ssw-filter input {
  width: 14px;
  height: 14px;
  accent-color: var(--accent);
}
.ssw-count {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--text-muted);
}

/* —— 列表 —— */
.ssw-list {
  overflow-y: auto;
  min-height: 0;
  flex: 1;
  padding: 0 8px 6px;
}
.ssw-list::-webkit-scrollbar {
  width: 10px;
}
.ssw-list::-webkit-scrollbar-thumb {
  background: var(--bg-active);
  border: 3px solid transparent;
  background-clip: padding-box;
  border-radius: 8px;
}
.ssw-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 12px;
  border-radius: 10px;
  cursor: pointer;
  transition: background 0.13s;
}
.ssw-row + .ssw-row {
  border-top: 1px solid var(--border);
}
.ssw-row:hover {
  background: var(--bg-hover);
}
.ssw-row.busy {
  opacity: 0.55;
  pointer-events: none;
}
.ssw-badge {
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 9px;
  display: grid;
  place-items: center;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #fff;
  overflow: hidden;
}
.ssw-main {
  min-width: 0;
  flex: 1;
}
.ssw-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ssw-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssw-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ssw-tag svg {
  width: 11px;
  height: 11px;
}
.ssw-tag-rec {
  color: var(--warning);
  background: color-mix(in srgb, var(--warning) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--warning) 30%, transparent);
}
.ssw-tag-busy {
  color: var(--accent);
  background: var(--accent-bg);
  border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
}
.ssw-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* —— 右侧指标 —— */
.ssw-metrics {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: none;
}
.ssw-pill {
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 6px;
  white-space: nowrap;
  border: 1px solid transparent;
  color: var(--accent-text);
  background: var(--accent-bg);
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
}
.ssw-pill.low {
  color: var(--text-secondary);
  background: var(--skeleton-bg);
  border-color: transparent;
}
.ssw-pill.is-unknown {
  color: var(--text-muted);
  background: var(--skeleton-bg);
  border-color: transparent;
}
.ssw-pill.is-failed {
  cursor: pointer;
  color: var(--warning);
  background: color-mix(in srgb, var(--warning) 12%, transparent);
  border-color: color-mix(in srgb, var(--warning) 30%, transparent);
  transition: background 0.15s;
}
.ssw-pill.is-failed:hover {
  background: color-mix(in srgb, var(--warning) 20%, transparent);
}
.ssw-pill.is-loading {
  color: var(--text-secondary);
  background: var(--skeleton-bg);
  border-color: transparent;
  animation: ssw-pulse 1.2s ease-in-out infinite;
}
@keyframes ssw-pulse {
  50% {
    opacity: 0.45;
  }
}

.ssw-lat {
  font-size: 11.5px;
  min-width: 56px;
  text-align: right;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  justify-content: flex-end;
  color: var(--text-secondary);
}
.ssw-lat i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: currentColor;
}
.ssw-lat.fast {
  color: var(--success);
}
.ssw-lat.mid {
  color: var(--warning);
}
.ssw-lat.slow {
  color: var(--danger);
}
.ssw-lat.is-pending {
  color: var(--text-muted);
  animation: ssw-pulse 1.2s ease-in-out infinite;
}
.ssw-lat-retry {
  font-size: 11px;
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 2px 8px;
  white-space: nowrap;
  transition: color 0.15s, border-color 0.15s;
}
.ssw-lat-retry:hover {
  color: var(--text-primary);
  border-color: var(--border-active);
}

.ssw-match {
  font-size: 11px;
  color: var(--text-secondary);
  min-width: 64px;
  text-align: center;
}
.ssw-match.ok {
  color: var(--success);
}
.ssw-play {
  width: 64px;
  flex: none;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--border-active);
  color: var(--text-secondary);
  font-size: 12px;
  display: grid;
  place-items: center;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.ssw-play:hover:not(:disabled) {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.ssw-play:disabled {
  cursor: default;
  opacity: 0.7;
}

/* —— 空 / 加载 —— */
.ssw-empty {
  padding: 44px 20px;
  text-align: center;
  color: var(--text-secondary);
  font-size: 13px;
}
.ssw-empty-ic {
  width: 52px;
  height: 52px;
  border-radius: 14px;
  background: var(--bg-base);
  border: 1px solid var(--border);
  display: grid;
  place-items: center;
  margin: 0 auto 14px;
  color: var(--text-muted);
}
.ssw-empty-hint {
  margin-top: 6px;
  color: var(--text-muted);
  font-size: 12px;
}
.ssw-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 50px 20px;
  color: var(--text-secondary);
  font-size: 12.5px;
}
.ssw-spin {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: 2.5px solid var(--bg-active);
  border-top-color: var(--accent);
  animation: ssw-spin 0.8s linear infinite;
}
@keyframes ssw-spin {
  to {
    transform: rotate(360deg);
  }
}

/* —— 底部 —— */
.ssw-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 0 4px;
  border-top: 1px solid var(--border);
  font-size: 11.5px;
  color: var(--text-muted);
}
.ssw-foot svg {
  width: 14px;
  height: 14px;
  flex: none;
}

/* —— 通用 —— */
.ssw-ic {
  width: 16px;
  height: 16px;
  flex: none;
}
.ssw-ic-xs {
  width: 12px;
  height: 12px;
  flex: none;
}
.ssw-num {
  font-family: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

@media (max-width: 560px) {
  .ssw-match {
    display: none;
  }
}
</style>
