<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { BackgroundResponse, SearchHit, TabStatusReply } from '../shared/messages'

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
</script>

<template>
  <div class="popup">
    <div class="head">
      <span class="brand">zplayer</span>
      <button class="ghost" title="添加 / 管理 CMS 源与 TVBox 订阅" @click="openOptions">⚙ 源管理 / 加源</button>
    </div>

    <div v-if="pageStatusLoading" class="page-status loading">检测当前页…</div>
    <div v-else-if="pageStatus?.recognition" class="page-status">
      <div class="page-title">《{{ pageStatus.recognition.title }}》{{ pageStatus.recognition.episode ? ` 第${pageStatus.recognition.episode}集` : '' }}</div>
      <button v-if="!pageStatus.overlayActive" class="takeover" :disabled="takingOver" @click="takeoverCurrentPage">
        {{ takingOver ? '接管中…' : '接管当前页' }}
      </button>
      <span v-else class="active-mark">已接管</span>
    </div>
    <div v-else class="page-status muted">当前页未识别出剧集内容</div>

    <form class="searchbar" @submit.prevent="doSearch">
      <input v-model="keyword" type="search" placeholder="搜剧名 / 电影…" />
      <button type="submit" :disabled="searching || !keyword.trim()">{{ searching ? '…' : '搜索' }}</button>
    </form>
    <p v-if="status" class="status">
      {{ status }}
      <a v-if="noSources" class="add-src-link" href="#" @click.prevent="openOptions">去加源 →</a>
    </p>
    <ul class="results">
      <li v-for="hit in hits" :key="hit.siteId + hit.video.id">
        <img v-if="hit.video.pic" :src="hit.video.pic" loading="lazy" alt="" />
        <div class="meta">
          <p class="name">{{ hit.video.name }}</p>
          <p class="sub">
            <span class="src">{{ hit.siteName }}</span>
            <span v-if="hit.video.year">{{ hit.video.year }}</span>
            <span v-if="hit.video.last" class="last">{{ hit.video.last }}</span>
          </p>
        </div>
      </li>
    </ul>
    <p v-if="!searching && !status" class="empty">聚合搜索你的全部 CMS 源<br /><a class="add-src-link" href="#" @click.prevent="openOptions">还没有源？去源管理添加 →</a></p>
  </div>
</template>

<style scoped>
.popup { width: 340px; max-height: 540px; overflow-y: auto; font-size: 13px; padding: 10px; }
.head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.brand { font-weight: 700; }
.page-status { display: flex; align-items: center; gap: 8px; padding: 8px 10px; margin-bottom: 8px;
  background: #f0f4fa; border-radius: 6px; }
.page-status.loading, .page-status.muted { color: #999; justify-content: center; font-size: 12px; }
.page-title { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.takeover { all: unset; cursor: pointer; background: #1a4d8f; color: #fff; border-radius: 999px; padding: 4px 12px; font-size: 12px; font-weight: 600; }
.takeover:disabled { opacity: .5; }
.active-mark { color: #1a7f37; font-size: 12px; font-weight: 600; }
.searchbar { display: flex; gap: 6px; }
.searchbar input { flex: 1; min-width: 0; }
button { cursor: pointer; }
button:disabled { opacity: .5; cursor: default; }
.ghost { all: unset; cursor: pointer; background: #1a4d8f; color: #fff; border-radius: 999px;
  padding: 4px 12px; font-size: 12px; font-weight: 600; }
.ghost:hover { background: #2260b3; }
.add-src-link { color: #1a4d8f; font-weight: 600; margin-left: 6px; white-space: nowrap; }
.status { color: #888; margin: 8px 0 4px; }
.results { list-style: none; margin: 0; padding: 0; }
.results li { display: flex; gap: 8px; padding: 6px 0; border-bottom: 1px solid #eee; }
.results img { width: 45px; height: 60px; object-fit: cover; border-radius: 3px; flex: none; }
.meta { min-width: 0; }
.name { margin: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sub { margin: 4px 0 0; color: #999; font-size: 12px; display: flex; gap: 6px; flex-wrap: wrap; }
.src { color: #4b7bec; }
.empty { color: #aaa; text-align: center; margin-top: 24px; }
</style>
