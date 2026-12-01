// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import MinimalSidebar from './MinimalSidebar.vue'

describe('MinimalSidebar', () => {
  it('只有四个入口', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:p(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/')
    const wrapper = mount(MinimalSidebar, { global: { plugins: [pinia, router] } })
    const text = wrapper.text()
    for (const label of ['首页', '搜索', '收藏', '设置'])
      expect(text).toContain(label)
  })
})