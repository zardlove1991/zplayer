<script setup lang="ts">
// 本地播放：用户选视频文件/文件夹 → 主进程 Range 流服务 → 内联播放 + 列表。
// v1 最小闭环（选片即播、文件夹即列表）；与大播放器（跳集/字幕/进度）的集成排 v2。
import { ref } from 'vue'
import { NButton, NEmpty } from 'naive-ui'

interface LocalFile {
  name: string
  path: string
  size: number
}

const files = ref<LocalFile[]>([])
const folder = ref('')
const current = ref<LocalFile | null>(null)
const playUrl = ref('')
const busy = ref(false)
const hint = ref('')

function fmtSize(size: number): string {
  if (!size) return ''
  if (size > 1024 ** 3) return `${(size / 1024 ** 3).toFixed(2)} GB`
  if (size > 1024 ** 2) return `${(size / 1024 ** 2).toFixed(1)} MB`
  return `${(size / 1024).toFixed(0)} KB`
}

const lastPort = ref(0)
const lastToken = ref('')

async function pick() {
  if (busy.value) return
  busy.value = true
  hint.value = ''
  try {
    const api = (window as any).electronAPI
    const res = await api?.invoke?.('zplayer:local:pick')
    if (!res?.ok) {
      hint.value = res?.error || '选择失败'
      return
    }
    if (res.canceled) return
    files.value = res.files
    folder.value = res.folder
    current.value = null
    playUrl.value = ''
    // 选了即播（单文件/文件夹均播第一个，用户可在列表里换）
    if (res.files.length) play(res.files[0], res.port, res.token)
  }
  finally {
    busy.value = false
  }
}

function play(file: LocalFile, port?: number, token?: string) {
  // port/token 在 pick 响应里；同一会话沿用（服务随应用退出关闭）
  const p = port ?? lastPort.value
  const t = token ?? lastToken.value
  if (!p || !t) return
  lastPort.value = p
  lastToken.value = t
  current.value = file
  playUrl.value = `http://127.0.0.1:${p}/media?token=${t}&path=${encodeURIComponent(file.path)}`
}
</script>

<template>
  <div class="local-page -no-drag">
    <header class="local-header">
      <h1 class="local-title font-display">本地播放</h1>
      <n-button type="primary" :loading="busy" @click="pick">{{ files.length ? '重新选择' : '选择视频文件或文件夹' }}</n-button>
    </header>

    <div v-if="hint" class="local-hint">{{ hint }}</div>

    <div v-if="playUrl" class="local-player">
      <video :src="playUrl" controls autoplay class="local-video" />
      <div class="local-now">{{ folder ? `${folder} · ` : '' }}{{ current?.name }}</div>
    </div>

    <section v-if="files.length > 1" class="local-list-section">
      <h3 class="local-list-title">{{ folder ? '文件夹内的视频' : '文件' }}（{{ files.length }}）</h3>
      <div
        v-for="f in files"
        :key="f.path"
        class="local-item"
        :class="{ active: current?.path === f.path }"
        @click="play(f)"
      >
        <span class="local-item-name">{{ f.name }}</span>
        <span class="local-item-size">{{ fmtSize(f.size) }}</span>
      </div>
    </section>

    <n-empty v-if="!files.length && !hint" description="选择一个视频文件，或含视频的文件夹" class="local-empty" />
  </div>
</template>

<style scoped>
.local-page { padding: 24px 32px; height: 100%; overflow-y: auto; }
.local-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
.local-title { font-size: 22px; font-weight: 800; color: var(--text-primary); margin: 0; }
.local-hint { margin-bottom: 14px; font-size: 13px; color: var(--danger); }
.local-player { margin-bottom: 22px; }
.local-video { width: 100%; max-height: 62vh; border-radius: var(--radius-md); background: #000; outline: none; }
.local-now { margin-top: 8px; font-size: 13px; color: var(--text-secondary); word-break: break-all; }
.local-list-title { font-size: 14px; font-weight: 700; color: var(--text-secondary); margin: 0 0 10px; }
.local-item {
  display: flex; justify-content: space-between; gap: 12px;
  padding: 10px 14px; border-radius: var(--radius-md); cursor: pointer;
  color: var(--text-secondary); font-size: 13px;
}
.local-item:hover { background: var(--bg-hover); color: var(--text-primary); }
.local-item.active { background: var(--bg-active); color: var(--text-primary); }
.local-item-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.local-item-size { color: var(--text-muted); flex-shrink: 0; }
.local-empty { margin-top: 80px; }
</style>
