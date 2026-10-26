<script setup lang="ts">
// 换源弹窗（批次 C 重构）：跨启用站搜同款 → 并发测速排序 → 测速成功的补探画质徽标。
// 逻辑全部在 composables/useSourceSwitchPanel.ts（AGENTS：勿回填 Player.vue），
// 本组件只做渲染；点击候选交给父级（Player）执行切换。
import { onMounted, onUnmounted, ref } from 'vue'
import { NButton, NEmpty, NInput, NModal, NSpin } from 'naive-ui'
import { candidateKey, compactRemarks, describeQualityBadge, type SourceSwitchCandidate, type CandidateMeasure, type QualityBadgeView } from '@zplayer/shared/video'
import { useSourceSwitchPanel, type SourceSwitchRow } from '../composables/useSourceSwitchPanel'

const props = defineProps<{
  filmName: string
  year?: string
  /** 当前源站点 id（结果里排除） */
  currentSiteId: string
  currentSiteName?: string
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

const pickedKey = ref('')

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
    title="换源播放"
    style="width: 640px"
    @close="emit('close')"
    @mask-click="emit('close')"
  >
    <div class="switch-bar">
      <n-input v-model:value="panel.keyword.value" placeholder="片名关键词" @keydown.enter="panel.run()" />
      <n-button type="primary" :loading="panel.loading.value" @click="panel.run()">
        搜索
      </n-button>
    </div>
    <div class="current-line">
      当前源：{{ currentSiteName || '未知' }}
      <template v-if="panel.phase.value === 'testing'"> · 测速中…</template>
      <template v-else-if="panel.rows.value.length">
        · {{ panel.rows.value.filter(r => r.measure?.ok).length }}/{{ panel.rows.value.length }} 可用
      </template>
      <template v-if="switching"> · 正在切换…</template>
    </div>

    <n-spin :show="panel.loading.value">
      <n-empty
        v-if="!panel.loading.value && panel.rows.value.length === 0"
        :description="panel.phase.value === 'done' && !panel.error.value ? '其他站点没有搜到同款资源，可修改关键词重试' : '输入片名关键词后搜索'"
      />
      <div v-if="panel.error.value" class="error-line">{{ panel.error.value }}</div>

      <div
        v-for="row in panel.rows.value"
        :key="rowKey(row)"
        class="source-row"
        :class="{ busy: switching && pickedKey === rowKey(row) }"
        @click="pick(row)"
      >
        <span class="site-badge">{{ row.candidate.siteName }}</span>
        <div class="source-meta">
          <div class="source-name" :title="row.candidate.video.name">
            {{ row.candidate.video.name }}
          </div>
          <div class="source-sub" :title="rowSubtitle(row)">{{ rowSubtitle(row) }}</div>
        </div>

        <!-- 画质徽标四态：数值 / 探测中 / 未知（灰不可点）/ 未测到（琥珀可点重试） -->
        <span v-if="badge(row)?.kind === 'loading'" class="quality-chip is-loading" title="正在探测画质…">…</span>
        <span
          v-else-if="badge(row)?.kind === 'value'"
          class="quality-chip"
          :class="{ hi: (row.quality?.height ?? 0) >= 1080, low: (row.quality?.height ?? 0) > 0 && (row.quality?.height ?? 0) < 480 }"
          :title="badge(row)?.title"
        >{{ badge(row)?.label }}</span>
        <span
          v-else-if="badge(row)?.kind === 'unknown'"
          class="quality-chip is-unknown"
          :title="badge(row)?.title"
        >未知</span>
        <button
          v-else-if="badge(row)?.kind === 'failed'"
          class="quality-chip is-failed"
          :title="badge(row)?.title"
          @click.stop="panel.retryQuality(row)"
        >
          未测到<template v-if="badge(row)?.reason">·{{ badge(row)?.reason }}</template>
        </button>

        <!-- 测速结论：ms（>2s 警示）/ 失败可重测（仍可切换，宁滥勿缺） -->
        <span
          v-if="row.measure?.ok"
          class="speed-chip"
          :class="{ slow: (row.measure.ms ?? 0) > 2000 }"
          :title="`${row.measure.ms}ms`"
        >{{ row.measure.ms }}ms</span>
        <button
          v-else-if="row.measure"
          class="speed-chip is-failed"
          :title="`测速未通过：${row.measure.error || '详情接口失败'}。仍可尝试切换`"
          @click.stop="panel.retest(row)"
        >
          {{ panel.retestingKey.value === rowKey(row) ? '重测中…' : (row.measure.episodes ? `未过·${row.measure.episodes}集 ↻` : '不可用 ↻') }}
        </button>
        <span v-else-if="panel.phase.value === 'testing'" class="speed-chip is-pending">测速中…</span>

        <span v-if="scoreLabel(row.candidate.score)" class="source-score">{{ scoreLabel(row.candidate.score) }}</span>
        <span v-if="switching && pickedKey === rowKey(row)" class="source-busy">切换中…</span>
      </div>
    </n-spin>
  </n-modal>
</template>

<style scoped>
.switch-bar {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
}
.current-line {
  font-size: 12px;
  color: var(--text-muted);
  margin-bottom: 10px;
  font-variant-numeric: tabular-nums;
}
.error-line {
  color: #e88080;
  font-size: 12.5px;
  padding: 6px 0;
}
.source-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.15s;
}
.source-row:hover { background: var(--bg-elevated, rgba(255, 255, 255, 0.06)); }
.source-row.busy { opacity: 0.6; pointer-events: none; }
.site-badge {
  flex-shrink: 0;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 600;
  color: var(--accent);
  background: var(--accent-bg);
  border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  border-radius: 999px;
  padding: 2px 10px;
}
.source-meta { min-width: 0; flex: 1; }
.source-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.source-sub {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}

/* —— 画质徽标四态 —— */
.quality-chip {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: var(--bg-elevated, rgba(255, 255, 255, 0.06));
  color: var(--text-secondary);
}
.quality-chip.hi {
  color: var(--accent);
  background: var(--accent-bg);
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
}
.quality-chip.low { color: var(--text-muted); opacity: 0.75; }
.quality-chip.is-loading { animation: quality-pulse 1.2s ease-in-out infinite; }
.quality-chip.is-unknown { color: var(--text-muted); }
.quality-chip.is-failed {
  cursor: pointer;
  color: var(--warning);
  border-color: color-mix(in srgb, var(--warning) 35%, transparent);
  transition: background 0.15s;
}
.quality-chip.is-failed:hover { background: color-mix(in srgb, var(--warning) 12%, transparent); }
@keyframes quality-pulse { 50% { opacity: 0.45; } }

/* —— 测速结论 —— */
.speed-chip {
  flex-shrink: 0;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
  background: var(--bg-elevated, rgba(255, 255, 255, 0.06));
  border: 1px solid transparent;
  border-radius: 999px;
  padding: 2px 8px;
}
.speed-chip.slow { color: var(--warning); }
.speed-chip.is-failed {
  cursor: pointer;
  color: var(--text-muted);
  transition: color 0.15s;
}
.speed-chip.is-failed:hover { color: var(--text-primary); }
.speed-chip.is-pending { color: var(--text-muted); animation: quality-pulse 1.2s ease-in-out infinite; }

.source-score {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--bg-elevated, rgba(255, 255, 255, 0.06));
  border-radius: 999px;
  padding: 2px 8px;
}
.source-busy {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--accent);
}
</style>
