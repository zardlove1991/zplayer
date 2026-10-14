<!-- 源诊断 section（批次 D）：规则源（novel/comic）诊断面板——熔断可见性 + 事件流。
     UX 照 Miru 扩展日志窗口：net 事件即时推、操作 summary 聚合未命中计数。 -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { NButton, NEmpty, NTag } from 'naive-ui'
import {
  clearRuleDiag, getRuleDiagEvents, subscribeRuleDiag,
  type RuleDiagEvent, type RuleDiagKind,
} from '@zplayer/shared/core'
import { useNovelSourceStore } from '@zplayer/shared/novel'
import {
  clearAllSourceBreakers, clearSourceBreaker, listGatedSources,
  type GatedSourceInfo,
} from '@zplayer/shared/novel'
import { ruleKeyFromOrigin as novelKeyOf } from '@zplayer/shared/novel'
import { syncCustomRuleAdapters as syncNovelRules } from '@zplayer/shared/novel'
import { syncCustomRuleAdapters as syncComicRules } from '@zplayer/shared/comic'

defineOptions({ name: 'RuleDebugSettings' })

const novelSourceStore = useNovelSourceStore()

// ── 事件流（订阅实时 append；环在 shared 300 条，这里渲染全部） ──
const events = ref<RuleDiagEvent[]>([])
const kindFilter = ref<RuleDiagKind | 'all'>('all')
let unsubscribe: (() => void) | null = null

const shownEvents = computed(() =>
  kindFilter.value === 'all' ? events.value : events.value.filter(e => e.kind === kindFilter.value),
)

function fmtTime(t: number): string {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function kindTag(e: RuleDiagEvent): { label: string, type: 'success' | 'error' | 'info' | 'warning' } {
  if (e.kind === 'net') return { label: 'NET', type: e.message.startsWith('✓') ? 'success' : 'error' }
  if (e.kind === 'error') return { label: 'ERR', type: 'error' }
  return { label: e.op, type: 'info' }
}

// ── 熔断可见性（novel gate；comic 无 gate） ──
const gated = ref<GatedSourceInfo[]>([])
const gatedTick = ref(0) // 手动刷新触发

function refreshGated(): void {
  gatedTick.value++
  const keys = novelSourceStore.customRules.map(r => novelKeyOf(r.origin))
  gated.value = listGatedSources(keys)
}

function gatedLabel(key: string): string {
  return novelSourceStore.customRules.find(r => novelKeyOf(r.origin) === key)?.name || key
}

function breakerRemaining(info: GatedSourceInfo): string {
  const mins = Math.max(1, Math.ceil((info.until - Date.now()) / 60000))
  return `${mins} 分钟`
}

function unblock(info: GatedSourceInfo): void {
  if (info.reason === 'breaker') clearSourceBreaker(info.key)
  refreshGated()
}

function reloadAllRules(): void {
  syncNovelRules()
  syncComicRules()
  clearAllSourceBreakers()
  refreshGated()
}

onMounted(() => {
  events.value = getRuleDiagEvents()
  unsubscribe = subscribeRuleDiag(e => events.value.push(e))
  refreshGated()
})
onUnmounted(() => {
  unsubscribe?.()
  unsubscribe = null
})
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">源诊断</h2>

    <section class="setting-section">
      <h3 class="section-title">被门控的书源</h3>
      <div class="set-row">
        <span class="set-text">gate 静默跳过时源不会出现在搜索结果里，这里是原因与解除入口。</span>
        <div class="row-right">
          <n-button size="small" @click="refreshGated">刷新</n-button>
          <n-button size="small" dashed @click="reloadAllRules">重载规则源</n-button>
        </div>
      </div>
      <n-empty v-if="!gated.length" description="当前没有源被门控" size="small" style="margin: 8px 0;" />
      <div v-for="g in gated" :key="g.key + gatedTick" class="set-row">
        <span class="set-text">{{ gatedLabel(g.key) }}</span>
        <div class="row-right" style="display: flex; align-items: center; gap: 8px;">
          <n-tag v-if="g.reason === 'breaker'" type="warning" size="small">会话熔断 · 剩余 {{ breakerRemaining(g) }}</n-tag>
          <n-tag v-else type="error" size="small">健康检测失败（1h）· 去源管理重新检测</n-tag>
          <n-button v-if="g.reason === 'breaker'" size="small" quaternary type="primary" @click="unblock(g)">解除</n-button>
        </div>
      </div>
      <div class="set-hint">「重载规则源」= 重新注册 novel/comic 规则源（改完规则立即生效，无需重启）+ 清除全部会话熔断。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">规则解析事件流</h3>
      <div class="set-row">
        <span class="set-text">每次请求（NET）与操作结束摘要（未命中字段计数）。触发一次搜索 / 打开详情即有事件。</span>
        <div class="row-right" style="display: flex; gap: 6px;">
          <n-button v-for="k in (['all', 'net', 'summary', 'error'] as const)" :key="k" size="tiny" :type="kindFilter === k ? 'primary' : 'default'" @click="kindFilter = k">
            {{ k }}
          </n-button>
          <n-button size="tiny" quaternary @click="() => { clearRuleDiag(); events = [] }">清空</n-button>
        </div>
      </div>
      <div v-if="!shownEvents.length" style="padding: 12px 0;">
        <n-empty description="暂无事件——去小说/漫画页触发一次搜索或详情" size="small" />
      </div>
      <div v-else class="diag-stream">
        <div v-for="e in shownEvents.slice().reverse()" :key="e.id" class="diag-line">
          <span class="diag-time">{{ fmtTime(e.t) }}</span>
          <n-tag :type="kindTag(e).type" size="small" :bordered="false">{{ kindTag(e).label }}</n-tag>
          <span class="diag-src">{{ e.sourceName }}</span>
          <span class="diag-msg" :class="{ 'diag-msg--err': e.kind === 'error' }">{{ e.message }}</span>
          <span v-if="e.ms != null" class="diag-ms">{{ e.ms }}ms</span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.diag-stream {
  max-height: 420px;
  overflow-y: auto;
  border: 1px solid var(--zy-border, #333);
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 12px;
  line-height: 1.9;
  margin-top: 6px;
}
.diag-line {
  display: flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}
.diag-time { color: var(--zy-text-dim, #888); flex: none; }
.diag-src { color: var(--zy-accent, #7c6ff0); flex: none; max-width: 120px; overflow: hidden; text-overflow: ellipsis; }
.diag-msg { overflow: hidden; text-overflow: ellipsis; }
.diag-msg--err { color: #e5484d; }
.diag-ms { color: var(--zy-text-dim, #888); flex: none; margin-left: auto; }
</style>
