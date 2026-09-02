<script setup lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  getMusicAdapter,
  type MusicSong,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import SongList from '@/components/music/SongList.vue'

defineOptions({ name: 'MusicCollection' })

const route = useRoute()
const router = useRouter()
const player = useMusicPlayer()

const bvid = computed(() => String(route.query.bvid || ''))
const title = computed(() => String(route.query.title || 'B 站合集'))
const artist = computed(() => String(route.query.artist || '未知 UP 主'))
const loading = shallowRef(false)
const parts = shallowRef<MusicSong[]>([])
const errorText = shallowRef('')

async function load() {
  if (!bvid.value) {
    errorText.value = '缺少合集 ID'
    return
  }

  loading.value = true
  errorText.value = ''
  try {
    const adapter = getMusicAdapter('bilibili')
    if (!adapter?.getSongParts) throw new Error('B 站音乐源不支持合集拆分')
    parts.value = await adapter.getSongParts(bvid.value)
    if (!parts.value.length) errorText.value = '该合集没有分 P'
  }
  catch (error: unknown) {
    parts.value = []
    errorText.value = error instanceof Error ? error.message : '加载分 P 失败'
  }
  finally {
    loading.value = false
  }
}

function playAll() {
  if (!parts.value.length) return
  void player.playSong(parts.value[0], parts.value)
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.replace({ name: 'MusicSearch' })
}

onMounted(load)
</script>

<template>
  <div class="collection-page">
    <PageHeader
      kicker="音乐"
      :title="title"
      :description="`${artist} · B 站分 P · ${parts.length} 首`"
    >
      <template #side>
        <button v-if="parts.length" class="btn-primary" v-tv-focus @click="playAll">播放全部</button>
        <button v-else-if="errorText && !loading" class="btn-primary" v-tv-focus @click="load">重试</button>
        <button v-else class="btn-ghost" v-tv-focus @click="goBack">返回</button>
      </template>
    </PageHeader>

    <div class="scroll-area">
      <SongList
        :songs="parts"
        :loading="loading"
        :empty-text="errorText || '该合集暂无分 P'"
        @play="song => player.playSong(song, parts)"
      />
    </div>
  </div>
</template>

<style scoped>
.collection-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 18px 24px 26px;
  box-sizing: border-box;
}

.scroll-area {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.btn-primary,
.btn-ghost {
  padding: 8px 18px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.btn-primary {
  border: none;
  background: var(--accent);
  color: #fff;
}

.btn-ghost {
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
}

.btn-primary:hover,
.btn-primary.tv-focused,
.btn-ghost:hover,
.btn-ghost.tv-focused {
  box-shadow: 0 4px 14px var(--accent-glow);
}
</style>
