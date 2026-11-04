<!-- 磁力下载 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运）。
     事件订阅 / 刷新时机的原语义靠内层 KeepAlive 保持：订阅在首次进入本 section 时注册一次，
     Settings 页 KeepAlive 缓存期间（切走 section 或切出页面）持续存活不退订——
     与原「订阅在 Settings.vue setup 注册一次，KeepAlive 藏起时也持续更新」等价。 -->
<script setup lang="ts">
import { computed, ref, onMounted, onActivated } from 'vue'
import { NButton, NInput, NProgress, NSlider, NSwitch, useMessage } from 'naive-ui'
import { useTorrentStore } from '../../stores/torrent'
import { addTorrent, useTorrentEvents } from '../../composables/useTorrentPlayer'
import type { TorrentSnapshot } from '../../composables/useTorrentPlayer'
import { getDesktopPlatform } from '@/platform/current'

defineOptions({ name: 'TorrentSettings' })

const message = useMessage()

// === 磁力下载（desktop 专属；任务历史不进 WebDAV 云同步）===
const torrentStore = useTorrentStore()
const torrentTasks = ref<TorrentSnapshot[]>([])
const torrentDeleteData = ref(false)
const torrentDiskCapGb = computed({
  get: () => Math.round(torrentStore.diskCapBytes / 1024 ** 3),
  set: (gb: number) => { torrentStore.diskCapBytes = gb * 1024 ** 3 },
})

// === 添加任务（设置页内直接粘贴磁力 / 选 .torrent，与播放器弹窗共用 addTorrent IPC）===
const magnetInput = ref('')
const torrentAdding = ref(false)
const torrentAddError = ref('')
const pickedTorrentName = ref('')
let pickedTorrentBase64 = ''
const canTorrentSubmit = computed(() => !torrentAdding.value && (magnetInput.value.trim().startsWith('magnet:?') || !!pickedTorrentName.value))

function pickTorrentFile() {
  getDesktopPlatform().legacy.invoke<any>('zplayer:torrent:pick-file').then((res) => {
    if (!res || res.canceled) return
    if (res.error) { torrentAddError.value = res.error; return }
    pickedTorrentName.value = res.name
    pickedTorrentBase64 = res.base64
    magnetInput.value = ''
    torrentAddError.value = ''
  }).catch((e: any) => { torrentAddError.value = e?.message || '选择文件失败' })
}

async function torrentAdd() {
  torrentAdding.value = true
  torrentAddError.value = ''
  try {
    // IPC 要等元数据才返回（上限 120s），期间按钮 loading。
    // 设置页是「批量下载」入口，用 rarest 选片吞吐更高；播放器弹窗走默认 sequential（边下边播）
    const snap = await addTorrent({
      magnetURI: magnetInput.value.trim() || undefined,
      torrentDataBase64: pickedTorrentBase64 || undefined,
    }, { strategy: 'rarest' })
    magnetInput.value = ''
    pickedTorrentName.value = ''
    pickedTorrentBase64 = ''
    message.success(`「${snap.name}」已添加，请勾选要下载的文件`)
    await refreshTorrentTasks()
    // 选择性下载：确认勾选前不下载任何内容——元数据到手立即弹框交给用户勾选
    fileModal.value = { show: true, infoHash: snap.infoHash, name: snap.name, files: snap.files ?? [], initialSelected: [] }
  } catch (e: any) {
    torrentAddError.value = e?.message || '添加失败'
  } finally {
    torrentAdding.value = false
  }
}

// === 文件勾选弹窗（选择性下载）===
const fileModal = ref<{
  show: boolean
  infoHash: string
  name: string
  files: TorrentSnapshot['files']
  initialSelected: string[]
}>({ show: false, infoHash: '', name: '', files: [], initialSelected: [] })

function openFileModal(task: TorrentRow) {
  if (!task.files?.length) { message.warning('先续传任务拿到文件列表后再选择'); return }
  fileModal.value = {
    show: true,
    infoHash: task.infoHash,
    name: task.name,
    files: task.files,
    initialSelected: task.files.filter(f => f.isSelected).map(f => f.path),
  }
}

async function onFileModalConfirm(wantedPaths: string[]) {
  const { infoHash } = fileModal.value
  try {
    const snap: TorrentSnapshot = await getDesktopPlatform().legacy.invoke<TorrentSnapshot>('zplayer:torrent:select-files', { infoHash, wantedPaths })
    const idx = torrentTasks.value.findIndex(t => t.infoHash === infoHash)
    if (idx !== -1) torrentTasks.value.splice(idx, 1, { ...torrentTasks.value[idx], ...snap })
    message.success(`已开始下载 ${wantedPaths.length} 个文件`)
  } catch (e: any) {
    message.error(e?.message || '更新文件选择失败')
  }
  fileModal.value.show = false
}

async function refreshTorrentTasks() {
  try {
    torrentTasks.value = await getDesktopPlatform().legacy.invoke<TorrentSnapshot[]>('zplayer:torrent:list')
    // 回写 magnetURI 等元数据到持久化 store（重启后续传依据）
    for (const snap of torrentTasks.value) torrentStore.upsertFromSnapshot(snap)
  } catch { /* 平台桥不可用等，静默 */ }
}

/** 展示列表：主进程在线任务优先；重启后 state 为空 → 回退渲染持久化任务（标记可续传） */
interface TorrentRow {
  infoHash: string
  name: string
  status: string
  progress?: number
  error?: string
  downloadSpeed?: number
  peers?: number
  files?: TorrentSnapshot['files']
}
const displayTasks = computed<TorrentRow[]>(() => {
  if (torrentTasks.value.length > 0) return torrentTasks.value
  return torrentStore.tasks.map(t => ({
    infoHash: t.infoHash,
    name: t.name,
    status: 'paused',
    progress: 0,
    error: t.magnetURI ? undefined : '缺少 magnet 元数据，无法续传',
  }))
})

function torrentStatusText(task: TorrentRow): string {
  switch (task.status) {
    case 'ready': return '就绪'
    case 'paused': return '已暂停'
    case 'error': return task.error || '出错'
    case 'fetching-metadata': return '获取元数据…'
    case 'downloading': {
      // 选择性下载：没确认过勾选集时是待选状态，不是 0% 下载
      if (task.files?.length && !task.files.some(f => f.isSelected)) return '等待选择文件'
      const parts = [`下载中 ${Math.round((task.progress ?? 0) * 100)}%`]
      if (task.downloadSpeed) parts.push(`${(task.downloadSpeed / 1024).toFixed(0)} KB/s`)
      if (task.peers) parts.push(`${task.peers} peers`)
      return parts.join(' · ')
    }
    default: return ''
  }
}

/** 只有暂停/出错的任务显示续传；在途任务重入 resume 没有意义 */
const torrentResumeVisible = (task: TorrentRow) => task.status === 'paused' || task.status === 'error'

// 实时刷新：progress 事件原地补丁（主进程已节流 1s），其余事件（metadata/ready/error/removed）
// 低频，直接拉全量快照。订阅在 setup 注册一次，KeepAlive 藏起时也持续更新。
useTorrentEvents((payload) => {
  if (payload.type === 'removed') {
    torrentTasks.value = torrentTasks.value.filter(t => t.infoHash !== payload.infoHash)
    // LRU 自动清理也走 removed 广播：持久化 store 不同步就会留幽灵「可续传」行
    torrentStore.removeMeta(payload.infoHash)
    return
  }
  if (payload.type === 'progress') {
    const idx = torrentTasks.value.findIndex(t => t.infoHash === payload.infoHash)
    if (idx === -1) return
    const cur = torrentTasks.value[idx]
    torrentTasks.value.splice(idx, 1, {
      ...cur,
      status: 'downloading',
      progress: payload.progress ?? cur.progress,
      downloadSpeed: payload.downloadSpeed ?? cur.downloadSpeed,
      peers: payload.peers ?? cur.peers,
    })
    return
  }
  refreshTorrentTasks()
})

async function torrentPause(infoHash: string) {
  try {
    // 主进程销毁 torrent（保留已下载数据），快照带回保存的进度
    const snap: TorrentSnapshot = await getDesktopPlatform().legacy.invoke<TorrentSnapshot>('zplayer:torrent:pause', { infoHash })
    const idx = torrentTasks.value.findIndex(t => t.infoHash === infoHash)
    if (idx !== -1) torrentTasks.value.splice(idx, 1, { ...torrentTasks.value[idx], ...snap, downloadSpeed: 0, peers: 0 })
    torrentStore.upsertFromSnapshot(snap)
  } catch (e: any) {
    message.error(e?.message || '暂停失败')
  }
}

async function torrentResume(infoHash: string) {
  const meta = torrentStore.tasks.find(t => t.infoHash === infoHash)
  const isLive = torrentTasks.value.some(t => t.infoHash === infoHash)
  try {
    // 在线任务走 resume；重启后的持久化任务（主进程无 state）走 add 重建
    const snap: TorrentSnapshot = isLive
      ? await getDesktopPlatform().legacy.invoke<TorrentSnapshot>('zplayer:torrent:resume', { infoHash })
      : await getDesktopPlatform().legacy.invoke<TorrentSnapshot>('zplayer:torrent:add', {
          magnetURI: meta?.magnetURI || '',
          opts: { dht: torrentStore.dht, diskCapBytes: torrentStore.diskCapBytes },
        })
    if (!snap) throw new Error(meta?.magnetURI ? '恢复失败' : '缺少 magnet 元数据，无法续传')
    torrentStore.upsertFromSnapshot(snap)
    refreshTorrentTasks()
    // 没确认过勾选集的任务：弹框补选，否则会一直 0 速度等待
    if (snap.files?.length && !snap.files.some(f => f.isSelected)) {
      message.success(`「${snap.name}」已恢复，请勾选要下载的文件`)
      fileModal.value = { show: true, infoHash: snap.infoHash, name: snap.name, files: snap.files, initialSelected: [] }
    } else {
      message.success(`「${snap.name}」已恢复下载`)
    }
  } catch (e: any) {
    message.error(e?.message || '恢复失败')
  }
}
async function torrentRemove(infoHash: string) {
  try {
    await getDesktopPlatform().legacy.invoke('zplayer:torrent:remove', { infoHash, deleteData: torrentDeleteData.value })
    torrentStore.removeMeta(infoHash)
    torrentTasks.value = torrentTasks.value.filter(t => t.infoHash !== infoHash)
  } catch (e: any) {
    message.error(e?.message || '删除失败')
  }
}

onMounted(() => {
  refreshTorrentTasks()
})
// KeepAlive 下 setup 只跑一次：每次进入设置页补拉一次，兜住隐藏期间错过的事件
// （拆分后本组件被内层 KeepAlive 缓存，进入「磁力下载」section 或携本 section 返回设置页时触发）
onActivated(() => {
  refreshTorrentTasks()
})

function openTorrentDir() {
  getDesktopPlatform().legacy.invoke('zplayer:torrent:open-dir')
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">磁力下载</h2>

    <section class="setting-section">
      <h3 class="section-title">添加任务</h3>
      <n-input
        v-model:value="magnetInput"
        type="textarea"
        :rows="2"
        placeholder="粘贴 magnet:?xt=urn:btih:… 链接，或选择 .torrent 文件"
        :disabled="torrentAdding"
      />
      <div class="torrent-add-actions">
        <n-button size="small" :disabled="torrentAdding || !!pickedTorrentName" @click="pickTorrentFile">
          {{ pickedTorrentName ? `已选：${pickedTorrentName}` : '选择 .torrent 文件' }}
        </n-button>
        <n-button size="small" type="primary" :loading="torrentAdding" :disabled="!canTorrentSubmit" @click="torrentAdd">
          {{ torrentAdding ? '获取元数据中…' : '添加' }}
        </n-button>
      </div>
      <div v-if="torrentAddError" class="torrent-error">{{ torrentAddError }}</div>
      <div class="set-hint">元数据获取最多等待 2 分钟；仅播放你自备的种子/磁力，不做任何资源搜索与推荐。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">任务列表</h3>
      <div v-if="displayTasks.length === 0" class="set-hint">暂无任务。在上方粘贴磁力链接或选择 .torrent 文件添加。</div>
      <div v-for="task in displayTasks" :key="task.infoHash" class="torrent-task">
        <div class="torrent-task-line">
          <span class="set-text torrent-name" :title="task.name">{{ task.name }}</span>
          <span class="set-val torrent-status">{{ torrentStatusText(task) }}</span>
        </div>
        <n-progress
          v-if="task.status === 'downloading' || task.status === 'ready'"
          type="line"
          :percentage="Math.round((task.progress ?? 0) * 100)"
          :height="5"
          :show-indicator="false"
        />
        <div class="torrent-task-actions">
          <n-button size="small" @click="openFileModal(task)">
            {{ task.files?.length ? `文件 (${task.files.filter(f => f.isSelected).length}/${task.files.length})` : '文件' }}
          </n-button>
          <n-button
            v-if="task.status === 'downloading' || task.status === 'fetching-metadata'"
            size="small"
            @click="torrentPause(task.infoHash)"
          >暂停</n-button>
          <n-button v-if="torrentResumeVisible(task)" size="small" @click="torrentResume(task.infoHash)">续传</n-button>
          <n-button size="small" @click="torrentRemove(task.infoHash)">删除</n-button>
        </div>
      </div>
      <div class="set-hint">删除只移除任务；勾选「同时删除文件」才清磁盘数据。任务历史不会进入 WebDAV 云同步。</div>
      <div class="set-row" style="margin-top: 8px;">
        <span class="set-text">删除任务时同时删除文件</span>
        <n-switch v-model:value="torrentDeleteData" />
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">下载设置</h3>
      <div class="set-row">
        <span class="set-text">复制磁力链接时自动弹出添加（剪贴板监听）</span>
        <n-switch v-model:value="torrentStore.clipboardWatch" />
      </div>
      <div class="set-hint">只在剪贴板内容以 magnet:? 开头时触发，其余内容不读取；已添加过的链接不会重复弹出。</div>
      <div class="set-row">
        <span class="set-text">启用 DHT（关闭后仅 tracker 可用）</span>
        <n-switch v-model:value="torrentStore.dht" />
      </div>
      <div class="set-row">
        <span class="set-text">磁盘缓存上限（GB）</span>
        <div class="slider-wrap">
          <n-slider v-model:value="torrentDiskCapGb" :min="1" :max="100" :step="1" style="width: 160px;" />
          <span class="set-val">{{ torrentDiskCapGb }} GB</span>
        </div>
      </div>
      <div class="set-row">
        <span class="set-text">数据目录</span>
        <n-button size="small" @click="openTorrentDir">打开目录</n-button>
      </div>
    </section>

    <!-- 文件勾选弹框：添加/续传后选择要下载的文件，确认前不下载 -->
    <TorrentFileSelectModal
      :show="fileModal.show"
      :name="fileModal.name"
      :files="fileModal.files"
      :initial-selected="fileModal.initialSelected"
      @confirm="onFileModalConfirm"
      @close="fileModal.show = false"
    />
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.set-val { font-size: 13px; color: var(--text-secondary); font-weight: 500; font-variant-numeric: tabular-nums; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.slider-wrap { display: flex; align-items: center; gap: 12px; }

.torrent-add-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 8px;
}
.torrent-error {
  margin-top: 6px;
  color: #e88080;
  font-size: 12.5px;
  white-space: pre-wrap;
}
.torrent-task {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}
.torrent-task:last-of-type {
  border-bottom: none;
}
.torrent-task-line {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.torrent-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.torrent-status {
  flex-shrink: 0;
  max-width: 55%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.torrent-task-actions {
  display: flex;
  gap: 8px;
  align-self: flex-end;
}
</style>
