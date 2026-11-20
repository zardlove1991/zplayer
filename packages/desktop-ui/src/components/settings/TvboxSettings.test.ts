// @vitest-environment happy-dom
// TVBox 导入页还原（OD tvbox-import.html）挂载测试：空态引导 / 添加并首次同步 /
// 内联校验 / 同 URL 重同步 / 卡片开关与范围 / 删除确认清源 / 多仓勾选。
// 网络层 mock fetchTvboxConfig，解析/映射/store 链路走真实实现。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { NMessageProvider } from 'naive-ui'
import { useSiteStore } from '@zplayer/shared/video'
import { fetchTvboxConfig, useTvboxStore } from '@zplayer/shared/tvbox'
import { resetDesktopPlatformForTest, setDesktopPlatform } from '@/platform/current'
import { createFakePlatform } from '../../../test/fake-platform'
import TvboxSettings from './TvboxSettings.vue'
import TvboxSubscriptionCard from './tvbox/TvboxSubscriptionCard.vue'

// mock 传输层本体（client.ts）：barrel re-export 与 useTvboxConfig 内部 '../client'
// 导入解析到同一文件，两条路径（添加时首拉 / 同步时重拉）同时命中
vi.mock('../../../../shared/src/tvbox/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../../shared/src/tvbox/client')>()
  return { ...mod, fetchTvboxConfig: vi.fn() }
})
const mockFetch = vi.mocked(fetchTvboxConfig)

const SINGLE_CONFIG = JSON.stringify({
  sites: [{ key: 'cms1', name: '测试采集', type: 1, api: 'https://api.example.com/v1' }],
  lives: [],
})
const MULTI_CONFIG = JSON.stringify({
  urls: [
    { url: 'https://cfg.example.com/sub1.json', name: '子配置 1' },
    { url: 'https://cfg.example.com/sub2.json', name: '子配置 2' },
  ],
})

// useMessage 需要 NMessageProvider 祖先
const Harness = defineComponent({
  setup() {
    return () => h(NMessageProvider, null, { default: () => h(TvboxSettings) })
  },
})

beforeEach(() => {
  setActivePinia(createPinia())
  setDesktopPlatform(createFakePlatform().platform)
  mockFetch.mockReset()
})

afterEach(() => {
  resetDesktopPlatformForTest()
  document.body.replaceChildren()
})

describe('tvbox 导入页 · 空态与添加', () => {
  it('空态显示轨道插画与引导，点击按钮聚焦地址输入', async () => {
    const w = mount(Harness, { attachTo: document.body })
    expect(w.text()).toContain('还没有配置订阅')
    expect(w.get('.count-pill').text()).toBe('0')
    expect(w.find('.sync-all').exists()).toBe(false)
    await w.get('.empty-actions button').trigger('click')
    expect(document.activeElement?.id).toBe('tvbox-config-url')
    w.unmount()
  })

  it('添加订阅后自动首次同步并重置表单', async () => {
    mockFetch.mockResolvedValue(SINGLE_CONFIG)
    const w = mount(Harness)
    const urlInput = w.get('#tvbox-config-url')
    await urlInput.setValue('https://cfg.example.com/tvbox.json')
    await w.get('form').trigger('submit')
    await flushPromises()

    const store = useTvboxStore()
    expect(store.subscriptions).toHaveLength(1)
    expect(store.subscriptions[0].name).toBe('cfg.example.com')
    expect(store.subscriptions[0].lastSyncAt).toBeGreaterThan(0)
    expect(w.text()).toContain('已同步')
    expect((urlInput.element as HTMLInputElement).value).toBe('')
    w.unmount()
  })

  it('无效地址内联报错且不添加', async () => {
    const w = mount(Harness)
    await w.get('#tvbox-config-url').setValue('notaurl')
    await w.get('form').trigger('submit')
    expect(w.get('.field-error').text()).toContain('地址格式无效')
    expect(useTvboxStore().subscriptions).toHaveLength(0)
    w.unmount()
  })

  it('同 URL 已存在时不新建，直接重新同步', async () => {
    const store = useTvboxStore()
    store.addSubscription({ name: '已有订阅', url: 'https://cfg.example.com/tvbox.json' })
    mockFetch.mockResolvedValue(SINGLE_CONFIG)
    const w = mount(Harness)
    await w.get('#tvbox-config-url').setValue('https://cfg.example.com/tvbox.json')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(store.subscriptions).toHaveLength(1)
    expect(store.subscriptions[0].lastSyncAt).toBeGreaterThan(0)
    w.unmount()
  })

  it('多仓配置展开勾选面板，按所选添加独立订阅', async () => {
    mockFetch.mockResolvedValue(MULTI_CONFIG)
    const w = mount(Harness)
    await w.get('#tvbox-config-url').setValue('https://cfg.example.com/fast.json')
    await w.get('form').trigger('submit')
    await flushPromises()

    expect(w.text()).toContain('检测到多仓配置')
    expect(w.text()).toContain('2 个子配置')
    const items = w.findAll('.multi-item')
    expect(items).toHaveLength(2)
    await items[0].trigger('click')
    expect(w.get('.multi-add').text()).toContain('添加所选 · 1')
    await w.get('.multi-add').trigger('click')

    const store = useTvboxStore()
    expect(store.subscriptions).toHaveLength(1)
    expect(store.subscriptions[0].url).toBe('https://cfg.example.com/sub1.json')
    w.unmount()
  })
})

describe('tvbox 导入页 · 订阅卡片', () => {
  it('启用开关与导入范围回写 store，状态 pill 随停用切换', async () => {
    const store = useTvboxStore()
    store.addSubscription({ name: '卡片订阅', url: 'https://cfg.example.com/card.json' })
    const w = mount(Harness)
    const card = w.findComponent(TvboxSubscriptionCard)
    expect(card.get('.pill').text()).toBe('待同步')

    await card.findAll('.rz-toggle')[0].trigger('click')
    expect(store.subscriptions[0].enabled).toBe(false)
    expect(card.get('.pill').text()).toBe('已停用')

    await card.findAll('.scope-btn')[0].trigger('click')
    expect(store.subscriptions[0].importSites).toBe(false)
    w.unmount()
  })

  it('删除订阅经弹窗确认，按真实库存计数并清理命名空间源', async () => {
    const store = useTvboxStore()
    const sub = store.addSubscription({ name: '待删订阅', url: 'https://cfg.example.com/del.json' })
    const siteStore = useSiteStore()
    siteStore.importSites([
      { id: `tvbox_${sub.id}_k`, name: '导入源', url: 'https://api.example.com', type: 't1', enabled: true },
    ])
    const w = mount(Harness)
    w.findComponent(TvboxSubscriptionCard).vm.$emit('remove')
    await nextTick()
    await flushPromises()

    const modal = document.body.querySelector('.tvbox-confirm')
    expect(modal?.textContent).toContain('删除订阅？')
    expect(modal?.textContent).toContain('1 个点播源')
    const confirmBtn = Array.from(document.body.querySelectorAll('.btn-danger'))
      .find(b => b.textContent === '删除并清理') as HTMLButtonElement
    confirmBtn.click()
    await nextTick()

    expect(store.subscriptions).toHaveLength(0)
    expect(siteStore.sites).toHaveLength(0)
    w.unmount()
  })
})