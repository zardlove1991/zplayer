<script setup lang="ts">
// 全局剪贴板磁力宿主（迅雷式）：常驻 App 根，收到主进程 clipboard-magnet 事件即弹出
// 磁力添加弹窗；负责把剪贴板监听开关（持久化在 torrent store）同步给主进程。
// 主进程对每条链接的去重额度在广播时就消耗掉了，所以「打字中暂缓」的补弹责任在本组件。
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import TorrentAddModal from './TorrentAddModal.vue'
import { useTorrentStore } from '@/stores/torrent'
import { useTorrentEvents } from '@/composables/useTorrentPlayer'
import { getDesktopPlatform } from '@/platform/current'

const router = useRouter()
const torrentStore = useTorrentStore()
const message = useMessage()

const show = ref(false)
const initialMagnet = ref('')
let pendingWhileTyping = ''
let pendingTimer: number | undefined

function isTypingTarget(): boolean {
  const el = document.activeElement as HTMLElement | null
  const tag = el?.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable === true
}

function openModal(magnetURI: string) {
  initialMagnet.value = magnetURI
  show.value = true
}

function stopPendingTimer() {
  if (pendingTimer) { clearInterval(pendingTimer); pendingTimer = undefined }
  pendingWhileTyping = ''
}

// 打字中挂起的链接：每 800ms 探一次，焦点离开输入框就补弹
function flushPending() {
  if (!pendingWhileTyping || show.value) return
  if (isTypingTarget()) return
  const magnet = pendingWhileTyping
  stopPendingTimer()
  openModal(magnet)
}

useTorrentEvents((payload) => {
  if (payload.type !== 'clipboard-magnet' || !payload.magnetURI) return
  // 已添加过的种子：给明确反馈而不是沉默，也不弹窗
  if (payload.alreadyAdded) { message.info('该磁力已在下载任务中，未重复添加'); return }
  if (isTypingTarget() && !show.value) {
    pendingWhileTyping = payload.magnetURI
    if (!pendingTimer) pendingTimer = window.setInterval(flushPending, 800)
    return
  }
  openModal(payload.magnetURI)
})

function onClose() {
  show.value = false
  // 关掉且没添加：通知主进程解除触发快照。否则剪贴板内容没变时（lastClipboardText 相同）
  // 同一条链接再复制也不会再弹——正是「第二次失效」的来源
  if (initialMagnet.value) {
    getDesktopPlatform().legacy.invoke('zplayer:torrent:clipboard-rearm', { magnetURI: initialMagnet.value }).catch(() => {})
  }
}

function onPlay(payload: { infoHash: string, filePath: string }) {
  show.value = false
  // Player 深链分支（route.query.torrent/file）直连本地流服务，从任意页面可达。
  // file 不做 encodeURIComponent：vue-router 对 query 值自带一次编解码，Player 侧
  // 直接读 route.query.file 即可，两侧再手动编码会不成对（文件名含 % 时炸）
  router.push({ path: '/player', query: { torrent: payload.infoHash, file: payload.filePath } })
}

onMounted(() => {
  getDesktopPlatform().legacy.invoke('zplayer:torrent:set-clipboard-watch', { enabled: torrentStore.clipboardWatch }).catch(() => {})
})
watch(() => torrentStore.clipboardWatch, (v) => {
  getDesktopPlatform().legacy.invoke('zplayer:torrent:set-clipboard-watch', { enabled: v }).catch(() => {})
})
onUnmounted(() => stopPendingTimer())
</script>

<template>
  <TorrentAddModal
    v-if="show"
    :key="initialMagnet"
    :show="true"
    :initial-magnet="initialMagnet"
    @close="onClose"
    @play="onPlay"
  />
</template>
