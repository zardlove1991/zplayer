<script setup lang="ts">
// 磁力/种子添加弹窗：输入 → 元数据 → 下载进度 → 就绪选文件 → 进播放器。
// 状态机数据来自主进程 zplayer:torrent:event 推送（electronAPI.on 受控订阅桥）。
import { computed, onUnmounted, ref } from 'vue'
import { NButton, NCheckbox, NInput, NModal, NProgress } from 'naive-ui'
import { useTorrentStore } from '@/stores/torrent'
import { addTorrent, useTorrentEvents } from '@/composables/useTorrentPlayer'
import type { TorrentSnapshot } from '@/composables/useTorrentPlayer'
import { getDesktopPlatform } from '@/platform/current'

const props = defineProps<{ show: boolean, initialMagnet?: string }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'play', payload: { infoHash: string, filePath: string }): void
}>()
const torrentStore = useTorrentStore()

const magnetInput = ref(props.initialMagnet ?? '')
const busy = ref(false)
const error = ref('')
const statusText = ref('')
const progress = ref(0)
const peers = ref(0)
const speed = ref(0)
const infoHash = ref('')
// 三阶段状态机：input（粘贴/选文件）→ select（勾选要下载的文件）→ play（下载进度 + 播放入口）
const stage = ref<'input' | 'select' | 'play'>('input')
const allFiles = ref<TorrentSnapshot['files']>([])
const checked = ref<Set<string>>(new Set())
const confirming = ref(false)
const videoFiles = computed(() => allFiles.value.filter(f => f.isVideo))
const canConfirmDownload = computed(() => checked.value.size > 0)

function toggleCheck(path: string, val: boolean) {
  const next = new Set(checked.value)
  if (val) next.add(path)
  else next.delete(path)
  checked.value = next
}

const canSubmit = computed(() => !busy.value && (magnetInput.value.trim().startsWith('magnet:?') || pickedName.value))

const pickedName = ref('')
let pickedBase64 = ''

function pickTorrentFile() {
  getDesktopPlatform().legacy.invoke<any>('zplayer:torrent:pick-file').then((res) => {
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
    busy.value = false
    // 开始 ≠ 下载：元数据到手先进入勾选阶段，确认前不下载任何内容
    if (!snap.files?.length) {
      if (snap.status === 'paused') statusText.value = '任务已暂停（设置 → 磁力下载 里可续传）'
      else error.value = '种子内没有文件（元数据异常）'
      return
    }
    allFiles.value = snap.files
    checked.value = new Set(snap.files.filter(f => f.isSelected).map(f => f.path))
    stage.value = 'select'
    statusText.value = ''
  } catch (e: any) {
    error.value = e?.message || '添加失败'
    busy.value = false
  }
}

async function confirmDownload() {
  if (!canConfirmDownload.value || !infoHash.value) return
  confirming.value = true
  error.value = ''
  try {
    const snap: TorrentSnapshot = await getDesktopPlatform().legacy.invoke<TorrentSnapshot>('zplayer:torrent:select-files', {
      infoHash: infoHash.value,
      wantedPaths: [...checked.value],
    })
    torrentStore.upsertFromSnapshot(snap)
    allFiles.value = snap.files ?? allFiles.value
    stage.value = 'play'
    statusText.value = `已开始下载 ${checked.value.size} 个文件`
  } catch (e: any) {
    error.value = e?.message || '开始下载失败'
  } finally {
    confirming.value = false
  }
}

function onEvent(payload: any) {
  if (infoHash.value && payload.infoHash !== infoHash.value) return
  // 未点开始（infoHash 未定）时忽略其他任务的事件——后台任务的错误/进度会污染本弹窗、
  // 甚至把 busy 改 false。只放行 paused（等元数据期间被设置页暂停是真实场景）
  if (!infoHash.value && payload.type !== 'paused') return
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
    <!-- 阶段一：输入链接 -->
    <div v-if="stage === 'input'" class="input-area">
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
      <div class="hint">仅播放你自备的种子/磁力；不做任何资源搜索与推荐。开始后可选择要下载的文件。</div>
    </div>

    <!-- 阶段二：勾选要下载的文件（确认前不下载任何内容） -->
    <div v-else-if="stage === 'select'" class="select-area">
      <div v-if="error" class="error-line">{{ error }}</div>
      <div class="hint">共 {{ allFiles.length }} 个文件，勾选要下载的文件；确认前不会下载任何内容。</div>
      <div class="select-list">
        <div v-for="file in allFiles" :key="file.path" class="file-row">
          <n-checkbox
            :checked="checked.has(file.path)"
            @update:checked="(v: boolean) => toggleCheck(file.path, v)"
          />
          <span class="file-name" :title="file.path">{{ file.name }}</span>
          <span class="file-size">{{ fmtBytes(file.length) }}</span>
        </div>
      </div>
      <div class="input-actions">
        <n-button quaternary @click="emit('close')">取消（暂不下载）</n-button>
        <n-button type="primary" :disabled="!canConfirmDownload" :loading="confirming" @click="confirmDownload">
          开始下载（已选 {{ checked.size }} 个）
        </n-button>
      </div>
      <div class="hint">取消则暂不下载，任务可在 设置 → 磁力下载 里继续勾选。</div>
    </div>

    <!-- 阶段三：下载进度 + 播放入口 -->
    <div v-else class="ready-area">
      <div v-if="error" class="error-line">{{ error }}</div>
      <div class="status-line">
        <div class="status-text">{{ statusText }}</div>
        <n-progress
          v-if="progress > 0 && progress < 100"
          type="line"
          :percentage="progress"
          :height="8"
          :show-indicator="false"
        />
      </div>
      <div v-for="file in videoFiles" :key="file.path" class="file-row">
        <span class="file-name" :title="file.name">{{ file.name }}</span>
        <span class="file-size">{{ fmtBytes(file.length) }}</span>
        <n-button size="small" type="primary" @click="playFile(file)">
          播放
        </n-button>
      </div>
      <div class="hint">「播放」边下边播（会自动把该文件加进下载）；未勾选的文件保持不下载，可到 设置 → 磁力下载 里增减。</div>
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
.select-area { display: flex; flex-direction: column; gap: 10px; }
.select-list {
  max-height: 300px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}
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
