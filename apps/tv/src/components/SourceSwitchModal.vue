<script setup lang="ts">
// TV 换源弹窗：跨启用站搜同款资源，按片名匹配分排序；点击候选交给父级（Player）执行切换。
// 弹层焦点由 useTvFocus 引擎接管：n-modal 打开期间方向键候选自动圈定在弹窗内、
// 返回键(Esc)只关弹层不退路由；行内候选用原生 button + v-tv-focus 保持遥控器可达。
import { computed, onMounted, ref } from 'vue'
import { NButton, NInput, NModal } from 'naive-ui'
import { useSourceSwitch, compactRemarks, type SourceSwitchCandidate } from '@zplayer/shared/video'

const props = defineProps<{
  show: boolean
  filmName: string
  /** 当前源站点 id（结果里排除） */
  currentSiteId: string
  currentSiteName?: string
  /** 父级正在执行切换：锁行 + 行内提示，成功/失败由父级收尾 */
  switching: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'select', candidate: SourceSwitchCandidate): void
}>()

// Naive 的 Esc/遮罩关闭走 v-model:show；转成 close 事件让父级做焦点/导航收尾
const visible = computed({
  get: () => props.show,
  set: (v: boolean) => { if (!v) emit('close') },
})

const { searchAlternatives } = useSourceSwitch()

const keyword = ref(props.filmName)
const loading = ref(false)
const error = ref('')
const searched = ref(false)
const items = ref<SourceSwitchCandidate[]>([])
const pickedSiteId = ref('')

/** 候选行备注（批次 C）：compactRemarks 压宽度；adapter 只填 last，note 兜底。 */
function rowRemark(c: SourceSwitchCandidate): string | undefined {
  return compactRemarks(c.video.last || c.video.note)
}

function scoreLabel(score: number): string {
  if (score >= 100) return '完全匹配'
  if (score >= 70) return '同名'
  if (score >= 40) return '可能相关'
  return ''
}

async function doSearch() {
  const kw = keyword.value.trim()
  if (!kw || loading.value) return
  loading.value = true
  error.value = ''
  items.value = []
  try {
    items.value = await searchAlternatives({
      title: kw,
      excludeSiteId: props.currentSiteId,
    })
  }
  catch {
    error.value = '搜索失败，请稍后重试'
  }
  finally {
    loading.value = false
    searched.value = true
  }
}

function pick(candidate: SourceSwitchCandidate) {
  if (props.switching) return
  pickedSiteId.value = candidate.siteId
  emit('select', candidate)
}

onMounted(doSearch)
</script>

<template>
  <n-modal
    v-model:show="visible"
    preset="card"
    title="换源播放"
    style="width: 640px"
  >
    <div class="switch-bar">
      <n-input v-model:value="keyword" v-tv-focus placeholder="片名关键词" @keydown.enter="doSearch" />
      <n-button type="primary" :loading="loading" v-tv-focus @click="doSearch">
        搜索
      </n-button>
    </div>
    <div class="current-line">
      当前源：{{ currentSiteName || '未知' }}
      <template v-if="switching"> · 正在切换…</template>
    </div>

    <div v-if="loading" class="switch-loading">
      <div class="loading-spinner"></div>
      <div class="loading-text">正在搜索其他站点…</div>
    </div>
    <div v-else-if="!items.length" class="empty-line">
      {{ searched && !error ? '其他站点没有搜到同款资源，可修改关键词重试' : '输入片名关键词后搜索' }}
    </div>
    <div v-if="error" class="error-line">{{ error }}</div>

    <div class="source-list">
      <button
        v-for="c in items"
        :key="`${c.siteId}|${c.video.id}`"
        class="source-row"
        v-tv-focus
        :class="{ busy: switching && pickedSiteId === c.siteId }"
        @click="pick(c)"
      >
        <span class="site-badge">{{ c.siteName }}</span>
        <span class="source-meta">
          <span class="source-name" :title="c.video.name">{{ c.video.name }}</span>
          <span class="source-sub">{{ c.video.year || '' }}<template v-if="rowRemark(c)"> · {{ rowRemark(c) }}</template></span>
        </span>
        <span v-if="scoreLabel(c.score)" class="source-score">{{ scoreLabel(c.score) }}</span>
        <span v-if="switching && pickedSiteId === c.siteId" class="source-busy">切换中…</span>
      </button>
    </div>

    <div class="switch-footer">
      <n-button v-tv-focus @click="visible = false">
        关闭
      </n-button>
    </div>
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
}
.switch-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 28px 0;
}
.loading-spinner {
  width: 32px;
  height: 32px;
  border: 3px solid rgba(255, 255, 255, 0.15);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.loading-text { font-size: 13px; color: var(--text-muted); }
.empty-line {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}
.error-line {
  color: var(--danger, #e88080);
  font-size: 12.5px;
  padding: 6px 0;
}
.source-list {
  max-height: 46vh;
  overflow-y: auto;
}
.source-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 8px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: none;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s;
}
.source-row:hover, .source-row.tv-focused { background: var(--bg-elevated, rgba(255, 255, 255, 0.06)); border-color: var(--border); }
.source-row.tv-focused { border-color: var(--accent); }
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
.source-meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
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
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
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
.switch-footer {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}
</style>
