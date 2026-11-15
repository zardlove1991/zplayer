<script setup lang="ts">
// 磁力搜索页（redesign 收编顶栏）：标题与搜索上收顶栏（pageNav.search 缝注册 MagnetSearchField，
// 状态单例共享），页面只剩 源 chips（状态点 + 计数，失败可点重试）+ BT 结果行卡。
// 数据面沿用 useTorrentSearch（竞态守卫/逐源重试）+ TMDB 增强 + 相关性分组，本页只做视图编排。
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NAlert, NEmpty, NSkeleton, NTag } from 'naive-ui'
import {
  magnetFromInfohash, TORRENT_SOURCE_KIND_LABELS, resolveWebMagnet, shouldEnrichResult,
  splitTorrentResultsByRelevance, useTorrentMeta, useTorrentSearch, useTorrentSearchStore,
} from '@zplayer/shared/torrent-search'
import type { TorrentSearchResult } from '@zplayer/shared/torrent-search'
import type { TorrentSourceState } from '@zplayer/shared/torrent-search'
import { useSettingStore } from '@zplayer/shared/video'
import { addTorrent } from '@/composables/useTorrentPlayer'
import { useBuiltinPanService } from '@/composables/useBuiltinPanService'
import { getDesktopPlatform } from '@/platform/current'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import MagnetResultCard from '@/components/magnet/MagnetResultCard.vue'
import MagnetSearchField from '@/components/magnet/MagnetSearchField.vue'

defineOptions({ name: 'MagnetSearch' })

const router = useRouter()
const store = useTorrentSearchStore()
const settingStore = useSettingStore()
const {
  keyword, loading, error, results, lastKw, sourceStates,
  search, retrySource,
} = useTorrentSearch()

// ── 顶栏面包屑 + 搜索（topBarNavigation 缝）：KeepAlive 页 mounted/activated 双写 ──
function syncPageNav() {
  setPageNav({ title: '磁力搜索', search: MagnetSearchField })
}
onMounted(syncPageNav)
onActivated(syncPageNav)
onDeactivated(() => clearPageNav())
onBeforeUnmount(() => clearPageNav())

// TMDB 元数据增强：key 用户自配（设置 → TMDB 配置），缺失时卡片回退纯种子信息 + 引导提示。
// 只增强与关键词文本相关的结果（全 token 命中或带 imdbId）——零相关结果配上海报反而放大错配感
const tmdbKey = computed(() => settingStore.tmdbApiKey)
const { metas, ensureMeta } = useTorrentMeta(() => tmdbKey.value)

// 相关性分组：related 主列表 / weak（名字与关键词零文本交集）默认折叠——
// pansou 的 TG 全文搜索常返回「消息里提到过关键词」的磁力，挂着不折叠会淹没真正相关的结果
const grouped = computed(() => splitTorrentResultsByRelevance(results.value, lastKw.value))
const showWeak = ref(false)
watch(results, (list, old) => {
  // S-2 审核修复：原位回写（两跳解析补 magnetURI）长度与首 key 都不变，不重置 showWeak/不重复 ensureMeta；
  // 新搜索/重试落地（长度或首 key 变化）才重置
  const isNewBatch = !old || list.length !== old.length || list[0]?.key !== old[0]?.key
  if (!isNewBatch) return
  showWeak.value = false
  if (list.length) ensureMeta(grouped.value.related.filter(r => shouldEnrichResult(r, lastKw.value)))
})

// 内置聚合源开箱即用：挂载时未配置 pansou 服务（或已是内置地址段）则自动拉起，
// 与网盘搜索页共用同一实例与拉起逻辑
const { provisioning, provisionFailed, provision, provisionOnMount } = useBuiltinPanService()
provisionOnMount()

// 搜索触发（输入/回车）已上收顶栏字段组件（MagnetSearchField，状态单例共享）

function goSettings() {
  router.push('/settings?section=magnet-search')
}

/** 全零命中引导：视频聚合搜索支持 ?q= 深链（中文资源覆盖远好于磁力通道） */
function goVideoSearch() {
  if (!lastKw.value.trim()) return
  router.push({ path: '/search', query: { q: lastKw.value.trim() } })
}

/** 系统默认浏览器打开（Electron IPC，未注入时降级 window.open，同 PanGroupCard） */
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

// ── 两跳懒解析（web 源 rule.parser.nextStep）：复制/下载时才抓详情页取磁力 ──
// S-1 审核修复：在途解析登记共享 Promise（同 key 双击两击拿到同一结果），不再把第二击拒成「解析失败」
const resolvingPromises = ref<Record<string, Promise<string | null>>>({})

/** 需要解析则解析，否则直取；成功回写 results 里对应条目的 magnetURI（下次直取） */
function resolveMagnetIfNeeded(result: TorrentSearchResult): Promise<string | null> {
  if (result.magnetURI) return Promise.resolve(result.magnetURI)
  // P1-1 审核修复：仅 infoHash 无 magnetURI 的 web 结果（downloadable=true 但列表页不给磁力）
  // 直接合成最小 magnet（与 torznab/apibay 同语义），不再误入「解析失败」分支
  if (result.infoHash) return Promise.resolve(magnetFromInfohash(result.infoHash, result.name) ?? null)
  const source = store.sources.find(s => s.id === result.sourceId)
  if (!source || source.kind !== 'web' || !source.rule?.parser.nextStep || !result.pageUrl) return Promise.resolve(null)
  const existing = resolvingPromises.value[result.key]
  if (existing) return existing
  const promise = (async () => {
    try {
      const magnet = await resolveWebMagnet({ rule: source.rule!, baseURL: source.baseURL }, result)
      if (magnet) {
        results.value = results.value.map(r => (r.key === result.key ? { ...r, magnetURI: magnet } : r))
      }
      return magnet
    }
    finally {
      const next = { ...resolvingPromises.value }
      delete next[result.key]
      resolvingPromises.value = next
    }
  })()
  resolvingPromises.value = { ...resolvingPromises.value, [result.key]: promise }
  return promise
}

async function onCopy(result: TorrentSearchResult) {
  const magnet = await resolveMagnetIfNeeded(result)
  if (!magnet) {
    showToast({ title: '磁力解析失败（详情页不可达或已变化）' })
    return
  }
  try {
    await navigator.clipboard.writeText(magnet)
    showToast({ title: '已复制磁力链接' })
  }
  catch {
    showToast({ title: '复制失败，请检查系统剪贴板权限' })
  }
}

// ── 磁力 → 接入既有磁力下载链路（rarest 策略：吞吐优先批量下载，与网盘搜索磁力行一致）──
async function onDownload(result: TorrentSearchResult) {
  // S-3 审核修复：legacyServices 是 torrent-service 所在的 legacy 桥能力位，Tauri 壳未接下载链路
  if (!getDesktopPlatform().capabilities.legacyServices) {
    showToast({ title: '当前壳不支持磁力下载（Tauri 壳下载链路未接）' })
    return
  }
  const magnet = await resolveMagnetIfNeeded(result)
  if (!magnet) {
    showToast({ title: '磁力解析失败（详情页不可达或已变化）' })
    return
  }
  try {
    await addTorrent({ magnetURI: magnet }, { strategy: 'rarest' })
    showToast({ title: '已加入磁力下载' })
  }
  catch (err) {
    showToast({ title: err instanceof Error ? `添加失败：${err.message}` : '添加失败' })
  }
}

// ── 源状态 chips（redesign）：状态点 + 名称 + 计数，失败源点击重试；kindLabel/失败原因走 title ──
// keepAlive 场景：搜索后在设置页增删源再返回，新目标没有本轮 state——显示
// 「未参与本次搜索」置灰，不能渲染成假 pending（永远等不到结果）。
// state 显式标注 | undefined：TS 的 const/字段沿用**初始化表达式的窄化类型**（比标注更窄），
// `state?.status ?? 'idle'` 直接推断会丢弃 'idle' 字面量 → 模板 idle 分支永远不可达
const sourceChips = computed(() => store.enabledTargets.map((src) => {
  const state: TorrentSourceState | undefined = sourceStates.value[src.id]
  return {
    id: src.id,
    name: src.name,
    kindLabel: TORRENT_SOURCE_KIND_LABELS[src.kind],
    // as 断言必须有：同上，窄化类型会丢弃 'idle' 字面量
    status: (state?.status ?? 'idle') as TorrentSourceState['status'] | 'idle',
    count: state?.count ?? 0,
    message: state?.message,
  }
}))
const doneCount = computed(() => sourceChips.value.filter(c => c.status === 'done').length)
const pendingCount = computed(() => sourceChips.value.length - doneCount.value)

/** 失败源优先收拢：失败 chips 常显（可重试），正常源收进状态 pill；展开看全部（单行横滚） */
const failedChips = computed(() => sourceChips.value.filter(c => c.status === 'error'))
const sourcesExpanded = ref(false)

/** 状态点语义色：done 绿 / pending accent / error 红 / idle 置灰 */
function chipDotClass(status: string): string {
  if (status === 'done') return 'dot--ok'
  if (status === 'error') return 'dot--bad'
  if (status === 'pending') return 'dot--pending'
  return 'dot--idle'
}

/** 页头状态胶囊（设计稿右上一格）：结果数 + 源完成进度，真实口径 */
const statusPill = computed(() => {
  if (!lastKw.value) return ''
  if (loading.value) return `搜索中 · ${doneCount.value}/${sourceChips.value.length} 个源完成`
  return `${results.value.length} 条结果 · ${doneCount.value}/${sourceChips.value.length} 个源完成`
})
const statusPillDotClass = computed(() => {
  if (loading.value || pendingCount.value > 0) return 'dot--pending'
  return 'dot--ok'
})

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
          <button class="alert-btn" @click="provision">重试</button>
          <button class="alert-btn" @click="goSettings">去设置</button>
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
            <button class="rz-cta" @click="goSettings">去设置添加专业搜索源</button>
          </div>
        </template>
      </n-empty>
    </div>

    <!-- 全局错误（仅「无可用源即搜索」这类打不开始的失败；单源错误走下方 chips） -->
    <n-alert
      v-if="store.hasAnySource && error"
      type="error"
      class="error-alert flex-shrink-0"
      :title="error.kind === 'config' ? '配置不完整' : '搜索失败'"
    >
      <div class="error-body">
        <span>{{ error.message }}</span>
        <button class="alert-btn primary" @click="goSettings">去设置</button>
      </div>
    </n-alert>

    <!-- 源状态条（有搜索动作时）：收起态只常显失败源 chips（可重试）+ 状态 pill + 展开钮；
         展开态全部 chips 单行横向滚动。31 源常态信息（N 条 · M/K 源完成）在状态 pill，不再三行铺满 -->
    <div v-if="store.hasAnySource && lastKw" class="source-bar flex-shrink-0" role="status" aria-live="polite">
      <!-- 收起态：失败源 chips（无失败源时 v-for 自然空渲染，无占位） -->
      <template v-if="!sourcesExpanded">
        <button
          v-for="chip in failedChips"
          :key="chip.id"
          class="src-chip"
          :class="[`src-chip--${chip.status}`]"
          :title="chip.status === 'error' ? `${chip.message ?? '搜索失败'}（点击重试）` : chip.kindLabel"
          :disabled="loading || chip.status !== 'error'"
          @click="retrySource(chip.id)"
        >
          <span class="chip-dot" :class="chipDotClass(chip.status)" />
          <span class="chip-name">{{ chip.name }}</span>
          <span class="chip-count" :class="{ 'has-count': chip.count > 0 }">
            {{ chip.status === 'pending' ? '搜索中…'
              : chip.status === 'done' ? `${chip.count} 条`
                : chip.status === 'idle' ? '未参与'
                  : '失败' }}
          </span>
        </button>
        <span class="head-spacer" />
        <span v-if="statusPill" class="status-pill" role="status" aria-live="polite">
          <span class="pill-dot" :class="statusPillDotClass" />
          {{ statusPill }}
        </span>
        <button class="src-toggle" :title="`查看全部 ${sourceChips.length} 个源状态`" @click="sourcesExpanded = true">
          全部 {{ sourceChips.length }} 源 <span class="toggle-caret">▾</span>
        </button>
      </template>
      <!-- 展开态：全部源 chips 单行横向滚动（chip 自带计数，status-pill 冗余不再显示） -->
      <template v-else>
        <div class="chip-scroll">
          <button
            v-for="chip in sourceChips"
            :key="chip.id"
            class="src-chip"
            :class="[`src-chip--${chip.status}`]"
            :title="chip.status === 'error' ? `${chip.message ?? '搜索失败'}（点击重试）` : chip.kindLabel"
            :disabled="loading || chip.status !== 'error'"
            @click="retrySource(chip.id)"
          >
            <span class="chip-dot" :class="chipDotClass(chip.status)" />
            <span class="chip-name">{{ chip.name }}</span>
            <span class="chip-count" :class="{ 'has-count': chip.count > 0 }">
              {{ chip.status === 'pending' ? '搜索中…'
                : chip.status === 'done' ? `${chip.count} 条`
                  : chip.status === 'idle' ? '未参与'
                    : '失败' }}
            </span>
          </button>
        </div>
        <span class="head-spacer" />
        <button class="src-toggle" @click="sourcesExpanded = false">收起 <span class="toggle-caret">▴</span></button>
      </template>
      <button class="add-src" title="添加 Torznab / torrents-csv 自建源" @click="goSettings">
        <svg class="add-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M5 12h14" />
          <path d="M12 5v14" />
        </svg>
        添加自建源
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
      <div v-for="i in 5" :key="i" class="skeleton-row">
        <n-skeleton animated height="44" width="44" :sharp="false" class="sk-tile" />
        <div class="sk-main">
          <n-skeleton animated text class="sk-line" />
          <n-skeleton animated text class="sk-line sk-line--short" />
        </div>
        <n-skeleton animated height="32" width="96" :sharp="false" class="sk-actions" />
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
        <!-- 全部零命中：明示「无直接匹配」——上游「无匹配热门兜底」不再伪装成主结果。
             中文资源在磁力通道结构性覆盖不足（TPB 英文库 + pansou 插件上游接连收费/失效），
             用户真实意图是看片 → 引导去覆盖最好的视频聚合搜索（支持 ?q= 深链）。 -->
        <div v-if="!grouped.related.length" class="no-match-hint">
          <span class="hint-text">
            没有与「{{ lastKw }}」文本直接匹配的结果——以下为搜索源返回的其余内容（多为源站无匹配时的热门兜底），可展开查看
          </span>
          <button class="hint-go" :title="`用视频聚合搜索「${lastKw}」`" @click="goVideoSearch">
            去视频搜索「{{ lastKw }}」→
          </button>
        </div>
        <MagnetResultCard
          v-for="result in grouped.related"
          :key="result.key"
          :result="result"
          :meta="metas[result.key]"
          :resolving="Boolean(resolvingPromises[result.key])"
          @copy="onCopy"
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
            :resolving="Boolean(resolvingPromises[result.key])"
            @copy="onCopy"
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
          :resolving="Boolean(resolvingPromises[result.key])"
          @copy="onCopy"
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
  padding: 20px 26px 0;
}

.head-spacer { flex: 1; }

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.pill-dot, .chip-dot { width: 6px; height: 6px; border-radius: 999px; flex-shrink: 0; }
.pill-dot.dot--ok { background: var(--success); }
.pill-dot.dot--bad { background: var(--danger); }
.pill-dot.dot--pending { background: var(--warning); }
.pill-dot.dot--idle { background: var(--text-muted); opacity: 0.4; }

/* === 源 chips === */
.source-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.src-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 13px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  cursor: default;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
  white-space: nowrap;
}
.src-chip--error {
  border-color: color-mix(in oklab, var(--danger) 45%, transparent);
  cursor: pointer;
}
.src-chip--error:hover { background: color-mix(in oklab, var(--danger) 10%, transparent); }
.src-chip--idle { opacity: 0.55; }
.src-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.src-chip:disabled:not(.src-chip--error) { opacity: 0.7; }
.chip-dot.dot--ok { background: var(--success); }
.chip-dot.dot--bad { background: var(--danger); }
.chip-dot.dot--pending { background: var(--warning); }
.chip-dot.dot--idle { background: var(--text-muted); opacity: 0.4; }
.chip-name { font-size: 12px; color: var(--text-muted); }
.chip-count {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.chip-count.has-count { color: var(--success); }
.add-src {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--accent-text);
  font-size: 11.5px;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-fast) var(--ease-out);
}
.add-src:hover { background: var(--accent-bg); }
.add-icon { width: 12px; height: 12px; }

/* 源状态条收拢/展开切换（与 src-chip/status-pill 同族） */
.src-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
  flex-shrink: 0;
  white-space: nowrap;
  transition: border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.src-toggle:hover { border-color: var(--border-hover); color: var(--text-primary); background: var(--bg-hover); }
.src-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.toggle-caret { font-size: 10px; opacity: 0.7; }
.chip-scroll {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 4px;
  scrollbar-width: thin;
}
.chip-scroll .src-chip { flex-shrink: 0; }
.chip-scroll::-webkit-scrollbar { height: 4px; }
.chip-scroll::-webkit-scrollbar-thumb { background: var(--border); border-radius: 999px; }

/* 内置聚合服务拉起态（与 PanSearch 同款） */
.center-area {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
}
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
.alert-btn {
  border: 1px solid var(--border);
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  padding: 3px 10px;
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.alert-btn:hover { border-color: var(--border-hover); color: var(--text-primary); }
.alert-btn.primary { border-color: color-mix(in oklab, var(--accent) 45%, transparent); color: var(--accent-text); }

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
.error-alert { margin-bottom: 12px; }
.error-body { display: flex; align-items: center; justify-content: space-between; gap: 12px; }

/* 搜索历史（与 PanSearch 同款交互） */
.search-history { margin-bottom: 20px; }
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

/* 桌面/触屏通用：去掉双击缩放延迟 */
.guide-link, .src-chip, .src-toggle, .history-clear, .history-close, .history-tag { touch-action: manipulation; }

/* 滚动区 + 结果流 */
.scroll-area {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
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

/* 全部零命中提示行（上游热门兜底不再伪装成主结果） */
.no-match-hint {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-muted);
}
.hint-text { flex: 1; min-width: 0; }
.hint-go {
  flex-shrink: 0;
  border: none;
  border-radius: 999px;
  padding: 5px 12px;
  background: var(--accent-bg);
  color: var(--accent-text);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: filter var(--duration-fast) var(--ease-out);
}
.hint-go:hover { filter: brightness(1.08); }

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

/* 骨架屏（行卡形态：瓷贴 + 两行 + 动作块） */
.skeleton-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 16px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
}
.sk-tile { flex-shrink: 0; }
.sk-main { flex: 1; display: flex; flex-direction: column; gap: 8px; }
.sk-line--short { width: 55%; }
.sk-actions { flex-shrink: 0; }

@media (prefers-reduced-motion: reduce) {
  .src-chip, .src-toggle, .history-clear, .history-close, .weak-toggle { transition: none; }
  .provision-spinner { animation-duration: 1.6s; }
}
</style>
