<!-- 源诊断 section：规则源（novel/comic）诊断面板——熔断可见性 + 事件流。
     视觉按 docs/ui-ux-design/zplayer.pen「ZPlayer 源诊断 Redesign」帧（y33IMI）重写：
     页头（标题 + 刷新 + 重建规则源 tint 按钮）→ 被门控的书源（语义色左轨卡：
     红=健康检测失败 / 黄=会话熔断，shield-off 原因行 + action 链接）→
     说明框（info 图标 + 重建规则源语义）→ 规则解析事件流（mono 筛选 chips +
     深色终端面板：时间/类型徽标/源名/消息/耗时五列）。 -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { NEmpty, NIcon } from 'naive-ui'
import {
  RefreshOutline, BuildOutline, BanOutline, InformationCircleOutline, TrashOutline,
} from '@vicons/ionicons5'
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

// 门控卡「去源管理重新检测」→ Settings.vue 的 goSection('sources')
const emit = defineEmits<{ navigate: [section: string] }>()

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
const gatedTick = ref(0) // 手动刷新触发重渲染（breaker 倒计时文案取渲染时值）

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

function goSourceManager(): void {
  emit('navigate', 'sources')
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
  <div class="diag-page">
    <!-- 页头：标题 + 刷新 + 重建规则源（帧 Diag Header） -->
    <header class="diag-header">
      <h2 class="diag-title">源诊断</h2>
      <div class="head-spacer"></div>
      <button class="rz-ghost" type="button" @click="refreshGated">
        <NIcon :component="RefreshOutline" :size="13" />
        刷新
      </button>
      <button class="diag-btn-tint" type="button" @click="reloadAllRules">
        <NIcon :component="BuildOutline" :size="13" />
        重建规则源
      </button>
    </header>

    <!-- 被门控的书源（帧 Gate Section）：语义色左轨卡 -->
    <section class="gate-section">
      <div class="gate-head">
        <h3 class="block-title">被门控的书源</h3>
        <p class="block-desc">gate 静默跳过时源不会出现在搜索结果里，这里是原因与解除入口。</p>
      </div>

      <NEmpty v-if="!gated.length" description="当前没有源被门控" size="small" class="gate-empty" />
      <div v-else class="gate-list">
        <div
          v-for="g in gated"
          :key="g.key + gatedTick"
          class="gate-card"
          :class="`gate-card--${g.reason}`"
        >
          <div class="gate-strip"></div>
          <div class="gate-pad">
            <div class="gate-name">{{ gatedLabel(g.key) }}</div>
            <div class="gate-reason-row">
              <NIcon :component="BanOutline" :size="11" class="gate-ban" />
              <span class="gate-reason">
                {{ g.reason === 'breaker' ? `会话熔断 · 剩余 ${breakerRemaining(g)}` : '健康检测失败（1h）' }}
              </span>
              <template v-if="g.reason === 'health'">
                <span class="gate-dot">·</span>
                <button class="gate-link" type="button" @click="goSourceManager">去源管理重新检测</button>
              </template>
              <button v-if="g.reason === 'breaker'" class="rz-mini-chip gate-unblock" type="button" @click="unblock(g)">解除</button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 说明框（帧 Note Box） -->
    <div class="note-box">
      <NIcon :component="InformationCircleOutline" :size="13" class="note-icon" />
      <p class="note-text">「重建规则源」= 重新注册 novel/comic 规则源（改完规则立即生效，无需重启）+ 清除全部会话熔断。</p>
    </div>

    <!-- 规则解析事件流（帧 Event Section）：chips + 深色终端面板 -->
    <section class="event-section">
      <div class="event-head">
        <h3 class="block-title">规则解析事件流</h3>
        <div class="filter-chips">
          <button
            v-for="k in (['all', 'net', 'summary', 'error'] as const)"
            :key="k"
            type="button"
            class="diag-chip"
            :class="{ 'diag-chip--on': kindFilter === k }"
            @click="kindFilter = k"
          >{{ k }}</button>
        </div>
        <div class="head-spacer"></div>
        <button class="clear-log" type="button" @click="() => { clearRuleDiag(); events = [] }">
          <NIcon :component="TrashOutline" :size="12" />
          清空
        </button>
      </div>
      <p class="block-desc">每次请求（NET）与操作结束摘要（未命中字段计数）。触发一次搜索 / 打开详情即有事件。</p>

      <div class="log-panel">
        <div v-if="!shownEvents.length" class="log-empty">暂无事件——去小说/漫画页触发一次搜索或详情</div>
        <div
          v-for="e in shownEvents.slice().reverse()"
          :key="e.id"
          class="log-row"
          :class="`log-row--${e.kind}`"
        >
          <span class="log-time">{{ fmtTime(e.t) }}</span>
          <span class="log-type" :class="`log-type--${e.kind}`">{{ kindLabel(e) }}</span>
          <span class="log-src" :title="e.sourceName">{{ e.sourceName }}</span>
          <span class="log-msg" :title="e.message">{{ e.message }}</span>
          <span v-if="e.ms != null" class="log-ms">{{ e.ms }}ms</span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.diag-page { padding: 4px 8px; display: flex; flex-direction: column; gap: 12px; }

/* 页头：标题 + 右侧操作（帧 Diag Header） */
.diag-header { display: flex; align-items: center; gap: 10px; }
.diag-title { font-size: 16px; font-weight: 700; color: var(--text-primary); margin: 0; }
.head-spacer { flex: 1; }
.diag-btn-tint {
  display: inline-flex; align-items: center; gap: 7px;
  padding: 8px 14px; border: none; border-radius: 10px;
  background: var(--accent-bg); color: var(--accent-text);
  font-size: 12.5px; font-weight: 600; cursor: pointer;
  transition: filter var(--duration-fast) var(--ease-out);
}
.diag-btn-tint:hover { filter: brightness(1.12); }

/* 门控卡：语义色左轨（红=健康失败 / 黄=会话熔断），原因行 + action */
.gate-section { display: flex; flex-direction: column; gap: 8px; }
.gate-head { display: flex; flex-direction: column; gap: 4px; }
.block-title { font-size: 14px; font-weight: 700; color: var(--text-primary); margin: 0; }
.block-desc { font-size: 11.5px; color: var(--text-muted); margin: 0; line-height: 1.5; }
.gate-empty { margin: 2px 0; }
.gate-list { display: flex; flex-direction: column; gap: 8px; }
.gate-card {
  display: flex; align-items: stretch; min-height: 48px;
  border: 1px solid var(--border); border-radius: 10px;
  background: var(--bg-surface); overflow: hidden;
}
.gate-strip { width: 3px; flex-shrink: 0; background: var(--danger); }
.gate-card--breaker .gate-strip { background: var(--warning); }
.gate-pad {
  flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px;
  justify-content: center; padding: 8px 14px;
}
.gate-name { font-size: 13.5px; font-weight: 700; color: var(--text-primary); }
.gate-reason-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.gate-ban { color: var(--danger); flex-shrink: 0; }
.gate-card--breaker .gate-ban { color: var(--warning); }
.gate-reason {
  font-size: 11px; color: color-mix(in oklab, var(--danger) 70%, transparent);
  white-space: nowrap;
}
.gate-card--breaker .gate-reason { color: color-mix(in oklab, var(--warning) 70%, transparent); }
.gate-dot { color: var(--text-muted); }
.gate-link {
  font-size: 11px; color: var(--accent-text); padding: 0; border: none;
  background: none; cursor: pointer; font-family: inherit;
}
.gate-link:hover { text-decoration: underline; }
.gate-unblock { flex-shrink: 0; }

/* 说明框（帧 Note Box：#FFFFFF05 → text-primary 3% tint，主题跟随） */
.note-box {
  display: flex; align-items: center; gap: 8px;
  padding: 9px 14px; border-radius: 10px;
  background: color-mix(in oklab, var(--text-primary) 3%, transparent);
}
.note-icon { color: var(--accent-secondary); flex-shrink: 0; }
.note-text { font-size: 11.5px; color: var(--text-muted); margin: 0; line-height: 1.5; }

/* 事件流：mono chips（active 渐变）+ 深色终端面板 */
.event-section { display: flex; flex-direction: column; gap: 8px; }
.event-head { display: flex; align-items: center; gap: 10px; }
.filter-chips { display: flex; align-items: center; gap: 6px; }
.diag-chip {
  font-family: var(--font-mono, monospace); font-size: 11px;
  padding: 5px 12px; border-radius: 999px; cursor: pointer;
  border: 1px solid var(--border); background: var(--bg-surface);
  color: var(--text-secondary);
  transition: color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.diag-chip:hover { color: var(--text-primary); border-color: var(--border-hover); }
.diag-chip--on {
  background: var(--accent-gradient); border-color: transparent;
  color: #fff; font-weight: 700;
}
.clear-log {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 6px 12px; border: none; border-radius: 8px; cursor: pointer;
  background: color-mix(in oklab, var(--text-primary) 4%, transparent);
  color: var(--text-muted); font-size: 11.5px; font-family: inherit;
  transition: background var(--duration-fast) var(--ease-out);
}
.clear-log:hover { background: color-mix(in oklab, var(--text-primary) 8%, transparent); }

/* 终端面板：自成一体的深色对象（终端语义），不随主题翻转；
   日志色取帧实色（faint #64798F / accent-2 #7E91FE / NET #34D399 / ERR #F87171） */
.log-panel {
  max-height: 440px; overflow-y: auto;
  background: #070C12; border: 1px solid #1F2C3D; border-radius: 12px;
  padding: 10px 14px; display: flex; flex-direction: column; gap: 2px;
  font-family: var(--font-mono, monospace);
}
.log-empty { padding: 12px 2px; font-size: 11px; color: #64798F; }
.log-row {
  display: flex; align-items: center; height: 28px; gap: 10px;
  padding: 0 2px; border-radius: 5px; white-space: nowrap;
}
.log-row:hover { background: rgba(255, 255, 255, 0.05); }
.log-time { width: 56px; flex-shrink: 0; font-size: 10.5px; color: #64798F; }
.log-type {
  width: 64px; height: 20px; flex-shrink: 0;
  display: inline-flex; align-items: center; justify-content: center;
  background: rgba(255, 255, 255, 0.04); border-radius: 5px;
  font-size: 9.5px; letter-spacing: 0.02em;
}
.log-type--net { color: #34D399; }
.log-type--error { color: #F87171; }
.log-type--summary { color: #7E91FE; }
.log-src {
  width: 72px; flex-shrink: 0; font-size: 11px; color: #7E91FE;
  overflow: hidden; text-overflow: ellipsis;
}
.log-msg { flex: 1; min-width: 0; font-size: 10.5px; color: #9DAFC6; overflow: hidden; text-overflow: ellipsis; }
.log-ms { width: 60px; flex-shrink: 0; text-align: right; font-size: 10.5px; color: #64798F; }
</style>
