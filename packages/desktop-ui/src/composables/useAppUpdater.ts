import { onMounted, onUnmounted, reactive, ref } from 'vue'
import { getDesktopPlatform } from '@/platform/current'
import type { UpdatePayload as PlatformUpdatePayload } from '@/platform/types'

type UpdaterState = 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'

/** 端内扩展字段（available）+ 平台载荷合并；apply 以平台形态为准 */
interface UpdatePayload extends PlatformUpdatePayload {
  state?: UpdaterState
  available?: boolean
}

export function useAppUpdater() {
  const state = ref<UpdaterState>('idle')
  const currentVersion = ref('')
  const latestVersion = ref('')
  const releaseNotes = ref('')
  const progress = ref(0)
  const error = ref('')
  const checking = ref(false)
  const portable = ref(false)

  const cleanups: Array<() => void> = []

  function apply(payload?: PlatformUpdatePayload) {
    if (!payload || typeof payload !== 'object') return
    if (payload.state) state.value = payload.state as UpdaterState
    if (typeof payload.currentVersion === 'string') currentVersion.value = payload.currentVersion
    if (typeof payload.latestVersion === 'string') latestVersion.value = payload.latestVersion
    if (typeof payload.releaseNotes === 'string') releaseNotes.value = payload.releaseNotes
    if (typeof payload.progress === 'number') progress.value = payload.progress
    if (typeof payload.error === 'string') error.value = payload.error
    if (typeof payload.portable === 'boolean') portable.value = payload.portable
  }

  async function refresh() {
    if (!getDesktopPlatform().capabilities.updater) return
    try { apply(await getDesktopPlatform().updater.status()) } catch {}
  }

  async function check() {
    if (!getDesktopPlatform().capabilities.updater || checking.value) return
    checking.value = true
    state.value = 'checking'
    error.value = ''
    try {
      apply(await getDesktopPlatform().updater.check())
    } catch (e: any) {
      state.value = 'error'
      error.value = e?.message || '检查更新失败'
    } finally {
      checking.value = false
    }
  }

  async function download() {
    if (!getDesktopPlatform().capabilities.updater) return
    try { apply(await getDesktopPlatform().updater.download()) } catch {}
  }

  async function cancel() {
    if (!getDesktopPlatform().capabilities.updater) return
    try { apply(await getDesktopPlatform().updater.cancel()) } catch {}
  }

  async function install() {
    if (!getDesktopPlatform().capabilities.updater) return
    try { await getDesktopPlatform().updater.install() } catch {}
  }

  function bind() {
    // capability 关闭（Tauri P2 无更新器）时整段跳过，避免 onEvent 抛 unsupported 成启动期未捕获异常
    if (!getDesktopPlatform().capabilities.updater) return
    const off = getDesktopPlatform().updater.onEvent(payload => apply(payload))
    cleanups.push(off)
    refresh()
  }

  onMounted(bind)
  onUnmounted(() => {
    cleanups.forEach((off) => off())
    cleanups.length = 0
  })

  return reactive({
    state,
    currentVersion,
    latestVersion,
    releaseNotes,
    progress,
    error,
    checking,
    portable,
    check,
    download,
    cancel,
    install,
    refresh,
  })
}
