<script setup lang="ts">
import { ref } from 'vue'
import type { BackgroundResponse, SearchHit } from '../shared/messages'

const keyword = ref('')
const searching = ref(false)
const hits = ref<SearchHit[]>([])
const status = ref('')
const sourceCount = ref(0)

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
      <button class="ghost" title="源管理" @click="openOptions">源管理</button>
    </div>
    <form class="searchbar" @submit.prevent="doSearch">
      <input v-model="keyword" type="search" placeholder="搜剧名 / 电影…" autofocus />
      <button type="submit" :disabled="searching || !keyword.trim()">{{ searching ? '…' : '搜索' }}</button>
    </form>
    <p v-if="status" class="status">{{ status }}</p>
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
    <p v-if="!searching && !status" class="empty">聚合搜索你的全部 CMS 源</p>
  </div>
</template>

<style scoped>
.popup { width: 340px; max-height: 540px; overflow-y: auto; font-size: 13px; padding: 10px; }
.head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.brand { font-weight: 700; }
.searchbar { display: flex; gap: 6px; }
.searchbar input { flex: 1; min-width: 0; }
button { cursor: pointer; }
button:disabled { opacity: .5; cursor: default; }
.ghost { background: none; border: 1px solid #ccc; border-radius: 4px; padding: 2px 8px; }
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
