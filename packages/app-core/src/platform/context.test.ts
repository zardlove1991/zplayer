import { beforeEach, expect, it } from 'vitest'
import { getAppPlatform, setAppPlatform } from './context'

beforeEach(() => setAppPlatform({ settingsNavigation: undefined, home: undefined }))

it('settingsNavigation capability 可注入可读取', () => {
  setAppPlatform({ settingsNavigation: false })
  expect(getAppPlatform().settingsNavigation).toBe(false)
  setAppPlatform({ settingsNavigation: true })
  expect(getAppPlatform().settingsNavigation).toBe(true)
})

it('缺省（未注入）时为 undefined——消费方按 falsy 隐藏桌面专属入口', () => {
  expect(getAppPlatform().settingsNavigation).toBeUndefined()
})

it('home 缺省为 classic 语义，desktop 可注入 redesign Hero', () => {
  expect(getAppPlatform().home).toBeUndefined()
  const Hero = { template: '<div />' }
  setAppPlatform({ home: { variant: 'redesign', hero: Hero } })
  expect(getAppPlatform().home).toEqual({ variant: 'redesign', hero: Hero })
})
