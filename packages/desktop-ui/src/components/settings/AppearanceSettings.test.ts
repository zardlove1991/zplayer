// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { useSettingStore } from '@zplayer/shared/video'
import AppearanceSettings from './AppearanceSettings.vue'

beforeEach(() => {
  const pinia = createPinia()
  setActivePinia(pinia)
})

it('蓝紫色卡是带名称和选中态的按钮', async () => {
  const store = useSettingStore()
  store.setThemeColor('green')
  const wrapper = mount(AppearanceSettings)
  const swatch = wrapper.get('button[aria-label="蓝紫"]')
  expect(swatch.attributes('aria-pressed')).toBe('false')
  expect(swatch.attributes('style')).toContain('linear-gradient')
  await swatch.trigger('click')
  expect(store.themeColorValue).toBe('blue-violet')
  expect(swatch.attributes('aria-pressed')).toBe('true')
  wrapper.unmount()
})
