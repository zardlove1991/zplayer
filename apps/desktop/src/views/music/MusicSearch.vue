<script setup lang="ts">
import { ref } from 'vue'
import { NInput, NIcon } from 'naive-ui'
import { SearchOutline } from '@vicons/ionicons5'
import { getAllMusicPlatforms, getMusicAdapter, useMusicFavoriteStore, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { scheduleDataSync } from '@/utils/webdav'
import MusicSongList from '@/components/music/MusicSongList.vue'

const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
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

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}
</script>

<template>
  <div class="search-page">
    <header class="search-header">
      <div class="search-header-copy">
        <span class="search-kicker">跨平台搜索</span>
        <span class="search-sep">/</span>
        <h1 class="page-title">音乐搜索</h1>
        <span class="search-sep search-sep-dot">·</span>
        <p class="search-desc">一次搜索，聚合多个音乐平台</p>
      </div>
      <span v-if="results.length" class="result-count">{{ results.length }} 个结果</span>
    </header>
    <n-input
      v-model:value="keyword"
      placeholder="搜索歌曲、歌手、专辑"
      size="large"
      round
      clearable
      class="search-input"
      @input="onInput"
      @keyup.enter="doSearch"
    >
      <template #prefix><n-icon><SearchOutline /></n-icon></template>
    </n-input>
    <MusicSongList
      :songs="results"
      :loading="loading"
      :empty-text="keyword.trim() ? '未找到结果' : '输入关键词开始搜索'"
      @play="playSong"
      @toggle-favorite="toggleFavorite"
    />
  </div>
</template>

<style scoped>
.search-page { padding: 24px 28px 32px; }
.search-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 14px;
}
.search-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.search-kicker {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
}
.search-sep {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.page-title {
  flex-shrink: 0;
  margin: 0;
  font-size: 18px;
  font-weight: 800;
  letter-spacing: 0;
}
.search-desc {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--text-secondary);
}
.result-count {
  flex-shrink: 0;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.search-input { max-width: 640px; margin-bottom: 20px; }
</style>
