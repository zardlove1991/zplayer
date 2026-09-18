<script setup lang="ts">
// 换源弹窗：跨启用站搜同款资源，按片名匹配分排序；点击候选交给父级（Player）执行切换。
// 打开即以当前片名自动搜索一次；搜索失败/无结果可改关键词重试。
import { onMounted, ref } from 'vue'
import { NButton, NEmpty, NInput, NModal, NSpin } from 'naive-ui'
import { useSourceSwitch, type SourceSwitchCandidate } from '@zplayer/shared/video'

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
  (e: 'select', candidate: SourceSwitchCandidate): void
}>()

const { searchAlternatives } = useSourceSwitch()

const keyword = ref(props.filmName)
const loading = ref(false)
const error = ref('')
const searched = ref(false)
const items = ref<SourceSwitchCandidate[]>([])
const pickedSiteId = ref('')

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
      year: props.year,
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
    :show="true"
    preset="card"
    title="换源播放"
    style="width: 600px"
    @close="emit('close')"
    @mask-click="emit('close')"
  >
    <div class="switch-bar">
      <n-input v-model:value="keyword" placeholder="片名关键词" @keydown.enter="doSearch" />
      <n-button type="primary" :loading="loading" @click="doSearch">
        搜索
      </n-button>
    </div>
    <div class="current-line">
      当前源：{{ currentSiteName || '未知' }}
      <template v-if="switching"> · 正在切换…</template>
    </div>

    <n-spin :show="loading">
      <n-empty
        v-if="!loading && items.length === 0"
        :description="searched && !error ? '其他站点没有搜到同款资源，可修改关键词重试' : '输入片名关键词后搜索'"
      />
      <div v-if="error" class="error-line">{{ error }}</div>

      <div
        v-for="c in items"
        :key="`${c.siteId}|${c.video.id}`"
        class="source-row"
        :class="{ busy: switching && pickedSiteId === c.siteId }"
        @click="pick(c)"
      >
        <span class="site-badge">{{ c.siteName }}</span>
        <div class="source-meta">
          <div class="source-name" :title="c.video.name">
            {{ c.video.name }}
          </div>
          <div class="source-sub">
            {{ c.video.year || '' }}<template v-if="c.video.note"> · {{ c.video.note }}</template>
          </div>
        </div>
        <span v-if="scoreLabel(c.score)" class="source-score">{{ scoreLabel(c.score) }}</span>
        <span v-if="switching && pickedSiteId === c.siteId" class="source-busy">切换中…</span>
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
</style>
