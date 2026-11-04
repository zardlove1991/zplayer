import { beforeEach, expect, it } from 'vitest'
import { getAppPlatform, setAppPlatform } from './context'

beforeEach(() => setAppPlatform({ settingsNavigation: undefined }))

it('settingsNavigation capability 可注入可读取', () => {
  setAppPlatform({ settingsNavigation: false })
  expect(getAppPlatform().settingsNavigation).toBe(false)
  setAppPlatform({ settingsNavigation: true })
  expect(getAppPlatform().settingsNavigation).toBe(true)
})

it('缺省（未注入）时为 undefined——消费方按 falsy 隐藏桌面专属入口', () => {
  expect(getAppPlatform().settingsNavigation).toBeUndefined()
})
