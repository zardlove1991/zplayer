// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import MinimalApp from './MinimalApp.vue'

describe('MinimalApp', () => {
  it('渲染侧栏与内容区，不渲染音乐底栏', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:p(.*)*', component: { template: '<div class="page-stub" />' } }],
    })
    await router.push('/')
    const wrapper = mount(MinimalApp, {
      global: {
        plugins: [pinia, router],
        stubs: {
          WindowControls: true,
          TopBarHistory: true,
          TopBarTheme: true,
          ToastHost: true,
          HomeSearchBox: true,
        },
      },
    })
    expect(wrapper.find('.app-layout').exists()).toBe(true)
    expect(wrapper.find('.page-stub').exists()).toBe(true)
    expect(wrapper.find('footer.player-bar').exists()).toBe(false)
  })
})