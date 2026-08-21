import { reactive, ref } from 'vue'
import { defineStore } from 'pinia'

export type GlobalShortcutAction =
  | 'playPause'
  | 'previous'
  | 'next'
  | 'volumeUp'
  | 'volumeDown'
  | 'togglePlayer'

export interface GlobalShortcutsConfig {
  enabled: boolean
  playPause: string
  previous: string
  next: string
  volumeUp: string
  volumeDown: string
  togglePlayer: string
}

export const GLOBAL_SHORTCUT_FIELDS: Array<{ action: GlobalShortcutAction, label: string }> = [
  { action: 'playPause', label: '播放 / 暂停' },
  { action: 'previous', label: '上一首' },
  { action: 'next', label: '下一首' },
  { action: 'volumeUp', label: '音量增加' },
  { action: 'volumeDown', label: '音量减少' },
  { action: 'togglePlayer', label: '打开播放器' },
]

export const DEFAULT_GLOBAL_SHORTCUTS: GlobalShortcutsConfig = {
  enabled: true,
  playPause: 'MediaPlayPause',
  previous: 'MediaPreviousTrack',
  next: 'MediaNextTrack',
  volumeUp: 'Alt+ArrowUp',
  volumeDown: 'Alt+ArrowDown',
  togglePlayer: 'Alt+L',
}

export const useGlobalShortcutsStore = defineStore('global-shortcuts-config', () => {
  const config = reactive<GlobalShortcutsConfig>({ ...DEFAULT_GLOBAL_SHORTCUTS })
  const loading = ref(false)
  const saving = ref(false)

  async function load() {
    const api = window.electronAPI
    if (!api?.invoke || loading.value) return
    loading.value = true
    try {
      Object.assign(config, await api.invoke<GlobalShortcutsConfig>('shortcuts:get'))
    }
    catch (error) {
      console.warn('[shortcuts] load failed:', error)
    }
    finally {
      loading.value = false
    }
  }

  async function save(next: GlobalShortcutsConfig = { ...config }) {
    const api = window.electronAPI
    if (!api?.invoke || saving.value) return false
    saving.value = true
    try {
      const result = await api.invoke<{ ok: boolean, error?: string, config: GlobalShortcutsConfig }>(
        'shortcuts:set',
        next,
      )
      if (!result?.ok) throw new Error(result?.error || '快捷键保存失败')
      Object.assign(config, result.config)
      return true
    }
    finally {
      saving.value = false
    }
  }

  async function reset() {
    return await save({ ...DEFAULT_GLOBAL_SHORTCUTS })
  }

  return { config, loading, saving, load, save, reset }
})
