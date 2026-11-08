import { expect, it } from 'vitest'
import { resolveSettingsSection, SETTINGS_SECTIONS } from './settings-sections'

it('旧 discover 深链不再解析为设置页', () => {
  expect(SETTINGS_SECTIONS).not.toContain('discover')
  expect(resolveSettingsSection('discover')).toBeNull()
  expect(resolveSettingsSection('appearance')).toBe('appearance')
})

it('保留旧版聚合插件深链别名', () => {
  expect(resolveSettingsSection('aggregate-plugin')).toBe('sync')
})

it('非字符串与未知值一律回退为空', () => {
  expect(resolveSettingsSection(undefined)).toBeNull()
  expect(resolveSettingsSection(['appearance'])).toBeNull()
  expect(resolveSettingsSection('__unknown__')).toBeNull()
})
