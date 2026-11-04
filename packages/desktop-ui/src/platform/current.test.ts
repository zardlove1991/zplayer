import { beforeEach, expect, it } from 'vitest'
import { getDesktopPlatform, resetDesktopPlatformForTest, setDesktopPlatform } from './current'
import type { DesktopPlatform } from './types'

beforeEach(() => resetDesktopPlatformForTest())

it('未注入时给出明确错误', () => {
  expect(() => getDesktopPlatform()).toThrow('DesktopPlatform 尚未注入')
})

it('返回已注入平台且允许测试后清理', () => {
  const platform = { capabilities: { settingsNavigation: true } } as DesktopPlatform
  setDesktopPlatform(platform)
  expect(getDesktopPlatform()).toBe(platform)
  resetDesktopPlatformForTest()
  expect(() => getDesktopPlatform()).toThrow()
})
