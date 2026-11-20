// @vitest-environment happy-dom
// 桌面设置导航不再暴露「首页发现」；首页 Hero 配置（首页）与其余入口保持完整。
import { afterEach, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { setDesktopPlatform, resetDesktopPlatformForTest } from '../platform/current'
import { createFakePlatform } from '../../test/fake-platform'
import SettingsNav from './SettingsNav.vue'

afterEach(() => resetDesktopPlatformForTest())

it('不再显示首页发现', () => {
  setDesktopPlatform(createFakePlatform().platform)
  const wrapper = mount(SettingsNav, {
    props: { modelValue: 'appearance-home' },
    // naive-ui 的组件名是 Icon；stub 键须匹配组件名而非导入别名。
    global: { stubs: { Icon: true } },
  })
  expect(wrapper.text()).not.toContain('首页发现')
  expect(wrapper.text()).toContain('外观与首页')
  wrapper.unmount()
})

it('点击条目仍向父级同步 section', async () => {
  setDesktopPlatform(createFakePlatform().platform)
  const wrapper = mount(SettingsNav, {
    props: { modelValue: 'appearance-home' },
    global: { stubs: { Icon: true } },
  })
  const target = wrapper.findAll('.nav-item').find(el => el.text().includes('播放与元数据'))
  await target!.trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['playback-meta'])
  wrapper.unmount()
})

it('整合后导航 13 项（full capability）', () => {
  setDesktopPlatform(createFakePlatform().platform)
  const w = mount(SettingsNav, { props: { modelValue: 'appearance-home' }, global: { stubs: { Icon: true } } })
  expect(w.findAll('.nav-item')).toHaveLength(13)
  expect(w.text()).toContain('内容源')
  expect(w.text()).toContain('同步与分享')
  expect(w.text()).toContain('扩展与集成')
  expect(w.text()).not.toContain('源诊断')
  w.unmount()
})
