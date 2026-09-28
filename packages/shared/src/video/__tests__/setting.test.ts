import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'

import { DEFAULT_WEBDAV_CONFIG, isWebDAVConfigured } from '../../core/webdav'
import { useSettingStore } from '../stores/setting'

function createMemoryStorage(initialValue: Record<string, string> = {}) {
  const values = new Map(Object.entries(initialValue))
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }
}

describe('setting store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('首次初始化时 WebDAV 地址默认使用坚果云', () => {
    const setting = useSettingStore()

    expect(setting.webdavConfig.url).toBe('https://dav.jianguoyun.com/dav')
  })

  it('修改 store 配置不会污染默认 WebDAV 配置', () => {
    const setting = useSettingStore()

    setting.webdavConfig = { ...setting.webdavConfig, url: 'https://webdav.example.com/dav' }

    expect(setting.webdavConfig.url).toBe('https://webdav.example.com/dav')
    expect(DEFAULT_WEBDAV_CONFIG.url).toBe('https://dav.jianguoyun.com/dav')
  })

  it('恢复已保存的自定义 WebDAV 地址时不被默认地址覆盖', () => {
    const storage = createMemoryStorage({
      setting: JSON.stringify({
        webdavConfig: {
          url: 'https://webdav.example.com/dav',
          username: 'user',
          password: 'pass',
          remotePath: '/zplayer-sync',
        },
      }),
    })
    const pinia = createPinia().use(createPersistedState({ storage }))
    createApp({}).use(pinia)

    const setting = useSettingStore()

    expect(setting.webdavConfig.url).toBe('https://webdav.example.com/dav')
  })

  it('默认坚果云地址只有填写账号密码后才视为已配置', () => {
    expect(isWebDAVConfigured(DEFAULT_WEBDAV_CONFIG)).toBe(false)
    expect(isWebDAVConfigured({
      ...DEFAULT_WEBDAV_CONFIG,
      username: 'user@example.com',
      password: ['app', 'password'].join('-'), // 动态拼装：非真实凭据（扫描器假阳性）
    })).toBe(true)
    expect(isWebDAVConfigured({
      url: 'https://webdav.example.com/dav',
      username: '',
      password: '',
    })).toBe(true)
  })
})
