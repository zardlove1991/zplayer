<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon } from 'naive-ui'
import { ArrowBackOutline } from '@vicons/ionicons5'
import {
  getMusicAdapter,
  useMusicFavoriteStore,
  type MusicSong,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { scheduleDataSync } from '@/utils/webdav'
import MusicDetailHeader from '@/components/music/MusicDetailHeader.vue'
import MusicSongList from '@/components/music/MusicSongList.vue'

defineOptions({ name: 'MusicCollection' })

const route = useRoute()
const router = useRouter()
const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()

const bvid = computed(() => String(route.query.bvid || ''))
const loading = ref(false)
const parts = shallowRef<MusicSong[]>([])
const errorText = ref('')
const collection = ref<MusicSong | null>(null)

async function load() {
  if (!bvid.value) {
    errorText.value = '缺少合集 ID'
    return
  }
  collection.value = {
    id: bvid.value,
    title: String(route.query.title || ''),
    artist: String(route.query.artist || ''),
    album: bvid.value,
    cover: String(route.query.cover || ''),
    duration: 0,
    source: 'bilibili',
    isCollection: true,
    pageCount: 0,
  }
  loading.value = true
  errorText.value = ''
  try {
    const adapter = getMusicAdapter('bilibili')
    if (!adapter?.getSongParts) throw new Error('B 站音乐源不支持合集拆分')
    const list = await adapter.getSongParts(bvid.value)
    parts.value = list
    if (collection.value) collection.value.pageCount = list.length
    if (!list.length) errorText.value = '该合集没有分 P'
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

function playSong(song: MusicSong) {
  void player.playSong(song, parts.value)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.replace('/music/search')
}

onMounted(load)
</script>

<template>
  <div class="collection-page">
    <template v-if="collection">
      <MusicDetailHeader
        :title="collection.title || 'B 站合集'"
        :count="parts.length"
        :loading="loading"
        :avatar="collection.cover"
        :subtitle="`${collection.artist || '未知 UP 主'} · B 站分 P`"
        square-cover
        @back="goBack"
        @play-all="playAll"
      />

      <MusicSongList
        :songs="parts"
        :loading="loading"
        :empty-text="errorText || '该合集暂无分 P'"
        @play="playSong"
        @toggle-favorite="toggleFavorite"
      />
    </template>

    <n-empty v-else description="合集不存在" class="empty">
      <template #extra>
        <n-button size="small" @click="router.replace('/music/search')">
          <template #icon><n-icon><ArrowBackOutline /></n-icon></template>
          返回音乐搜索
        </n-button>
      </template>
    </n-empty>
  </div>
</template>

<style scoped>
.collection-page { padding: 18px 24px; display: flex; flex-direction: column; gap: 14px; }
.empty { padding: 64px 0; }
</style>
