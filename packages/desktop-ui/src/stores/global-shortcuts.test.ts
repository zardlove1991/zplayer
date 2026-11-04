import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { DEFAULT_GLOBAL_SHORTCUTS, useGlobalShortcutsStore } from './global-shortcuts'
import { setDesktopPlatform } from '@/platform/current'
import type { DesktopPlatform } from '@/platform/types'

describe('global shortcuts store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  /** P1 Task 6 起走平台契约：stub shortcuts 桥（通道语义与 Electron 适配器一致） */
  function stubElectron(invoke: (channel: string, payload?: unknown) => Promise<unknown>) {
    setDesktopPlatform({
      capabilities: {
        settingsNavigation: true, videoCache: true, localNovel: true, updater: true,
        globalShortcuts: true, legacyServices: true,
      },
      shortcuts: {
        get: () => invoke('shortcuts:get'),
        set: (config: any) => invoke('shortcuts:set', config),
      },
    } as unknown as DesktopPlatform)
  }

  it('loads config and per-action registration status', async () => {
    stubElectron(async channel => {
      if (channel !== 'shortcuts:get') throw new Error(`unexpected channel: ${channel}`)
      return {
        config: { ...DEFAULT_GLOBAL_SHORTCUTS, enabled: false },
        status: {
          playPause: 'registered',
          previous: 'failed',
          next: 'failed',
          volumeUp: 'failed',
          volumeDown: 'failed',
          togglePlayer: 'failed',
        },
      }
    })
    const store = useGlobalShortcutsStore()

    await store.load()

    expect(store.config.enabled).toBe(false)
    expect(store.registrationStatus.playPause).toBe('registered')
    expect(store.registrationStatus.previous).toBe('failed')
  })

  it('rolls renderer config back when registration fails', async () => {
    const previous = { ...DEFAULT_GLOBAL_SHORTCUTS, playPause: 'CmdOrCtrl+Alt+P' }
    const restoredStatus = {
      playPause: 'registered',
      previous: 'registered',
      next: 'registered',
      volumeUp: 'failed',
      volumeDown: 'registered',
      togglePlayer: 'registered',
    }
    stubElectron(async channel => {
      if (channel !== 'shortcuts:set') throw new Error(`unexpected channel: ${channel}`)
      return {
        ok: false,
        error: '快捷键注册失败：MediaPlayPause',
        config: previous,
        status: restoredStatus,
      }
    })
    const store = useGlobalShortcutsStore()
    store.config.playPause = 'MediaPlayPause'

    await expect(store.save({ ...store.config })).rejects.toThrow('快捷键注册失败：MediaPlayPause')

    expect(store.config.playPause).toBe('CmdOrCtrl+Alt+P')
    expect(store.registrationStatus.volumeUp).toBe('failed')
    expect(store.registrationStatus.playPause).toBe('registered')
  })
})
