<script setup lang="ts">
// 首页发现区块（批次 G）：60s 影视榜 / 豆瓣分类双源海报墙，点击条目 → 跨源搜索。
// 数据层在 @zplayer/shared/video/discover（契约 fixtures 实测落档）；本组件只做渲染与
// tab 编排（AGENTS：能力进组件/composable，勿回填 Home.vue）。
//
// 三条渲染纪律（审查 #2 + 用户「挡位置」反馈）：
// 1. 配源用户默认收起（store.collapsed）——一行入口 ~28px 不占首屏，点击展开才加载；
//    未配源空态（variant=empty）始终展开当首屏内容；
// 2. 加载失败且无条目时**整块不渲染**（含 header——静默隐藏，不做重试风暴）；
//    收起态不发起请求，也就无所谓失败——header 即发现入口；
// 3. TV：卡片/tab 挂 data-tv-focus；「换源」深链 desktop 专属（TV Settings 无 discover
//    section，settingsNavigation capability 判定，Home.vue onboardSecondaryLinks 同款先例）。
import { computed, onMounted, reactive, ref, watch } from 'vue'
import TabBar from './TabBar.vue'
import { NSkeleton } from 'naive-ui'
import {
  DISCOVER_BOARDS,
  DISCOVER_DOUBAN_TAGS,
  DISCOVER_SOURCE_NAMES,
  useDiscover,
  useDiscoverStore,
} from '@zplayer/shared/video'
import type { DiscoverBoardId, DiscoverItem } from '@zplayer/shared/video'
import { getAppPlatform } from '@zplayer/app-core/platform/context'

defineOptions({ name: 'DiscoverRail' })

const props = defineProps<{
  /** 空态首屏版：忽略收起偏好，始终展开当首屏内容 */
  variant?: 'home' | 'empty'
}>()

const store = useDiscoverStore()
const { items, loading, error, load } = useDiscover()

const isDouban = computed(() => store.source === 'douban')
/** 空态强制展开；常态吃 store.collapsed（默认收起） */
const expanded = computed(() => props.variant === 'empty' ? true : !store.collapsed)

/**
 * 整块渲染门：**收起态零渲染**（入口由 Home.vue 放进 PageHeader 右侧——用户反馈
 * 「入口再隐蔽一点」：正文一行都不要占，收起时发现只活在 header 小按钮里）；
 * 展开态 = 有内容或加载中才渲染，失败静默消失（审查 #2）。
 */
const sectionVisible = computed(() =>
  expanded.value && (loading.value || items.value.length > 0),
)

/** 展开才加载（收起态零网络）；空态 mount 即载 */
watch(expanded, (v) => {
  if (v) void load()
}, { immediate: true })

/** 展开态下切 tab / 换推荐源 / 换豆瓣 type·tag → 重载（收起态不吃网络，展开时由上面的 watcher 补载） */
watch(
  () => [store.source, store.boardId, store.doubanType, store.doubanTag] as const,
  () => {
    if (expanded.value) void load()
  },
)

// ─── tab 行（computed 收窄：TabBar emits string，store 是字面量联合——审查 #6）───
const boardTabs = computed(() =>
  DISCOVER_BOARDS.map(b => ({ key: b.id, label: b.label })),
)
const activeBoard = computed({
  get: () => store.boardId,
  set: (v: string) => {
    const meta = DISCOVER_BOARDS.find(b => b.id === v)
    if (meta) store.boardId = meta.id
  },
})

const doubanTypeTabs = [
  { key: 'movie', label: '电影' },
  { key: 'tv', label: '剧集' },
] as const

const doubanTagTabs = computed(() =>
  DISCOVER_DOUBAN_TAGS[store.doubanType].map(t => ({ key: t, label: t })),
)
const activeDoubanTag = computed({
  get: () => store.doubanTag,
  set: (v: string) => {
    if (DISCOVER_DOUBAN_TAGS[store.doubanType].includes(v)) store.doubanTag = v
  },
})

/** 换豆瓣 type 时 tag 钳到新 type 的词表首位（跨 type 词不存在） */
function setDoubanType(type: 'movie' | 'tv') {
  if (store.doubanType === type) return
  store.doubanType = type
  if (!DISCOVER_DOUBAN_TAGS[type].includes(store.doubanTag))
    store.doubanTag = DISCOVER_DOUBAN_TAGS[type][0]!
}

// ─── 交互 ───

function toggleCollapsed() {
  store.collapsed = !store.collapsed
}

/** 点击条目 → 跨源搜索（发现层只供片名，片源走用户配的源——批次 B 聚合） */
function searchFor(item: DiscoverItem) {
  const target = `/search?q=${encodeURIComponent(item.title)}`
  window.dispatchEvent(new CustomEvent('zplayer-nav', { detail: target }))
}

/** 「换源」深链 desktop 专属：TV Settings 无 discover section（审查 #4）——
 *  走 app-core capability（settingsNavigation），不再嗅探 Electron 全局 */
const canOpenSettings = getAppPlatform().settingsNavigation === true
function goDiscoverSettings() {
  window.dispatchEvent(new CustomEvent('zplayer-nav', { detail: '/settings?section=discover' }))
}

// ─── 封面防盗链回退链：原图（desktop webRequest 注 Referer）→ 60s 图代理 → 占位 ───
// 失败标记按 cover URL 键控（同名不同剧不串台，审查 #8），items 变更即重置（跨榜单不残留）。
const coverFailed = reactive(new Set<string>())
watch(() => items.value, () => coverFailed.clear())

function coverSrcOf(item: DiscoverItem): string | undefined {
  if (!item.cover || coverFailed.has(item.cover)) {
    // 原图失败/缺失 → 代理（代理也失败过则 undefined 走占位，审查 #3 两级回退）
    return item.coverProxy && !coverFailed.has(item.coverProxy)
      ? getAppPlatform().imageUrl(item.coverProxy)
      : undefined
  }
  return getAppPlatform().imageUrl(item.cover)
}

function onCoverError(item: DiscoverItem) {
  // 判断当前渲染的是哪一级：原图没失败过 → 标原图；已标过 → 这次挂的是代理
  if (item.cover && !coverFailed.has(item.cover)) coverFailed.add(item.cover)
  else if (item.coverProxy) coverFailed.add(item.coverProxy)
}

/** 副标题行：豆瓣分类集数 > 60s 周榜年份行 > 百度热度 */
function metaLine(item: DiscoverItem): string {
  return item.episodesInfo || item.subtitle || item.hotDesc || ''
}

const SKELETON_COUNT = 8
// error 供模板失败态兜底（当前策略是整块隐藏，读一下防 unused 警告）
void error
</script>

<template>
  <section v-if="sectionVisible" class="discover" :class="{ empty: props.variant === 'empty' }">
    <header class="discover-head">
      <div class="discover-title-row">
        <span class="discover-kicker">发现</span>
        <span class="discover-src">{{ DISCOVER_SOURCE_NAMES[store.source] }}</span>
        <button
          v-if="canOpenSettings"
          class="discover-switch"
          data-tv-focus
          title="切换推荐源 / 关闭发现区块"
          @click="goDiscoverSettings"
        >换源</button>
        <!-- 收起入口在 Home.vue 的 PageHeader 右侧（正文零占用）；此处只保留展开态的「收起」 -->
        <button
          v-if="props.variant !== 'empty'"
          class="discover-toggle"
          data-tv-focus
          title="收起发现区块（入口回到右上角）"
          @click="toggleCollapsed"
        >收起 ▴</button>
      </div>

      <template v-if="expanded">
        <!-- douban 源：type 两键 + tag 行 -->
        <div v-if="isDouban" class="discover-type-row">
          <button
            v-for="t in doubanTypeTabs"
            :key="t.key"
            class="discover-type-btn"
            :class="{ active: store.doubanType === t.key }"
            data-tv-focus
            @click="setDoubanType(t.key)"
          >{{ t.label }}</button>
          <TabBar class="discover-tag-bar" :tabs="doubanTagTabs" v-model="activeDoubanTag" />
        </div>
        <TabBar v-else class="discover-board-bar" :tabs="boardTabs" v-model="activeBoard" />
      </template>
    </header>

    <template v-if="expanded">
      <!-- 骨架 -->
      <div v-if="loading && !items.length" class="discover-rail">
        <div v-for="i in SKELETON_COUNT" :key="i" class="discover-card">
          <n-skeleton animated height="0" :sharp="false" style="padding-bottom: 134%;" class="discover-cover-sk" />
          <n-skeleton animated text class="discover-text-sk" />
        </div>
      </div>

      <!-- 有条目才渲染海报墙（整块可见性已在 sectionVisible 收口） -->
      <div v-else-if="items.length" class="discover-rail">
        <button
          v-for="item in items"
          :key="`${item.rank}-${item.title}`"
          class="discover-card"
          data-tv-focus
          :title="`${item.title}${item.rating ? ` · 豆瓣 ${item.rating}` : ''}`"
          @click="searchFor(item)"
        >
          <div class="discover-cover-wrap">
            <img
              v-if="coverSrcOf(item)"
              class="discover-cover"
              :src="coverSrcOf(item)"
              alt=""
              loading="lazy"
              @error="onCoverError(item)"
            >
            <div v-else class="discover-cover-ph"><span>{{ item.title.slice(0, 1) }}</span></div>
            <span class="discover-rank" :class="{ top: item.rank <= 3 }">{{ item.rank }}</span>
            <span v-if="item.rating" class="discover-rating">{{ item.rating.toFixed(1) }}</span>
            <span v-else-if="item.hotDesc" class="discover-hot">{{ item.hotDesc }}</span>
          </div>
          <span class="discover-name">{{ item.title }}</span>
          <span v-if="metaLine(item)" class="discover-meta">{{ metaLine(item) }}</span>
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.discover {
  flex-shrink: 0;
  padding: 4px 0 10px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 12px;
}
.discover.empty { padding: 10px 0 4px; border-bottom: none; margin-bottom: 0; }

.discover-head { display: flex; flex-direction: column; gap: 6px; margin-bottom: 10px; }
.discover-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.discover-kicker {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.discover-src { font-size: 11.5px; color: var(--text-secondary); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.discover-switch, .discover-toggle {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
  background: none;
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 2px 10px;
  cursor: pointer;
  font-family: inherit;
  transition: all 0.15s;
  margin-left: auto;
}
.discover-toggle { margin-left: 0; }
.discover-switch:hover, .discover-switch.tv-focused,
.discover-toggle:hover, .discover-toggle.tv-focused { color: var(--accent); border-color: var(--accent); }

.discover-type-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.discover-type-btn {
  flex-shrink: 0;
  font-size: 11.5px;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  font-family: inherit;
  transition: all 0.15s;
}
.discover-type-btn.active { color: var(--accent); border-color: var(--accent); background: var(--accent-bg, transparent); }
.discover-type-btn:hover, .discover-type-btn.tv-focused { color: var(--text-primary); }
.discover-tag-bar { flex: 1; min-width: 0; }
.discover-board-bar { max-width: 100%; }

.discover-rail {
  display: flex;
  gap: 12px;
  overflow-x: auto;
  padding-bottom: 6px;
  scroll-snap-type: x proximity;
}
.discover-rail::-webkit-scrollbar { height: 4px; }
.discover-rail::-webkit-scrollbar-thumb { background: var(--border); border-radius: 2px; }

.discover-card {
  flex-shrink: 0;
  width: 128px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  border: none;
  background: none;
  padding: 0;
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  scroll-snap-align: start;
}
.discover-cover-wrap { position: relative; width: 100%; border-radius: var(--radius-md); overflow: hidden; background: var(--bg-elevated); }
.discover-cover { display: block; width: 100%; aspect-ratio: 2 / 3; object-fit: cover; }
.discover-cover-ph {
  width: 100%;
  aspect-ratio: 2 / 3;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-bg, rgba(124, 111, 240, 0.1));
  color: var(--accent);
  font-size: 22px;
  font-weight: 700;
}
.discover-rank {
  position: absolute;
  top: 6px;
  left: 6px;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.62);
  color: rgba(255, 255, 255, 0.88);
  font-size: 12px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  backdrop-filter: blur(4px);
}
.discover-rank.top { color: #ffd43b; }
.discover-rating {
  position: absolute;
  bottom: 6px;
  right: 6px;
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(0, 0, 0, 0.62);
  color: #ffd43b;
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.discover-hot {
  position: absolute;
  bottom: 6px;
  right: 6px;
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(0, 0, 0, 0.62);
  color: rgba(255, 255, 255, 0.85);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.discover-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.discover-meta {
  font-size: 10.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.discover-card:hover .discover-cover, .discover-card.tv-focused .discover-cover { filter: brightness(1.08); }
.discover-card:hover .discover-name { color: var(--accent); }

.discover-cover-sk { display: block; width: 100%; border-radius: var(--radius-md); }
.discover-text-sk { padding-top: 6px; }
</style>
