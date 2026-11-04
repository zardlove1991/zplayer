import { reactive, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { getDesktopPlatform } from '@/platform/current'

export type GlobalShortcutAction =
  | 'playPause'
  | 'previous'
  | 'next'
  | 'volumeUp'
  | 'volumeDown'
  | 'togglePlayer'

export type GlobalShortcutRegistrationState = 'registered' | 'failed' | 'disabled'
export type GlobalShortcutRegistrationStatus = Record<GlobalShortcutAction, GlobalShortcutRegistrationState>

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

const DEFAULT_REGISTRATION_STATUS: GlobalShortcutRegistrationStatus = {
  playPause: 'failed',
  previous: 'failed',
  next: 'failed',
  volumeUp: 'failed',
  volumeDown: 'failed',
  togglePlayer: 'failed',
}

export const useGlobalShortcutsStore = defineStore('global-shortcuts-config', () => {
  const config = reactive<GlobalShortcutsConfig>({ ...DEFAULT_GLOBAL_SHORTCUTS })
  const registrationStatus = shallowRef<GlobalShortcutRegistrationStatus>({ ...DEFAULT_REGISTRATION_STATUS })
  const loading = ref(false)
  const saving = ref(false)

  function normalizeStatus(input?: Partial<GlobalShortcutRegistrationStatus>) {
    return Object.fromEntries(
      GLOBAL_SHORTCUT_FIELDS.map(({ action }) => [
        action,
        input?.[action] === 'registered' || input?.[action] === 'disabled' ? input[action] : 'failed',
      ]),
    ) as GlobalShortcutRegistrationStatus
  }

  async function load() {
    const platform = getDesktopPlatform()
    if (!platform.capabilities.globalShortcuts || loading.value) return
    loading.value = true
    try {
      // preload.invoke 未暴露泛型参数,返回类型用 as 定型
      const result = await platform.shortcuts.get() as {
        config: GlobalShortcutsConfig
        status: Partial<GlobalShortcutRegistrationStatus>
      }
      Object.assign(config, result.config)
      registrationStatus.value = normalizeStatus(result.status)
    }
    catch (error) {
      console.warn('[shortcuts] load failed:', error)
    }
    finally {
      loading.value = false
    }
  }

  async function save(next: GlobalShortcutsConfig = { ...config }) {
    const platform = getDesktopPlatform()
    if (!platform.capabilities.globalShortcuts || saving.value) return false
    saving.value = true
    try {
      // preload.invoke 未暴露泛型参数,返回类型用 as 定型
      const result = await platform.shortcuts.set(next) as {
        ok: boolean
        error?: string
        config: GlobalShortcutsConfig
        status?: Partial<GlobalShortcutRegistrationStatus>
      }
      if (!result?.ok) {
        if (result?.config) Object.assign(config, result.config)
        registrationStatus.value = normalizeStatus(result?.status)
        throw new Error(result?.error || '快捷键保存失败')
      }
      Object.assign(config, result.config)
      registrationStatus.value = normalizeStatus(result.status)
      return true
    }
    finally {
      saving.value = false
    }
  }

  async function reset() {
    return await save({ ...DEFAULT_GLOBAL_SHORTCUTS })
  }

  return { config, registrationStatus, loading, saving, load, save, reset }
})
