<script setup lang="ts">
import { ref } from 'vue'
import { NInput, NIcon, NSpin, NEmpty } from 'naive-ui'
import { SearchOutline } from '@vicons/ionicons5'
import { getAllMusicPlatforms, getMusicAdapter, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import SongItem from '@/components/music/SongItem.vue'

const player = useMusicPlayer()
const keyword = ref('')
const results = ref<MusicSong[]>([])
const loading = ref(false)
let debounceTimer: ReturnType<typeof setTimeout> | null = null

async function doSearch() {
  const kw = keyword.value.trim()
  if (!kw) { results.value = []; return }

  loading.value = true
  try {
    const platforms = getAllMusicPlatforms()
    const all = await Promise.allSettled(
      platforms.map(async (p) => {
        try {
          const adapter = getMusicAdapter(p.source)
          if (!adapter) return []
          return await adapter.search(kw)
        }
        catch { return [] }
      }),
    )
    const seen = new Set<string>()
    const merged: MusicSong[] = []
    for (const r of all) {
      if (r.status !== 'fulfilled') continue
      for (const s of r.value) {
        const key = `${s.source}:${s.id}`
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(s)
      }
    }
    results.value = merged
  }
  catch { results.value = [] }
  finally { loading.value = false }
}

function onInput() {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(doSearch, 400)
}

function playSong(song: MusicSong) {
  player.playSong(song)
}
</script>

<template>
  <div class="search-page">
    <h1 class="page-title">音乐搜索</h1>
    <n-input
      v-model:value="keyword"
      placeholder="搜索歌曲..."
      size="large"
      round
      clearable
      @input="onInput"
      @keyup.enter="doSearch"
    >
      <template #prefix><n-icon><SearchOutline /></n-icon></template>
    </n-input>
    <div class="search-result">
      <n-spin :show="loading">
        <div v-if="results.length" class="song-list">
          <SongItem
            v-for="(s, i) in results" :key="`${s.source}:${s.id}`"
            :song="s" :index="i + 1" show-cover
            @play="playSong"
          />
        </div>
        <n-empty v-else-if="!loading && keyword" description="未找到结果" style="margin-top: 60px" />
      </n-spin>
    </div>
  </div>
</template>

<style scoped>
.search-page { padding: 24px; max-width: 800px; }
.page-title { font-size: 22px; font-weight: 600; margin-bottom: 16px; }
.search-result { margin-top: 20px; }
.song-list { display: flex; flex-direction: column; gap: 2px; }
</style>
