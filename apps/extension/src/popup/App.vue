<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { BackgroundResponse, SearchHit, TabStatusReply } from '../shared/messages'
import { naiveTheme, naiveThemeOverrides } from '../theme'
import {
  NButton,
  NConfigProvider,
  NEmpty,
  NIcon,
  NInput,
  NTag,
  darkTheme,
} from 'naive-ui'
import {
  DesktopOutline,
  PlayCircleOutline,
  SearchOutline,
  SettingsOutline,
} from '@vicons/ionicons5'

const keyword = ref('')
const searching = ref(false)
const hits = ref<SearchHit[]>([])
const status = ref('')
const sourceCount = ref(0)
// 「还没有可用源」态：状态行追加可点的「去加源 →」直达 options
const noSources = computed(() => status.value.includes('还没有可用源'))

// 当前页接管状态（popup 第二入口，批3）
const pageStatus = ref<TabStatusReply | null>(null)
const pageStatusLoading = ref(true)
const takingOver = ref(false)

onMounted(async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (tab?.id != null) {
      const reply: TabStatusReply | undefined = await chrome.tabs.sendMessage(tab.id, { type: 'get-status' }).catch(() => undefined)
      if (reply) pageStatus.value = reply
    }
  }
  catch { /* 无 tab / 无 content script（如 chrome:// 页） */ }
  finally {
    pageStatusLoading.value = false
  }
})

async function takeoverCurrentPage() {
  if (takingOver.value) return
  takingOver.value = true
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (tab?.id != null) await chrome.tabs.sendMessage(tab.id, { type: 'takeover' }).catch(() => undefined)
    window.close()
  }
  finally {
    takingOver.value = false
  }
}

async function doSearch() {
  const kw = keyword.value.trim()
  if (!kw || searching.value) return
  searching.value = true
  status.value = '搜索中…'
  hits.value = []
  try {
    const resp: BackgroundResponse = await chrome.runtime.sendMessage({ type: 'search', keyword: kw })
    if (!resp?.ok || !('hits' in resp)) {
      status.value = `搜索失败：${resp?.ok === false ? resp.error : '未知错误'}`
      return
    }
    hits.value = resp.hits
    sourceCount.value = resp.sourceCount
    status.value = resp.hits.length
      ? `${resp.sourceCount} 个源 · ${resp.hits.length} 条结果${resp.timedOut ? '（部分源超时）' : ''}`
      : resp.sourceCount === 0
        ? '还没有可用源，去设置里加源'
        : `0 条结果（${resp.sourceCount} 个源）`
  }
  catch (err) {
    status.value = `搜索失败：${err instanceof Error ? err.message : String(err)}`
  }
  finally {
    searching.value = false
  }
}

function openOptions() {
  chrome.runtime.openOptionsPage()
}

// 结果双途径打开：先 resolve-play 解析直链（search 命中只有 id，无直链），再
// ▶ 浏览器新标签页全页播放器播放 / 🖥 桌面端深链接力。解析失败如实显示在状态行。
const resolving = ref(false)
async function openHit(hit: SearchHit, target: 'browser' | 'desktop') {
  if (resolving.value) return
  resolving.value = true
  status.value = `解析直链中…（${hit.video.name}）`
  try {
    const resp: BackgroundResponse = await chrome.runtime.sendMessage({ type: 'resolve-play', siteId: hit.siteId, videoId: hit.video.id })
    if (!resp?.ok || !('kind' in resp) || resp.kind !== 'resolve-play') {
      status.value = `解析失败：${resp && resp.ok === false ? resp.error : '未知错误'}`
      return
    }
    const url = encodeURIComponent(resp.url)
    const name = encodeURIComponent(resp.name || hit.video.name)
    if (target === 'browser') {
      await chrome.tabs.create({ url: chrome.runtime.getURL(`src/player/index.html?url=${url}&name=${name}`) })
    }
    else {
      location.href = `zplayer://play?url=${url}&name=${name}`
    }
    window.close()
  }
  catch (err) {
    status.value = `解析失败：${err instanceof Error ? err.message : String(err)}`
  }
  finally {
    resolving.value = false
  }
}
</script>

<template>
  <n-config-provider :theme="darkTheme" :theme-overrides="naiveThemeOverrides" class="popup-provider">
    <div class="popup">
      <div class="atmo" aria-hidden="true"></div>

      <div class="head">
        <span class="brand-row">
          <svg class="wave" viewBox="0 0 44 12" aria-hidden="true">
            <polyline points="0,6 6,6 9,1 13,11 17,3 21,9 25,6 30,6 33,2 37,10 41,6 44,6" />
          </svg>
          <span class="brand">ZPLAYER</span>
        </span>
        <n-button size="tiny" quaternary title="添加 / 管理 CMS 源与 TVBox 订阅" @click="openOptions">
          <template #icon><n-icon><SettingsOutline /></n-icon></template>
          源管理
        </n-button>
      </div>

      <div v-if="pageStatusLoading" class="deck muted">检测当前页…</div>
      <div v-else-if="pageStatus?.recognition" class="deck rec" :class="{ corner: !pageStatus.overlayActive }">
        <div class="deck-info">
          <i class="led" :class="pageStatus.overlayActive ? 'on' : 'pulse'"></i>
          <div class="page-title">《{{ pageStatus.recognition.title }}》{{ pageStatus.recognition.episode ? ` 第${pageStatus.recognition.episode}集` : '' }}</div>
        </div>
        <n-button v-if="!pageStatus.overlayActive" size="small" type="primary" :disabled="takingOver" @click="takeoverCurrentPage">
          {{ takingOver ? '接管中…' : '接管当前页' }}
        </n-button>
        <n-tag v-else size="small" :bordered="false" type="success">已接管</n-tag>
      </div>
      <div v-else class="deck muted">当前页未识别出剧集内容</div>

      <form class="searchbar" @submit.prevent="doSearch">
        <n-input v-model:value="keyword" type="text" placeholder="搜剧名 / 电影…" class="mono" :input-props="{ enterkeyhint: 'search' }" @keyup.enter="doSearch" />
        <n-button type="primary" :loading="searching" :disabled="!keyword.trim()" @click="doSearch">
          <template #icon><n-icon><SearchOutline /></n-icon></template>
          搜索
        </n-button>
      </form>
      <p v-if="status" class="status" :class="{ err: status.startsWith('搜索失败') || status.startsWith('解析失败') }">
        {{ status }}
        <a v-if="noSources" class="link" href="#" @click.prevent="openOptions">去加源 →</a>
      </p>
      <ul class="results">
        <li v-for="hit in hits" :key="hit.siteId + hit.video.id">
          <img v-if="hit.video.pic" :src="hit.video.pic" loading="lazy" alt="" />
          <div class="meta">
            <p class="name">{{ hit.video.name }}</p>
            <p class="sub">
              <span class="src">{{ hit.siteName }}</span>
              <span v-if="hit.video.year" class="mono">{{ hit.video.year }}</span>
              <span v-if="hit.video.last" class="last">{{ hit.video.last }}</span>
            </p>
          </div>
          <div class="acts">
            <n-button size="tiny" quaternary title="解析直链并在浏览器新标签页播放" :disabled="resolving" @click="openHit(hit, 'browser')">
              <template #icon><n-icon><PlayCircleOutline /></n-icon></template>
            </n-button>
            <n-button size="tiny" quaternary title="解析直链并交给桌面端播放" :disabled="resolving" @click="openHit(hit, 'desktop')">
              <template #icon><n-icon><DesktopOutline /></n-icon></template>
            </n-button>
          </div>
        </li>
      </ul>
      <div v-if="!searching && !status" class="empty">
        <svg class="wave big" viewBox="0 0 44 12" aria-hidden="true"><polyline points="0,6 6,6 9,1 13,11 17,3 21,9 25,6 30,6 33,2 37,10 41,6 44,6" /></svg>
        <p>聚合搜索你的全部 CMS 源</p>
        <a class="link" href="#" @click.prevent="openOptions">还没有源？去源管理添加 →</a>
      </div>
      <n-empty v-if="!searching && status && !hits.length && !noSources" :description="status" size="small" class="mt-3" />
    </div>
  </n-config-provider>
</template>

<style scoped>
/* 午夜调谐台：控件走 Naive UI（dark + 主题覆盖），品牌波形成分与布局保留手写 */
.popup {
  --line: #1b2836; --line2: #24344a;
  --fg: #dde7f0; --fg-dim: #8fa1b3; --fg-faint: #6b7f94;
  --cyan: #56d4ff; --amber: #ffb454; --green: #3ddc84; --red: #ff6b6b;
  position: relative; width: 340px; max-height: 560px; overflow-y: auto;
  color: var(--fg); background: #070b10; padding: 12px;
  font: 13px/1.6 system-ui, 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
}
.mono { font-family: 'Cascadia Mono', 'Cascadia Code', Consolas, monospace; }
.atmo { position: fixed; inset: 0; pointer-events: none;
  background: radial-gradient(300px 140px at 50% -40px, rgba(86, 212, 255, .1), transparent 70%); }
.head, .deck, .searchbar, .status, .results, .empty { position: relative; }

.head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.brand-row { display: flex; align-items: center; gap: 8px; }
.wave { width: 34px; height: 10px; stroke: var(--cyan); stroke-width: 1.5; fill: none; opacity: .85; }
.wave.big { width: 72px; height: 20px; opacity: .6; }
.brand { font-family: 'Cascadia Mono', Consolas, monospace; font-size: 10.5px; font-weight: 600;
  letter-spacing: .22em; color: var(--fg-faint); }

.deck { display: flex; align-items: center; gap: 8px; padding: 10px 12px; margin-bottom: 10px;
  background: #0c131b; border: 1px solid var(--line); border-radius: 4px; position: relative; }
.deck.rec.corner::before { content: ''; position: absolute; top: -1px; left: -1px; width: 12px; height: 12px;
  border-top: 2px solid var(--cyan); border-left: 2px solid var(--cyan); }
.deck.muted { justify-content: center; color: var(--fg-faint); font-size: 12px; }
.deck-info { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; }
.page-title { font-weight: 700; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.led { width: 7px; height: 7px; border-radius: 50%; background: #2a3644; flex: none; }
.led.on { background: var(--green); }
.led.pulse { background: var(--cyan); animation: breathe 1.6s ease-in-out infinite; }
@keyframes breathe { 50% { opacity: .45; } }
.active-mark { color: var(--green); font-size: 12px; font-weight: 700; letter-spacing: .06em; flex: none; }

.searchbar { display: flex; gap: 6px; }
.searchbar :deep(.n-input) { flex: 1; }

.status { color: var(--fg-dim); margin: 10px 0 4px; font-size: 12px;
  border-left: 2px solid var(--line2); padding-left: 9px; }
.status.err { color: var(--red); border-left-color: var(--red); }
.link { color: var(--cyan); font-weight: 600; margin-left: 6px; white-space: nowrap; text-decoration: none; }
.link:hover { text-decoration: underline; }

.results { list-style: none; margin: 8px 0 0; padding: 0; }
.results li { display: flex; gap: 10px; padding: 8px 6px; border-bottom: 1px solid rgba(27, 40, 54, .5);
  transition: background .12s, box-shadow .12s; }
.results li:hover { background: rgba(86, 212, 255, .045); box-shadow: inset 2px 0 0 var(--cyan); }
.results img { width: 44px; height: 59px; object-fit: cover; border-radius: 2px; flex: none;
  border: 1px solid var(--line); background: #0c131b; }
.meta { min-width: 0; flex: 1; align-self: center; }
.name { margin: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sub { margin: 4px 0 0; color: var(--fg-faint); font-size: 11.5px; display: flex; gap: 7px; flex-wrap: wrap; }
.src { color: var(--cyan); }
.last { color: var(--amber); }
.acts { display: flex; flex-direction: column; gap: 2px; align-self: center; flex: none; }

.empty { text-align: center; margin-top: 18px; padding: 14px 0 10px; border: 1px dashed var(--line2); border-radius: 4px; }
.empty p { color: var(--fg-faint); margin: 6px 0; }
.empty .link { margin: 0; }
.mt-3 { margin-top: 12px; }
</style>
