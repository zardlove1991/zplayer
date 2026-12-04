// @vitest-environment happy-dom
// 选集面板：跨季不重号、Esc 可关、正在播放的集高亮。
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { DavSeries } from '@/utils/dav-group'
import DavEpisodePicker from './DavEpisodePicker.vue'

function makeSeries(names: string[]): DavSeries {
  const files = names.map(name => ({ href: `/${name}`, name, isDir: false, size: 1024 })) as any[]
  return {
    key: 'show',
    title: 'Show',
    cover: files[0],
    files,
    episodeCount: files.length,
    totalSize: files.length * 1024,
    isSeries: true,
  }
}

describe('DavEpisodePicker', () => {
  it('跨季文件显示季集号，避免 S01E01 / S02E01 都显示成 01', () => {
    const wrapper = mount(DavEpisodePicker, {
      props: { series: makeSeries(['Show.S01E01.mkv', 'Show.S02E01.mkv']) },
    })
    const labels = wrapper.findAll('.dav-picker-no').map(el => el.text())
    expect(labels).toEqual(['S1E01', 'S2E01'])
  })

  it('没有季号时保持两位集号', () => {
    const wrapper = mount(DavEpisodePicker, {
      props: { series: makeSeries(['剑来01.mp4', '剑来02.mp4']) },
    })
    expect(wrapper.findAll('.dav-picker-no').map(el => el.text())).toEqual(['01', '02'])
  })

  it('Esc 关闭面板', async () => {
    const wrapper = mount(DavEpisodePicker, { props: { series: makeSeries(['a.mp4', 'b.mp4']) } })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('activeHref 高亮正在播放的集，点击发出 pick', async () => {
    const series = makeSeries(['a.mp4', 'b.mp4'])
    const wrapper = mount(DavEpisodePicker, { props: { series, activeHref: '/b.mp4' } })
    expect(wrapper.findAll('.dav-picker-item')[1]!.classes()).toContain('active')
    await wrapper.findAll('.dav-picker-item')[1]!.trigger('click')
    expect(wrapper.emitted('pick')?.[0]).toEqual([series.files[1]])
    wrapper.unmount()
  })
})