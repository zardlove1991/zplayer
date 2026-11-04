<!-- 源诊断 section（批次 D）：规则源（novel/comic）诊断面板——熔断可见性 + 事件流。
     UX 照 Miru 扩展日志窗口：net 事件即时推、操作 summary 聚合未命中计数。
     样式批次 H+ 重做（design-taste redesign-preserve）：desktop token 体系、
     统一 8px 圆角、门控行语义色轨、日志流等宽排版。 -->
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

function kindLabel(e: RuleDiagEvent): string {
  if (e.kind === 'net') return 'NET'
  if (e.kind === 'error') return 'ERR'
  return e.op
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
      <div class="diag-head">
        <div>
          <h3 class="section-title">被门控的书源</h3>
          <p class="diag-sub">gate 静默跳过时源不会出现在搜索结果里，这里是原因与解除入口。</p>
        </div>
        <div class="diag-head-actions">
          <n-button size="small" quaternary @click="refreshGated">刷新</n-button>
          <n-button size="small" secondary @click="reloadAllRules">重载规则源</n-button>
        </div>
      </div>

      <n-empty v-if="!gated.length" description="当前没有源被门控" size="small" style="margin: 4px 0 8px;" />
      <ul v-else class="gate-list">
        <li v-for="g in gated" :key="g.key + gatedTick" class="gate-row" :class="`gate-row--${g.reason}`">
          <div class="gate-info">
            <span class="gate-name">{{ gatedLabel(g.key) }}</span>
            <span class="gate-reason">
              {{ g.reason === 'breaker' ? `会话熔断 · 剩余 ${breakerRemaining(g)}` : '健康检测失败（1h）· 去源管理重新检测' }}
            </span>
          </div>
          <n-button v-if="g.reason === 'breaker'" size="tiny" quaternary type="primary" @click="unblock(g)">解除</n-button>
        </li>
      </ul>
      <p class="diag-hint">「重载规则源」= 重新注册 novel/comic 规则源（改完规则立即生效，无需重启）+ 清除全部会话熔断。</p>
    </section>

    <section class="setting-section">
      <div class="diag-head">
        <div>
          <h3 class="section-title">规则解析事件流</h3>
          <p class="diag-sub">每次请求（NET）与操作结束摘要（未命中字段计数）。触发一次搜索 / 打开详情即有事件。</p>
        </div>
        <div class="diag-head-actions">
          <button
            v-for="k in (['all', 'net', 'summary', 'error'] as const)"
            :key="k"
            class="diag-chip"
            :class="{ 'diag-chip--on': kindFilter === k }"
            @click="kindFilter = k"
          >{{ k }}</button>
          <button class="diag-chip" @click="() => { clearRuleDiag(); events = [] }">清空</button>
        </div>
      </div>

      <n-empty v-if="!shownEvents.length" description="暂无事件——去小说/漫画页触发一次搜索或详情" size="small" style="padding: 16px 0;" />
      <div v-else class="diag-stream">
        <div v-for="e in shownEvents.slice().reverse()" :key="e.id" class="diag-line" :class="`diag-line--${e.kind}`">
          <span class="diag-time">{{ fmtTime(e.t) }}</span>
          <span class="diag-kind" :class="`diag-kind--${e.kind}`">{{ kindLabel(e) }}</span>
          <span class="diag-src">{{ e.sourceName }}</span>
          <span class="diag-msg">{{ e.message }}</span>
          <span v-if="e.ms != null" class="diag-ms">{{ e.ms }}ms</span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* 头部：标题/说明 左，操作 右——单行对齐，不浮动 */
.diag-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; margin-bottom: 16px; }
.diag-head-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.diag-sub { font-size: 12px; color: var(--text-secondary, #999); margin-top: 4px; max-width: 52ch; line-height: 1.5; }
.diag-hint { font-size: 11px; color: var(--text-secondary, #888); margin-top: 12px; line-height: 1.6; }
.setting-section + .setting-section { margin-top: 20px; }

/* 门控列表：语义色左轨（warning=熔断可解除 / error=健康失败），行内右侧动作 */
.gate-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.gate-row {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 10px 14px; border-radius: 8px;
  background: var(--bg-hover, rgba(255, 255, 255, 0.04));
  border-left: 3px solid var(--text-secondary, #666);
}
.gate-row--breaker { border-left-color: #d99a2b; }
.gate-row--health { border-left-color: #e5484d; }
.gate-info { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.gate-name { font-size: 13px; }
.gate-reason { font-size: 11px; color: var(--text-secondary, #999); }

/* 过滤 chip：小、无框，选中态 accent */
.diag-chip {
  font-size: 11px; padding: 3px 12px; border-radius: 999px;
  border: 1px solid transparent; background: var(--bg-hover, rgba(255, 255, 255, 0.06));
  color: var(--text-secondary, #999); cursor: pointer;
}
.diag-chip--on { color: var(--accent, #7c6ff0); border-color: var(--accent, #7c6ff0); }
.diag-chip:hover { color: var(--accent, #7c6ff0); }

/* 日志流：等宽数字、单行截断、kind 着色、hover 高亮 */
.diag-stream {
  max-height: 440px; overflow-y: auto;
  border-radius: 8px; padding: 8px 0;
  background: var(--bg-hover, rgba(255, 255, 255, 0.03));
  font-size: 12px; line-height: 1.9;
}
.diag-line {
  display: flex; align-items: baseline; gap: 12px;
  padding: 3px 14px; white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.diag-line:hover { background: var(--bg-hover, rgba(255, 255, 255, 0.05)); }
.diag-time { color: var(--text-secondary, #777); flex: none; font-size: 11px; }
.diag-kind {
  flex: none; font-size: 10px; letter-spacing: 0.04em;
  color: var(--text-secondary, #777);
}
.diag-kind--net { color: #4cc38a; }
.diag-kind--error { color: #e5484d; }
.diag-src { color: var(--accent, #7c6ff0); flex: none; max-width: 130px; overflow: hidden; text-overflow: ellipsis; }
.diag-msg { overflow: hidden; text-overflow: ellipsis; color: inherit; }
.diag-line--error .diag-msg { color: #e5484d; }
.diag-ms { color: var(--text-secondary, #777); flex: none; margin-left: auto; font-size: 11px; }
</style>
