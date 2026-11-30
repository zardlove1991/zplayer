// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { resetDesktopPlatformForTest, setDesktopPlatform } from '@/platform/current'
import { createFakePlatform } from '../../../test/fake-platform'
import { useAppUpdateStore } from '../../stores/app-update'
import AboutSettings from './AboutSettings.vue'

let fake: ReturnType<typeof createFakePlatform>
beforeEach(() => {
  fake = createFakePlatform()
  setDesktopPlatform(fake.platform)
  setActivePinia(createPinia())
})
afterEach(() => resetDesktopPlatformForTest())

function mountWith(patch: Record<string, unknown>) {
  const store = useAppUpdateStore()
  store.$patch(patch)
  return mount(AboutSettings)
}

describe('AboutSettings 更新 UI', () => {
  it('下载失败显示重试下载 + 错误文本', () => {
    const w = mountWith({ state: 'available', latestVersion: '2.0.0', failureStage: 'download', error: 'net down' })
    expect(w.text()).toContain('重试下载')
    expect(w.text()).toContain('net down')
  })
  it('安装失败显示重试安装', () => {
    const w = mountWith({ state: 'downloaded', failureStage: 'install', error: 'install fail' })
    expect(w.text()).toContain('重试安装')
  })
  it('下载中显示字节文本', () => {
    const w = mountWith({ state: 'downloading', downloadedBytes: 12.3 * 1024 ** 2, totalBytes: 45.6 * 1024 ** 2, progress: 27 })
    expect(w.text()).toContain('12.3 MB / 45.6 MB')
  })
  it('total 未知显示正在下载 + indeterminate', () => {
    const w = mountWith({ state: 'downloading', totalBytes: null })
    expect(w.text()).toContain('正在下载…')
    expect(w.find('.progress-wrap.indeterminate').exists()).toBe(true)
  })
  it('版本空态不显示假版本', () => {
    const w = mountWith({ currentVersion: '' })
    expect(w.text()).toContain('未知版本')
    expect(w.text()).not.toContain('1.1.1')
  })
})