<script setup lang="ts">
import { NIcon } from 'naive-ui'
import { HeartOutline, PlayCircleOutline, TrashOutline, VideocamOutline } from '@vicons/ionicons5'
import type { MusicSong } from '@zplayer/shared/music'
import { isSameSong, useMusicFavoriteStore } from '@zplayer/shared/music'
import { resolveImageSrc } from '@/composables/useFetchImage'

/** 歌手页渐进披露歌曲表（v2 redesign 定稿形态）：
 * 序号 hover 变播放钮、操作列 hover 显（MV 仅 hasMv/收藏）、VIP 金描边降噪、
 * 在播行 = 左主色竖条 + 封面右下角 EQ + 标题微亮（EQ 一致性红线）。
 * 尾部骨架行 = 滚动自动加载中。 */
const props = defineProps<{
  songs: MusicSong[]
  playingSong: MusicSong | null
  playing: boolean
  loadingMore?: boolean
  footText?: string
  /** 行尾删除操作（取消收藏/删除历史等页内语义）；缺省不渲染、零影响既有消费方 */
  removeable?: boolean
  removeLabel?: string
}>()

const emit = defineEmits<{
  play: [song: MusicSong]
  favorite: [song: MusicSong]
  mv: [song: MusicSong]
  remove: [song: MusicSong]
}>()

const favoriteStore = useMusicFavoriteStore()

function isPlayingRow(song: MusicSong): boolean {
  return !!props.playingSong && props.playing && isSameSong(props.playingSong, song)
}

function isFav(song: MusicSong): boolean {
  return favoriteStore.isFavorite(song.id, song.source)
}

function fmt(s?: number): string {
  if (!s || s <= 0) return ''
  const m = Math.floor(s / 60)
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}
</script>

<template>
  <div class="song-table" :class="{ 'is-removeable': props.removeable }">
    <div class="st-head">
      <span class="h-no">#</span>
      <span class="h-song">歌曲</span>
      <span class="h-album">专辑</span>
      <span class="h-time">时长</span>
      <span class="h-act">操作</span>
    </div>
    <div
      v-for="(song, i) in songs"
      :key="`${song.id}:${song.source}`"
      class="st-row"
      :class="{ playing: isPlayingRow(song) }"
      role="button"
      tabindex="0"
      @click="emit('play', song)"
      @keyup.enter="emit('play', song)"
    >
      <span class="st-no">
        <span class="no-t">{{ i + 1 }}</span>
        <span class="row-play"><n-icon size="13"><PlayCircleOutline /></n-icon></span>
      </span>
      <div class="st-cv">
        <img v-if="song.cover" :src="resolveImageSrc(song.cover)" loading="lazy" :alt="''" />
        <span v-if="isPlayingRow(song)" class="eq"><i /><i /><i /><i /></span>
      </div>
      <div class="st-info">
        <div class="st-title" :title="song.title">
          {{ song.title }}<span v-if="song.vip" class="st-vip">VIP</span>
        </div>
        <div class="st-artist" :title="song.artist">{{ song.artist }}</div>
      </div>
      <div class="st-album" :title="song.album">{{ song.album }}</div>
      <span class="st-time">{{ fmt(song.duration) }}</span>
      <div class="st-act">
        <n-icon v-if="song.mvId" size="15" class="act-ic" title="播放 MV" @click.stop="emit('mv', song)"><VideocamOutline /></n-icon>
        <n-icon size="15" class="act-ic" :class="{ 'is-fav': isFav(song) }" :title="isFav(song) ? '取消收藏' : '收藏'" @click.stop="emit('favorite', song)">
          <HeartOutline />
        </n-icon>
        <n-icon v-if="props.removeable" size="15" class="act-ic act-remove" :title="props.removeLabel || '移除'" @click.stop="emit('remove', song)">
          <TrashOutline />
        </n-icon>
      </div>
    </div>
    <template v-if="loadingMore">
      <div v-for="i in 3" :key="`sk${i}`" class="st-skel">
        <div class="sk-no sk-shimmer" />
        <div class="sk-cv sk-shimmer" />
        <div class="sk-lines"><span class="sk-l1 sk-shimmer" /><span class="sk-l2 sk-shimmer" /></div>
        <div class="sk-alb sk-shimmer" />
        <div class="sk-time sk-shimmer" />
      </div>
    </template>
    <div v-if="footText" class="st-foot">{{ footText }}</div>
  </div>
</template>

<style scoped>
.song-table { border: 1px solid var(--border); border-radius: 12px; background: var(--bg-surface); overflow: hidden; }
.st-head { display: flex; align-items: center; gap: 12px; height: 36px; padding: 0 16px; border-bottom: 1px solid var(--border); color: var(--text-muted); font-size: 11px; letter-spacing: .8px; }
.st-head .h-no { width: 28px; text-align: center; flex: none; }
.st-head .h-song { flex: 1; }
.st-head .h-album { width: 24%; }
.st-head .h-time { width: 44px; text-align: right; }
.st-head .h-act { width: 84px; text-align: right; }
.st-row { position: relative; display: flex; align-items: center; gap: 12px; height: 52px; padding: 0 16px; cursor: pointer; transition: background .15s; }
.st-row:nth-child(odd) { background: rgba(255,255,255,.015); }
.st-row:hover { background: rgba(255,255,255,.05); }
.st-row.playing { box-shadow: inset 2.5px 0 0 var(--accent); }
.st-row.playing .st-title { color: color-mix(in srgb, var(--accent) 55%, #fff); }
.st-row.playing .st-cv { box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--accent) 70%, transparent); }
.st-no { width: 28px; text-align: center; flex: none; color: var(--text-muted); font-size: 12.5px; font-variant-numeric: tabular-nums; position: relative; align-self: stretch; display: flex; align-items: center; justify-content: center; }
.st-no .row-play { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; color: var(--text-primary); }
.st-row:hover .st-no .row-play { display: flex; }
.st-row:hover .st-no .no-t, .st-row.playing .st-no .no-t { visibility: hidden; }
.st-cv { position: relative; width: 40px; height: 40px; border-radius: 6px; flex: none; background: var(--bg-elevated); }
.st-cv img { width: 100%; height: 100%; object-fit: cover; border-radius: inherit; display: block; }
.st-cv .eq { position: absolute; left: 4px; bottom: 3px; height: 11px; }
.st-info { flex: 1; min-width: 0; }
.st-title { font-size: 13px; font-weight: 500; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st-artist { margin-top: 3px; font-size: 10.5px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st-album { width: 24%; font-size: 12px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: none; }
.st-vip { margin-left: 7px; font-size: 9.5px; padding: .5px 4px; border-radius: 3px; color: rgba(212,175,55,.78); border: 1px solid rgba(212,175,55,.3); vertical-align: 1px; }
.st-time { width: 44px; text-align: right; flex: none; font-size: 11.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.st-act { width: 84px; flex: none; display: flex; align-items: center; justify-content: flex-end; gap: 12px; opacity: 0; transition: opacity .15s; }
.st-row:hover .st-act { opacity: 1; }
.st-act .act-ic { color: var(--text-muted); cursor: pointer; transition: color .15s; }
.st-act .act-ic:hover { color: var(--text-primary); }
.st-act .act-ic.is-fav { color: var(--accent); }
.st-act .act-remove:hover { color: var(--danger); }
.song-table.is-removeable .st-head .h-act,
.song-table.is-removeable .st-act { width: 104px; }
.song-table.is-removeable .st-act { gap: 10px; }
.eq { display: flex; align-items: flex-end; gap: 2px; height: 11px; }
.eq i { width: 2.5px; border-radius: 1px; background: var(--accent); transform-origin: bottom; animation: stEq 1s ease-in-out infinite; }
.eq i:nth-child(2) { animation-delay: .2s; }
.eq i:nth-child(3) { animation-delay: .4s; }
.eq i:nth-child(4) { animation-delay: .6s; }
@keyframes stEq { 0%, 100% { height: 3px; } 50% { height: 11px; } }
.st-skel { display: flex; align-items: center; gap: 12px; height: 52px; padding: 0 16px; border-top: 1px solid var(--border); }
.sk-shimmer { background: linear-gradient(90deg, rgba(255,255,255,.03) 25%, rgba(255,255,255,.075) 50%, rgba(255,255,255,.03) 75%); background-size: 200% 100%; animation: skFlow 1.6s ease-in-out infinite; border-radius: 5px; }
@keyframes skFlow { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
.st-skel .sk-no { width: 28px; height: 12px; flex: none; }
.st-skel .sk-cv { width: 40px; height: 40px; flex: none; border-radius: 6px; }
.st-skel .sk-lines { flex: 1; display: flex; flex-direction: column; gap: 7px; }
.st-skel .sk-l1 { width: 32%; height: 11px; }
.st-skel .sk-l2 { width: 18%; height: 9px; }
.st-skel .sk-alb { width: 24%; height: 11px; flex: none; }
.st-skel .sk-time { width: 44px; height: 10px; flex: none; }
.st-foot { padding: 13px 0 3px; text-align: center; font-size: 11px; color: var(--text-muted); letter-spacing: .4px; }
@media (prefers-reduced-motion: reduce) {
  .eq i, .sk-shimmer { animation: none !important; }
}
</style>
