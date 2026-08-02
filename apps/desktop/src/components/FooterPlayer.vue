<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'

const router = useRouter()
const hasCurrent = ref(false)
const currentName = ref('')
const isPlaying = ref(false)

function goPlayer() { router.push({ path: '/player/current' }) }
function togglePlay() { isPlaying.value = !isPlaying.value }

defineExpose({ setCurrent: (name: string) => { currentName.value = name; hasCurrent.value = true } })
</script>

<template>
  <div class="footer-player -no-drag">
    <!-- 当前播放 -->
    <div class="fp-left" @click="goPlayer">
      <div class="fp-cover">
        <svg v-if="!hasCurrent" width="16" height="16" viewBox="0 0 24 24" fill="var(--text-muted)"><path d="M8 5v14l11-7z"/></svg>
      </div>
      <div class="fp-meta" v-if="hasCurrent">
        <div class="fp-title">{{ currentName }}</div>
        <div class="fp-sub">点击展开播放器</div>
      </div>
      <div class="fp-meta" v-else>
        <div class="fp-title fp-title--off">ZPlayer</div>
        <div class="fp-sub">底部播放栏</div>
      </div>
    </div>

    <!-- 控制 -->
    <div class="fp-center">
      <button class="ctrl-btn" title="上一集">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
      </button>
      <button class="ctrl-play" @click="togglePlay" :title="isPlaying ? '暂停' : '播放'">
        <svg v-if="!isPlaying" width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg>
        <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M6 4h4v16H6zm8 0h4v16h-4z"/></svg>
      </button>
      <button class="ctrl-btn" title="下一集">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
      </button>
    </div>

    <!-- 时间 -->
    <div class="fp-right">
      <span class="fp-time">--:--</span>
    </div>
  </div>
</template>

<style scoped>
.footer-player {
  display: flex;
  align-items: center;
  height: 68px;
  padding: 0 20px;
  gap: 16px;
}

.fp-left {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 210px;
  cursor: pointer;
}
.fp-cover {
  width: 42px;
  height: 42px;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.fp-meta { flex: 1; min-width: 0; }
.fp-title { font-size: 12px; font-weight: 500; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fp-title--off { color: var(--text-muted); }
.fp-sub { font-size: 10px; color: var(--text-muted); margin-top: 1px; }

.fp-center { flex: 1; display: flex; align-items: center; justify-content: center; gap: 14px; }
.ctrl-btn {
  width: 34px; height: 34px;
  border-radius: 50%;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s;
}
.ctrl-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.ctrl-play {
  width: 40px; height: 40px;
  border-radius: 50%;
  border: none;
  background: var(--accent);
  color: #fff;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.15s, box-shadow 0.15s;
  box-shadow: 0 2px 10px var(--accent-glow);
}
.ctrl-play:hover { transform: scale(1.08); }

.fp-right { width: 210px; display: flex; justify-content: flex-end; }
.fp-time { font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
</style>
