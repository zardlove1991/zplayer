<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NAlert, NButton, NEmpty, NIcon, NInput, NSkeleton } from 'naive-ui'
import { SearchOutline, SettingsOutline } from '@vicons/ionicons5'
import {
  TORRENT_SOURCE_KIND_LABELS, shouldEnrichResult, splitTorrentResultsByRelevance,
  useTorrentMeta, useTorrentSearch, useTorrentSearchStore,
} from '@zplayer/shared/torrent-search'
import type { TorrentSearchResult } from '@zplayer/shared/torrent-search'
import type { TorrentSourceState } from '@zplayer/shared/torrent-search'
import { useSettingStore } from '@zplayer/shared/video'
import { addTorrent } from '@/composables/useTorrentPlayer'
import { useBuiltinPanService } from '@/composables/useBuiltinPanService'
import { getDesktopPlatform } from '@/platform/current'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import MagnetResultCard from '@/components/magnet/MagnetResultCard.vue'

defineOptions({ name: 'MagnetSearch' })

const router = useRouter()
const store = useTorrentSearchStore()
const settingStore = useSettingStore()
const {
  keyword, loading, error, results, lastKw, sourceStates,
  search, retrySource, clear,
} = useTorrentSearch()

// TMDB 元数据增强：key 用户自配（设置 → TMDB 配置），缺失时卡片回退纯种子信息 + 引导提示。
// 只增强与关键词文本相关的结果（全 token 命中或带 imdbId）——零相关结果配上海报反而放大错配感
const tmdbKey = computed(() => settingStore.tmdbApiKey)
const { metas, ensureMeta } = useTorrentMeta(() => tmdbKey.value)

// 相关性分组：related 主列表 / weak（名字与关键词零文本交集）默认折叠——
// pansou 的 TG 全文搜索常返回「消息里提到过关键词」的磁力，挂着不折叠会淹没真正相关的结果
const grouped = computed(() => splitTorrentResultsByRelevance(results.value, lastKw.value))
const showWeak = ref(false)
watch(results, (list) => {
  showWeak.value = false
  if (list.length) ensureMeta(grouped.value.related.filter(r => shouldEnrichResult(r, lastKw.value)))
})

// 内置聚合源开箱即用：挂载时未配置 pansou 服务（或已是内置地址段）则自动拉起，
// 与网盘搜索页共用同一实例与拉起逻辑
const { provisioning, provisionFailed, provision, provisionOnMount } = useBuiltinPanService()
provisionOnMount()

let debounceTimer: ReturnType<typeof setTimeout> | null = null
onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
})

function onInput() {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => search(), 400)
}

function onEnter() {
  if (debounceTimer) clearTimeout(debounceTimer)
  search()
}

function goSettings() {
  router.push('/settings?section=magnet-search')
}

/** 系统默认浏览器打开（Electron IPC，未注入时降级 window.open，同 PanResultCard） */
function openExternal(url: string) {
  const invoked = getDesktopPlatform().capabilities.legacyServices
    ? getDesktopPlatform().legacy.invoke('zplayer:open-external', url)
    : undefined
  Promise.resolve(invoked)
    .then((handled: unknown) => {
      if (!handled) window.open(url, '_blank', 'noopener')
    })
    .catch(() => window.open(url, '_blank', 'noopener'))
}

// ── 磁力 → 接入既有磁力下载链路（rarest 策略：吞吐优先批量下载，与网盘搜索磁力卡一致）──
async function onDownload(result: TorrentSearchResult) {
  if (!result.magnetURI) return
  try {
    await addTorrent({ magnetURI: result.magnetURI }, { strategy: 'rarest' })
    showToast({ title: '已加入磁力下载' })
  }
  catch (err) {
    showToast({ title: err instanceof Error ? `添加失败：${err.message}` : '添加失败' })
  }
}

// ── 源状态条：逐源展示「名称 · 结果数 / 失败（点击重试）」，单源失败不拖垮整页 ──
// keepAlive 场景：搜索后在设置页增删源再返回，新目标没有本轮 state——显示
// 「未参与本次搜索」置灰，不能渲染成假 pending（永远等不到结果）。
// state 显式标注 | undefined：Record 索引访问在类型上非空（未开 noUncheckedIndexedAccess），
// 但运行时键不存在就是 undefined，类型必须诚实才能保留 idle 分支
const sourceChips = computed(() => store.enabledTargets.map((src) => {
  const state: TorrentSourceState | undefined = sourceStates.value[src.id]
  return {
    id: src.id,
    name: src.name,
    kindLabel: TORRENT_SOURCE_KIND_LABELS[src.kind],
    // as 断言必须有：TS 的 const/字段沿用**初始化表达式的窄化类型**（比标注更窄），
    // `state?.status ?? 'idle'` 直接推断会丢弃 'idle' 字面量 → 模板 idle 分支永远不可达
    status: (state?.status ?? 'idle') as TorrentSourceState['status'] | 'idle',
    count: state?.count ?? 0,
    message: state?.message,
  }
}))
const doneCount = computed(() => sourceChips.value.filter(c => c.status === 'done').length)

/** 全部源都失败时空态不能再说「换个关键词」，与失败 chips 的「点击重试」语义对齐 */
const allFailed = computed(() =>
  sourceChips.value.length > 0 && sourceChips.value.every(c => c.status === 'error'),
)

const emptyText = computed(() => {
  if (allFailed.value) return '所有搜索源都失败了，点击上方失败源重试'
  return keyword.value.trim() ? '没有找到相关资源，换个关键词试试' : '输入关键词开始搜索'
})
</script>

<template>
  <div class="magnet-page -no-drag">
    <PageHeader
      kicker="资源发现" title="磁力搜索"
      description="内置 TPB 索引与聚合开箱即搜，支持 Torznab / torrents-csv 自建源，一键加入磁力下载" class="flex-shrink-0"
    >
      <template #side>
        <span v-if="!loading && results.length" class="result-count">
          {{ results.length }} 条结果 / {{ doneCount }}/{{ store.enabledTargets.length }} 个源完成
        </span>
      </template>
    </PageHeader>

    <!-- 搜索行 -->
    <div class="search-row flex-shrink-0">
      <n-input
        v-model:value="keyword"
        placeholder="搜索磁力资源名称，如 Some.Movie.2026…"
        size="large"
        round
        clearable
        class="search-input"
        @input="onInput"
        @keyup.enter="onEnter"
        @clear="clear()"
      >
        <template #prefix><n-icon aria-hidden="true"><SearchOutline /></n-icon></template>
      </n-input>
    </div>

    <!-- 内置聚合服务拉起中（默认源开箱即用的准备动作） -->
    <div v-if="provisioning" class="center-area flex-shrink-0">
      <div class="provision-box">
        <span class="provision-spinner" aria-hidden="true" />
        <span>正在启动内置聚合服务…</span>
      </div>
    </div>

    <!-- 拉起失败：非阻断提示（自建源仍可用），可重试 -->
    <n-alert
      v-else-if="provisionFailed && store.builtinPansouEnabled"
      type="warning"
      class="error-alert flex-shrink-0"
      title="内置聚合服务启动失败"
    >
      <div class="error-body">
        <span>{{ provisionFailed }}。磁力搜索仍可用自建源；内置源需服务就绪。</span>
        <span class="error-actions">
          <n-button size="tiny" @click="provision">重试</n-button>
          <n-button size="tiny" @click="goSettings">去设置</n-button>
        </span>
      </div>
    </n-alert>

    <!-- 完全没有可用源（内置全关 + 无自建）：自建路径指引 -->
    <div v-else-if="!store.hasAnySource" class="center-area flex-shrink-0">
      <n-empty description="没有可用的搜索源（内置源均已关闭）">
        <template #extra>
          <div class="guide-box">
            <ul class="guide-list">
              <li>
                <button class="guide-link" @click="openExternal('https://bitmagnet.io')">bitmagnet</button>
                —— 自建 DHT 索引器，从 BitTorrent 网络自动爬取并分类（Torznab）
              </li>
              <li>
                <button class="guide-link" @click="openExternal('https://wiki.servarr.com/prowlarr')">Prowlarr / Jackett</button>
                —— 聚合现有索引器，每个索引器都暴露 Torznab 端点，复制进设置即可
              </li>
              <li>
                <button class="guide-link" @click="openExternal('https://codeberg.org/heretic/torrents-csv-server')">torrents-csv</button>
                —— 最轻量的单文件索引服务（自带 JSON API）
              </li>
            </ul>
            <n-button type="primary" @click="goSettings">
              <template #icon><n-icon aria-hidden="true"><SettingsOutline /></n-icon></template>
              去设置添加专业搜索源
            </n-button>
          </div>
        </template>
      </n-empty>
    </div>

    <!-- 全局错误（仅「无可用源即搜索」这类打不开始的失败；单源错误走下方状态条） -->
    <n-alert
      v-if="store.hasAnySource && error"
      type="error"
      class="error-alert flex-shrink-0"
      :title="error.kind === 'config' ? '配置不完整' : '搜索失败'"
    >
      <div class="error-body">
        <span>{{ error.message }}</span>
        <n-button size="tiny" type="primary" @click="goSettings">去设置</n-button>
      </div>
    </n-alert>

    <!-- 源状态条（有搜索动作时）：逐源状态一目了然，失败源点击重试；异步逐源完成，polite 播报 -->
    <div v-if="store.hasAnySource && lastKw" class="source-bar flex-shrink-0" role="status" aria-live="polite">
      <button
        v-for="chip in sourceChips"
        :key="chip.id"
        class="source-chip"
        :class="[`source-chip--${chip.status}`]"
        :title="chip.status === 'error' ? `${chip.message ?? '搜索失败'}（点击重试）` : chip.kindLabel"
        :disabled="loading || chip.status !== 'error'"
        @click="retrySource(chip.id)"
      >
        {{ chip.name }}
        <span class="source-chip__state">
          {{
            chip.status === 'pending' ? '搜索中…'
              : chip.status === 'done' ? `${chip.count} 条`
                : chip.status === 'idle' ? '未参与本次搜索'
                  : '失败，点击重试'
          }}
        </span>
      </button>
    </div>

    <!-- 搜索历史（无结果时展示） -->
    <div v-else-if="store.hasAnySource && !loading && !results.length && store.searchHistory.length" class="search-history flex-shrink-0">
      <div class="history-label-row">
        <span class="history-label">搜索历史</span>
        <button class="history-clear" @click="store.clearHistory()">清空全部</button>
      </div>
      <div class="history-tags">
        <n-tag
          v-for="kw in store.searchHistory"
          :key="kw"
          size="small"
          round
          checkable
          class="history-tag"
          @click="search(kw)"
        >
          {{ kw }}
          <button type="button" class="history-close" :aria-label="`删除搜索记录 ${kw}`" @click.stop="store.removeHistory(kw)">×</button>
        </n-tag>
      </div>
    </div>

    <!-- 首屏骨架屏 -->
    <div v-if="loading && !results.length" class="scroll-area">
      <div v-for="i in 5" :key="i" class="skeleton-card">
        <n-skeleton animated text class="sk-line" />
        <n-skeleton animated text class="sk-line sk-line--short" />
        <n-skeleton animated height="26" :sharp="false" class="sk-row" />
      </div>
    </div>

    <!-- 空结果 -->
    <n-empty
      v-else-if="store.hasAnySource && !error && !results.length && lastKw"
      :description="emptyText"
      class="center-area scroll-area"
    />

    <!-- 结果列表：related 主列表 + weak（名字与关键词零文本交集）默认折叠 -->
    <div v-else-if="results.length" class="scroll-area">
      <div v-if="!tmdbKey.trim()" class="tmdb-hint flex-shrink-0">
        <span>在</span>
        <button class="tmdb-hint__link" @click="goSettings">设置 → TMDB 配置</button>
        <span>填写 API Key 可为结果匹配海报、中文标题与简介</span>
      </div>
      <template v-if="grouped.weak.length">
        <MagnetResultCard
          v-for="result in grouped.related"
          :key="result.key"
          :result="result"
          :meta="metas[result.key]"
          @download="onDownload"
        />
        <button
          class="weak-toggle"
          :aria-expanded="showWeak"
          @click="showWeak = !showWeak"
        >
          {{ showWeak ? '收起' : '展开' }} {{ grouped.weak.length }} 条与「{{ lastKw }}」文本不匹配的结果
        </button>
        <template v-if="showWeak">
          <MagnetResultCard
            v-for="result in grouped.weak"
            :key="result.key"
            :result="result"
            :meta="metas[result.key]"
            @download="onDownload"
          />
        </template>
      </template>
      <template v-else>
        <MagnetResultCard
          v-for="result in grouped.related"
          :key="result.key"
          :result="result"
          :meta="metas[result.key]"
          @download="onDownload"
        />
      </template>
      <div class="no-more">已展示 {{ results.length }} 条结果</div>
    </div>

    <!-- 加载中 / 未配置兜底占位（撑起滚动区高度） -->
    <div v-else class="scroll-area" />
  </div>
</template>

<style scoped>
.magnet-page {
  /* 固定头部 + 内部滚动，与 PanSearch 同构 */
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 24px 28px 0;
}

.search-row {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 700px;
  margin-bottom: 16px;
}
.search-input { flex: 1; }

.center-area {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
}

/* 内置聚合服务拉起态（与 PanSearch 同款） */
.provision-box {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--text-secondary);
}
.provision-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid color-mix(in oklab, var(--accent) 35%, transparent);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: magnet-provision-spin 0.7s linear infinite;
}
@keyframes magnet-provision-spin {
  to { transform: rotate(360deg); }
}
.error-actions { display: flex; gap: 6px; }

/* 未配置自建指引 */
.guide-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  max-width: 520px;
}
.guide-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
  text-align: left;
}
.guide-link {
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  font-size: inherit;
  font-weight: 600;
  color: var(--accent);
  text-decoration: none;
}
.guide-link:hover { text-decoration: underline; }
.guide-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 2px; }

/* 全局错误 */
.error-alert { max-width: 700px; margin-bottom: 12px; }
.error-body { display: flex; align-items: center; justify-content: space-between; gap: 12px; }

/* 源状态条 */
.source-bar {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.source-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: none;
  border: 1px solid var(--border);
  cursor: default;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  color: var(--text-secondary);
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
  white-space: nowrap;
}
.source-chip__state { opacity: 0.7; font-variant-numeric: tabular-nums; }
.source-chip--done { border-color: color-mix(in oklab, var(--success) 35%, transparent); }
.source-chip--pending { border-color: color-mix(in oklab, var(--accent) 35%, transparent); }
/* keepAlive 下新加入的目标（无本轮 state）：中性置灰，不可点 */
.source-chip--idle { opacity: 0.55; }
.source-chip--error {
  border-color: color-mix(in oklab, var(--danger) 45%, transparent);
  color: var(--danger);
  cursor: pointer;
}
.source-chip--error:hover { background: color-mix(in oklab, var(--danger) 10%, transparent); }
.source-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.source-chip:disabled:not(.source-chip--error) { opacity: 0.7; }

/* 搜索历史（与 PanSearch 同款交互） */
.search-history { max-width: 700px; margin-bottom: 20px; }
.history-label-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.history-label { font-size: 12px; color: var(--text-muted); }
.history-clear {
  background: none; border: none; cursor: pointer;
  font-size: 12px; color: var(--text-muted); padding: 2px 6px;
  border-radius: var(--radius-sm);
  transition: color 0.15s ease, background 0.15s ease;
}
.history-clear:hover { color: var(--text-primary); background: var(--bg-hover); }
.history-clear:focus-visible, .history-tag:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.history-tags { display: flex; flex-wrap: wrap; gap: 8px; }
.history-tag { cursor: pointer; }
.history-close {
  background: none; border: none; cursor: pointer; padding: 0 1px;
  margin-left: 4px; opacity: 0.4; font-size: 13px; line-height: 1;
  color: inherit; font-family: inherit;
  transition: opacity 0.12s ease;
}
.history-close:hover { opacity: 1; }
.history-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; opacity: 1; }

/* 计数列数字等宽（结果数 / 源进度） */
.result-count { font-variant-numeric: tabular-nums; font-size: 12px; color: var(--text-muted); }

/* 桌面/触屏通用：去掉双击缩放延迟 */
.guide-link, .source-chip, .history-clear, .history-close, .history-tag { touch-action: manipulation; }

/* 滚动区 + 结果流 */
.scroll-area {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 20px;
}

.no-more {
  display: flex;
  justify-content: center;
  padding: 10px 0 4px;
  font-size: 12px;
  color: var(--text-muted);
}

/* TMDB 未配置提示（结果区顶部一行，不打断浏览） */
.tmdb-hint {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 12px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
  font-size: 12px;
  color: var(--text-muted);
  margin-bottom: 12px;
}
.tmdb-hint__link {
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  font-size: 12px;
  color: var(--accent);
}
.tmdb-hint__link:hover { text-decoration: underline; }
.tmdb-hint__link:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 2px; }

/* 零相关结果折叠开关（与 filter-chip 同族样式） */
.weak-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: 1px dashed var(--border);
  border-radius: 999px;
  cursor: pointer;
  padding: 6px 14px;
  font-size: 12px;
  color: var(--text-muted);
  transition: border-color 0.15s ease, color 0.15s ease;
}
.weak-toggle:hover { border-color: var(--border-hover); color: var(--text-primary); }
.weak-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

/* 骨架屏（卡片形态与结果卡一致） */
.skeleton-card {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sk-line--short { width: 55%; }
.sk-row { width: 40%; align-self: flex-start; }

@media (prefers-reduced-motion: reduce) {
  .source-chip, .history-clear, .history-close { transition: none; }
  .provision-spinner { animation-duration: 1.6s; }
}
</style>
