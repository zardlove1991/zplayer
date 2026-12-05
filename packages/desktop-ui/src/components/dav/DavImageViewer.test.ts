// @vitest-environment happy-dom
// 图片全屏预览：切换 / 键盘 / 关闭 / 加载失败兜底 / 双击缩放。
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DavImageViewer from './DavImageViewer.vue'

const items = [
  { name: 'a.jpg', url: 'http://x/a.jpg', size: 2 * 1024 * 1024 },
  { name: 'b.png', url: 'http://x/b.png' },
]

describe('DavImageViewer', () => {
  it('渲染当前图片、序号与大小', () => {
    const w = mount(DavImageViewer, { props: { items, index: 0 } })
    expect(w.find('img').attributes('src')).toBe('http://x/a.jpg')
    expect(w.text()).toContain('1 / 2')
    expect(w.text()).toContain('2.0 MB')
  })

  it('左右切换循环（按钮 + 方向键）', async () => {
    const w = mount(DavImageViewer, { props: { items, index: 0 } })
    await w.find('.dav-viewer-nav--next').trigger('click')
    expect(w.emitted('change')?.[0]).toEqual([1])
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    expect(w.emitted('change')?.[1]).toEqual([1]) // (0 - 1 + 2) % 2
  })

  it('Esc 关闭；图片加载失败显示提示', async () => {
    const w = mount(DavImageViewer, { props: { items, index: 0 } })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(w.emitted('close')).toHaveLength(1)

    await w.find('img').trigger('error')
    expect(w.find('img').exists()).toBe(false)
    expect(w.text()).toContain('图片加载失败')
  })

  it('双击在 1x / 2x 之间切换缩放', async () => {
    const w = mount(DavImageViewer, { props: { items, index: 0 } })
    const img = w.find('img')
    await img.trigger('dblclick')
    expect(img.attributes('style')).toContain('scale(2)')
    await img.trigger('dblclick')
    expect(img.attributes('style')).toContain('scale(1)')
  })

  it('单张图片不显示切换按钮', () => {
    const w = mount(DavImageViewer, { props: { items: [items[0]], index: 0 } })
    expect(w.find('.dav-viewer-nav').exists()).toBe(false)
  })
})
