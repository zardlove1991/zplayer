// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSettingStore } from '@zplayer/shared/video'
import { useThemeColor } from '@zplayer/app-core/composables/useThemeColor'

beforeEach(() => {
  const pinia = createPinia()
  setActivePinia(pinia)
  document.documentElement.removeAttribute('style')
})

it('蓝紫主题注入第二色和渐变', () => {
  const store = useSettingStore()
  store.setThemeColor('blue-violet')
  useThemeColor()
  const style = document.documentElement.style
  expect(style.getPropertyValue('--accent')).toBe('#4F7CFF')
  expect(style.getPropertyValue('--accent-secondary')).toBe('#8A5CFF')
  expect(style.getPropertyValue('--accent-gradient')).toBe('linear-gradient(90deg, #4F7CFF, #8A5CFF)')
  expect(style.getPropertyValue('--on-primary')).toBe('#080B14')
})

it('旧主题第二色回退为主色', () => {
  const store = useSettingStore()
  store.setThemeColor('green')
  useThemeColor()
  const style = document.documentElement.style
  expect(style.getPropertyValue('--accent-secondary')).toBe('#10b981')
  expect(style.getPropertyValue('--accent-gradient')).toBe('linear-gradient(90deg, #10b981, #10b981)')
})
