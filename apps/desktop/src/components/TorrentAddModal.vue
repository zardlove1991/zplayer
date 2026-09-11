<script setup lang="ts">
// 磁力/种子添加弹窗：输入 → 元数据 → 下载进度 → 就绪选文件 → 进播放器。
// 状态机数据来自主进程 zplayer:torrent:event 推送（electronAPI.on 受控订阅桥）。
import { computed, onUnmounted, ref } from 'vue'
import { NButton, NInput, NModal, NProgress } from 'naive-ui'
import { useTorrentStore } from '@/stores/torrent'
import { addTorrent, useTorrentEvents } from '@/composables/useTorrentPlayer'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'play', payload: { infoHash: string, filePath: string }): void
}>()
const torrentStore = useTorrentStore()

const magnetInput = ref('')
const busy = ref(false)
const error = ref('')
const statusText = ref('')
const progress = ref(0)
const peers = ref(0)
const speed = ref(0)
const infoHash = ref('')
const readyFiles = ref<Array<{ path: string, name: string, length: number, isVideo: boolean }>>([])

const canSubmit = computed(() => !busy.value && (magnetInput.value.trim().startsWith('magnet:?') || pickedName.value))

const pickedName = ref('')
let pickedBase64 = ''

function pickTorrentFile() {
  window.electronAPI?.invoke('zplayer:torrent:pick-file').then((res) => {
    if (!res || res.canceled) return
    if (res.error) { error.value = res.error; return }
    pickedName.value = res.name
    pickedBase64 = res.base64
    magnetInput.value = ''
  }).catch((e) => { error.value = e?.message || '选择文件失败' })
}

async function start() {
  error.value = ''
  busy.value = true
  statusText.value = '连接 DHT / Tracker…'
  try {
    const snap = await addTorrent({
      magnetURI: magnetInput.value.trim() || undefined,
      torrentDataBase64: pickedBase64 || undefined,
    })
    infoHash.value = snap.infoHash
    statusText.value = snap.status === 'ready' ? '就绪' : snap.status === 'paused' ? '任务已暂停（设置 → 磁力下载 里可续传）' : '获取元数据…'
    if (snap.files?.length) onReady(snap.infoHash, snap.files)
  } catch (e: any) {
    error.value = e?.message || '添加失败'
    busy.value = false
  }
}

function onEvent(payload: any) {
  if (infoHash.value && payload.infoHash !== infoHash.value) return
  switch (payload.type) {
    case 'metadata':
      statusText.value = '获取元数据…'
      break
    case 'progress':
      progress.value = Math.round((payload.progress ?? 0) * 100)
      peers.value = payload.peers ?? 0
      speed.value = payload.downloadSpeed ?? 0
      statusText.value = `下载中 ${progress.value}%（${(speed.value / 1024).toFixed(0)} KB/s · ${peers.value} peers）`
      break
    case 'ready':
      busy.value = false
      statusText.value = '就绪'
      break
    case 'paused':
      // 等待元数据期间被设置页暂停：解除 loading，引导去设置页续传
      busy.value = false
      statusText.value = '任务已暂停（设置 → 磁力下载 里可续传）'
      break
    case 'error':
      error.value = payload.message || '任务出错'
      busy.value = false
      break
  }
}
useTorrentEvents(onEvent)

function onReady(hash: string, files: Array<{ path: string, name: string, length: number, isVideo: boolean, streamURL?: string }>) {
  const videos = files.filter(f => f.isVideo)
  if (videos.length === 0) {
    error.value = '种子内没有可播放的视频文件（mp4/mkv/webm）'
    busy.value = false
    return
  }
  readyFiles.value = videos
}

function playFile(file: { path: string }) {
  const name = magnetInput.value.includes('dn=') ? decodeURIComponent(magnetInput.value.match(/dn=([^&]+)/)?.[1] ?? '') : pickedName.value
  void name
  emit('play', { infoHash: infoHash.value, filePath: file.path })
}

function close() {
  if (!busy.value) emit('close')
  else emit('close') // 后台继续下载，弹窗可关
}

function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024).toFixed(0)} KB`
}
</script>

<template>
  <n-modal
    :show="props.show"
    preset="card"
    title="磁力 / 种子播放"
    style="width: 520px"
    @close="close()"
    @mask-click="close()"
  >
    <div v-if="!infoHash" class="input-area">
      <n-input
        v-model:value="magnetInput"
        type="textarea"
        :rows="3"
        placeholder="粘贴 magnet:?xt=urn:btih:… 链接"
        :disabled="busy"
      />
      <div class="input-actions">
        <n-button :disabled="busy || !!pickedName" @click="pickTorrentFile">
          {{ pickedName ? `已选：${pickedName}` : '选择 .torrent 文件' }}
        </n-button>
        <n-button type="primary" :loading="busy" :disabled="!canSubmit" @click="start">
          开始
        </n-button>
      </div>
      <div v-if="error" class="error-line">{{ error }}</div>
      <div v-else-if="statusText" class="status-line">
        <div class="status-text">{{ statusText }}</div>
        <n-progress
          v-if="progress > 0"
          type="line"
          :percentage="progress"
          :height="8"
          :show-indicator="false"
        />
      </div>
      <div class="hint">仅播放你自备的种子/磁力；不做任何资源搜索与推荐。</div>
    </div>

    <div v-else class="ready-area">
      <div v-if="error" class="error-line">{{ error }}</div>
      <div class="status-line">{{ statusText }}</div>
      <div v-for="file in readyFiles" :key="file.path" class="file-row">
        <span class="file-name" :title="file.name">{{ file.name }}</span>
        <span class="file-size">{{ fmtBytes(file.length) }}</span>
        <n-button size="small" type="primary" @click="playFile(file)">
          播放
        </n-button>
      </div>
      <div class="hint">点「播放」只下载该视频文件；多文件种子的其余文件可到 设置 → 磁力下载 里勾选下载。</div>
      <n-button quaternary @click="emit('close')">
        关闭
      </n-button>
    </div>
  </n-modal>
</template>

<style scoped>
.input-area { display: flex; flex-direction: column; gap: 12px; }
.input-actions { display: flex; justify-content: flex-end; gap: 10px; }
.error-line { color: #e88080; font-size: 12.5px; }
.status-line { font-size: 12.5px; color: var(--text-secondary); display: flex; flex-direction: column; gap: 6px; }
.status-text { white-space: pre-wrap; }
.hint { font-size: 11px; color: var(--text-muted); }
.ready-area { display: flex; flex-direction: column; gap: 10px; }
.file-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 4px;
  border-bottom: 1px solid var(--border);
}
.file-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.file-size { font-size: 11px; color: var(--text-muted); flex-shrink: 0; }
</style>
