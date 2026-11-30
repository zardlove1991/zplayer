// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'
import { setDesktopPlatform } from '@/platform/current'
import { createFakePlatform } from '../../../test/fake-platform'
import AboutSettings from './AboutSettings.vue'

it('极简 props：显示 Lite 名称与传入版本，隐藏更新卡片', () => {
  setDesktopPlatform(createFakePlatform().platform)
  setActivePinia(createPinia())
  const wrapper = mount(AboutSettings, {
    props: { showUpdater: false, version: '9.9.9', appName: 'ZPlayer Lite' },
  })
  expect(wrapper.text()).toContain('ZPlayer Lite')
  expect(wrapper.text()).toContain('v9.9.9')
  expect(wrapper.text()).not.toContain('应用更新')
})