import { onMounted, onUnmounted, reactive, ref } from 'vue'

type UpdaterState = 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'

interface UpdatePayload {
  state?: UpdaterState
  currentVersion?: string
  latestVersion?: string
  releaseNotes?: string
  progress?: number
  error?: string
  portable?: boolean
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

  function apply(payload?: UpdatePayload) {
    if (!payload || typeof payload !== 'object') return
    if (payload.state) state.value = payload.state
    if (typeof payload.currentVersion === 'string') currentVersion.value = payload.currentVersion
    if (typeof payload.latestVersion === 'string') latestVersion.value = payload.latestVersion
    if (typeof payload.releaseNotes === 'string') releaseNotes.value = payload.releaseNotes
    if (typeof payload.progress === 'number') progress.value = payload.progress
    if (typeof payload.error === 'string') error.value = payload.error
    if (typeof payload.portable === 'boolean') portable.value = payload.portable
  }

  async function refresh() {
    const api = window.electronAPI
    if (!api?.invoke) return
    try { apply(await api.invoke('update:status')) } catch {}
  }

  async function check() {
    const api = window.electronAPI
    if (!api?.invoke || checking.value) return
    checking.value = true
    state.value = 'checking'
    error.value = ''
    try {
      apply(await api.invoke('update:check'))
    } catch (e: any) {
      state.value = 'error'
      error.value = e?.message || '检查更新失败'
    } finally {
      checking.value = false
    }
  }

  async function download() {
    const api = window.electronAPI
    if (!api?.invoke) return
    try { apply(await api.invoke('update:download')) } catch {}
  }

  async function cancel() {
    const api = window.electronAPI
    if (!api?.invoke) return
    try { apply(await api.invoke('update:cancel')) } catch {}
  }

  async function install() {
    const api = window.electronAPI
    if (!api?.invoke) return
    try { await api.invoke('update:install') } catch {}
  }

  function bind() {
    const api = window.electronAPI
    if (!api?.on) return
    const channels = [
      'update:checking',
      'update:available',
      'update:not-available',
      'update:download-progress',
      'update:downloaded',
      'update:error',
    ] as const
    for (const channel of channels) {
      const off = api.on(channel, (payload) => apply(payload))
      cleanups.push(off)
    }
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
