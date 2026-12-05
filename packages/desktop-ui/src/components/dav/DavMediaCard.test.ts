// @vitest-environment happy-dom
// 媒体墙卡片：进入视口才请求取图，图片失败上报，无图走图标态。
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DavMediaCard from './DavMediaCard.vue'

afterEach(() => vi.unstubAllGlobals())

const video = { href: '/A.mp4', name: 'A.mp4', isDir: false, size: 1024 } as any

describe('DavMediaCard', () => {
  it('挂载即请求取图（无 IntersectionObserver 时立即）', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const w = mount(DavMediaCard, { props: { entry: video, kind: 'video' } })
    expect(w.emitted('request')).toHaveLength(1)
  })

  it('有图时渲染 img，加载失败上报 image-error', async () => {
    const w = mount(DavMediaCard, {
      props: { entry: video, kind: 'video', info: { state: 'ready', imageUrl: 'x', imageKind: 'poster' } },
    })
    const img = w.find('img')
    expect(img.exists()).toBe(true)
    await img.trigger('error')
    expect(w.emitted('image-error')).toHaveLength(1)
  })

  it('无图时渲染图标态并可点击打开', async () => {
    const w = mount(DavMediaCard, { props: { entry: video, kind: 'video' } })
    expect(w.find('img').exists()).toBe(false)
    await w.find('button').trigger('click')
    expect(w.emitted('open')).toHaveLength(1)
  })

  it('文件夹卡片显示文件夹语义', () => {
    const w = mount(DavMediaCard, { props: { entry: { ...video, href: '/TV/', name: 'TV', isDir: true }, kind: 'dir' } })
    expect(w.text()).toContain('TV')
    expect(w.find('.dav-card--dir').exists()).toBe(true)
  })

  const imageEntry = { href: '/a.jpg', name: 'a.jpg', isDir: false, size: 2048 } as any

  it('图片卡：缩略图就绪时直接渲染，不再请求', async () => {
    const w = mount(DavMediaCard, {
      props: {
        entry: imageEntry,
        kind: 'image',
        imageSrc: 'http://proxy/a.jpg',
        thumb: { state: 'ready', url: 'blob:thumb' },
      },
    })
    expect(w.emitted('request')).toBeUndefined()
    expect(w.find('img').attributes('src')).toBe('blob:thumb')
    expect(w.find('.dav-card--square').exists()).toBe(true)
    await w.find('button').trigger('click')
    expect(w.emitted('open')).toHaveLength(1)
  })

  it('图片卡：缩略图生成中显示骨架，并请求生成', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const w = mount(DavMediaCard, {
      props: { entry: imageEntry, kind: 'image', imageSrc: 'http://proxy/a.jpg', thumb: { state: 'pending' } },
    })
    expect(w.emitted('request')).toHaveLength(1)
    expect(w.find('img').exists()).toBe(false)
    expect(w.find('.dav-card-skeleton').exists()).toBe(true)
  })

  it('图片卡：缩略图失败回退原图；原图也失败 → 图标态', async () => {
    const w = mount(DavMediaCard, {
      props: {
        entry: imageEntry,
        kind: 'image',
        imageSrc: 'http://proxy/a.jpg',
        thumb: { state: 'ready', url: 'blob:thumb' },
      },
    })
    await w.find('img').trigger('error')
    // 缩略图失败只上报，由父组件把状态改成 failed 后回退原图
    expect(w.emitted('image-error')).toHaveLength(1)

    await w.setProps({ thumb: { state: 'failed' } })
    expect(w.find('img').attributes('src')).toBe('http://proxy/a.jpg')
    await w.find('img').trigger('error')
    expect(w.find('img').exists()).toBe(false)
    expect(w.find('.dav-card-icon--image').exists()).toBe(true)
  })

  it('图片卡：不传 thumb 时直接用原图', () => {
    const w = mount(DavMediaCard, {
      props: { entry: imageEntry, kind: 'image', imageSrc: 'http://proxy/a.jpg' },
    })
    expect(w.find('img').attributes('src')).toBe('http://proxy/a.jpg')
  })

  it('文件夹有歌手头像时渲染封面，失败上报 image-error', async () => {
    const w = mount(DavMediaCard, {
      props: {
        entry: { href: '/周杰伦/', name: '周杰伦', isDir: true } as any,
        kind: 'dir',
        folderCover: { state: 'ready', url: 'https://img/artist.jpg' },
      },
    })
    // 有/无封面的文件夹卡高度必须一致：不能给有封面的加方形 aspect-ratio 覆盖
    expect(w.find('.dav-card--artist').exists()).toBe(false)
    expect(w.find('.dav-card--dir').exists()).toBe(true)
    const img = w.find('img')
    expect(img.attributes('src')).toBe('https://img/artist.jpg')
    await img.trigger('error')
    expect(w.emitted('image-error')).toHaveLength(1)
  })
})