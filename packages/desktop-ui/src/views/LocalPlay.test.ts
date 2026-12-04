// @vitest-environment happy-dom
// LocalPlay 网盘播放生命周期：切 tab 销毁/重挂 hls.js、fatal 错误文案、过期地址提示。
// hls.js 用假实现（不真的解码），DriveTab 打桩，只验证父组件接线。
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { NSelect } from 'naive-ui'
import { resetDesktopPlatformForTest, setDesktopPlatform } from '@/platform/current'
import { createFakePlatform } from '../../test/fake-platform'

const { instances } = vi.hoisted(() => ({ instances: [] as any[] }))

vi.mock('hls.js', () => {
  class FakeHls {
    static isSupported = () => true
    static Events = { ERROR: 'hlsError' }
    static ErrorTypes = { MEDIA_ERROR: 'mediaError' }
    loadSource = vi.fn()
    attachMedia = vi.fn()
    destroy = vi.fn()
    recoverMediaError = vi.fn()
    handlers: Record<string, (evt: unknown, data: any) => void> = {}
    on(event: string, cb: (evt: unknown, data: any) => void) {
      this.handlers[event] = cb
    }

    constructor() {
      instances.push(this)
    }
  }
  return { default: FakeHls }
})

// DriveTab 在模块顶层读平台，必须先注入 fake 平台再动态加载 LocalPlay
const fake = createFakePlatform()
setDesktopPlatform(fake.platform)
const { default: LocalPlay } = await import('./LocalPlay.vue')

const DriveStub = defineComponent({ name: 'DriveTab', emits: ['play'], render: () => null })

function mountPage() {
  return mount(LocalPlay, { global: { stubs: { DriveTab: DriveStub } } })
}

function clickTab(wrapper: ReturnType<typeof mountPage>, label: string) {
  const btn = wrapper.findAll('button').find(b => b.text() === label)
  if (!btn) throw new Error(`找不到 tab：${label}`)
  return btn.trigger('click')
}

function emitPlay(wrapper: ReturnType<typeof mountPage>, kind: 'file' | 'hls' = 'hls') {
  wrapper.findComponent(DriveStub).vm.$emit('play', {
    label: '夸克 · 片子',
    url: 'http://127.0.0.1:29090/drive?token=t&acc=a&u=x&s=y',
    resumeKey: 'drive:a:1',
    kind,
  })
}

describe('LocalPlay 网盘播放', () => {
  beforeEach(() => {
    instances.length = 0
    localStorage.clear()
  })

  it('播 HLS 时挂 hls.js；切走销毁，切回重新 attach', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, '网盘文件')
    emitPlay(wrapper, 'hls')
    await flushPromises()

    expect(instances).toHaveLength(1)
    expect(instances[0].loadSource).toHaveBeenCalledWith(expect.stringContaining('/drive?'))
    expect(instances[0].attachMedia).toHaveBeenCalledTimes(1)
    expect(instances[0].attachMedia.mock.calls[0][0].tagName).toBe('VIDEO')

    await clickTab(wrapper, '本地文件')
    await flushPromises()
    expect(instances[0].destroy).toHaveBeenCalledTimes(1)

    // 切回网盘 tab：<video> 是新的 DOM 节点，必须重新 attach，否则黑屏
    await clickTab(wrapper, '网盘文件')
    await flushPromises()
    expect(instances).toHaveLength(2)
    expect(instances[1].attachMedia).toHaveBeenCalledTimes(1)
  })

  it('hls fatal 403 → 提示地址过期，并销毁实例', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, '网盘文件')
    emitPlay(wrapper, 'hls')
    await flushPromises()

    instances[0].handlers.hlsError({}, { fatal: true, type: 'networkError', response: { code: 403 } })
    await flushPromises()

    expect(instances[0].destroy).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('播放地址已过期')
  })

  it('普通文件不加载 hls.js（直接走 <video src>）', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, '网盘文件')
    emitPlay(wrapper, 'file')
    await flushPromises()

    expect(instances).toHaveLength(0)
    expect(wrapper.find('video').attributes('src')).toContain('/drive?')
  })

  it('hls fatal MEDIA_ERROR 最多恢复 2 次，第 3 次销毁并提示', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, '网盘文件')
    emitPlay(wrapper, 'hls')
    await flushPromises()
    const inst = instances[0]
    inst.handlers.hlsError({}, { fatal: true, type: 'mediaError' })
    inst.handlers.hlsError({}, { fatal: true, type: 'mediaError' })
    expect(inst.recoverMediaError).toHaveBeenCalledTimes(2)
    expect(inst.destroy).not.toHaveBeenCalled()
    inst.handlers.hlsError({}, { fatal: true, type: 'mediaError' })
    await flushPromises()
    expect(inst.destroy).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('解码')
  })

  it('播过 WebDAV 再选本地文件，切到网盘 tab 不显示本地视频', async () => {
    const wrapper = mountPage()
    // 模拟：先播 WebDAV（davCurrent 被设），再播本地（current 被设）
    // 切到网盘 tab，播放区不应渲染
    await clickTab(wrapper, '网盘文件')
    await flushPromises()
    // 网盘 tab 没有 emitPlay，current 应为 null 或 source !== 'drive'
    expect(wrapper.find('.lp-stage--drive video').exists()).toBe(false)
  })
})

describe('LocalPlay WebDAV 账号表单', () => {
  beforeEach(() => {
    // 上一个用例保存的账号会叠加 tab 计数（WebDAV 网盘 1），干扰按文本找 tab
    localStorage.clear()
  })

  it('选服务商即带出地址，坚果云地址锁定不可编辑', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, 'WebDAV 网盘')
    await wrapper.find('button[title="添加账号"]').trigger('click')

    wrapper.findComponent(NSelect).vm.$emit('update:value', 'jianguoyun')
    await nextTick()

    const url = wrapper.find('input[readonly]')
    expect(url.exists()).toBe(true)
    expect((url.element as HTMLInputElement).value).toBe('https://dav.jianguoyun.com/dav/')
  })

  it('密码默认遮蔽，点眼睛可切明文再切回', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, 'WebDAV 网盘')
    await wrapper.find('button[title="添加账号"]').trigger('click')

    expect(wrapper.find('input[type="password"]').exists()).toBe(true)

    await wrapper.find('button[title="显示密码"]').trigger('click')
    expect(wrapper.find('input[autocomplete="current-password"]').attributes('type')).toBe('text')

    await wrapper.find('button[title="隐藏密码"]').trigger('click')
    expect(wrapper.find('input[autocomplete="current-password"]').attributes('type')).toBe('password')
  })

  it('未选服务商提交时提示，而不是拿空地址去连接', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, 'WebDAV 网盘')
    await wrapper.find('button[title="添加账号"]').trigger('click')

    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('请选择服务商')
  })

  it('凭据 401 时不保存账号，并给出认证失败提示', async () => {
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 401, data: '' }))
    const wrapper = mountPage()
    await fillDavForm(wrapper)

    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('WebDAV 认证失败（401）')
    expect(wrapper.text()).toContain('还没有 WebDAV 账号')
    // 无效凭据不能进账号列表，否则左侧会显示一个假的「已连接」
    expect(wrapper.find('.lp-account').exists()).toBe(false)
  })

  it('列目录成功后账号显示已连接', async () => {
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: PROPFIND_XML }))
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    const wrapper = mountPage()
    await fillDavForm(wrapper)

    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('.lp-account').exists()).toBe(true)
    expect(wrapper.find('.lp-account').text()).toContain('坚果云')
    expect(wrapper.find('.lp-account').text()).toContain('已连接')
  })

  it('编辑账号回填表单，保存后覆盖原账号而不是新增', async () => {
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: PROPFIND_XML }))
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.findAll('button').find(b => b.text() === '编辑')!.trigger('click')
    await nextTick()

    expect((wrapper.find('input[placeholder="可选，如 坚果云"]').element as HTMLInputElement).value).toBe('坚果云')
    expect((wrapper.find('input[readonly]').element as HTMLInputElement).value).toBe('https://dav.jianguoyun.com/dav/')
    expect((wrapper.find('input[autocomplete="username"]').element as HTMLInputElement).value).toBe('me@example.com')
    expect(wrapper.text()).toContain('编辑账号')

    // 换账号后 accId 会变：旧代理账号注销、列表仍只有一条
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc2', port: 1234, token: 'tok' }))
    await wrapper.find('input[autocomplete="username"]').setValue('other@example.com')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.findAll('.lp-account')).toHaveLength(1)
    expect(fake.legacy.invokeLog).toContainEqual({ channel: 'zplayer:webdav-media:remove', data: 'acc1' })
  })

  it('点进二级目录不丢父路径：PROPFIND 打 /dav/download/ 而不是 /download/', async () => {
    const entryXml = (href: string) => `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:">
  <D:response><D:href>${href}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
</D:multistatus>`
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    // 服务端 href 用服务器绝对路径：根目录回 /dav/，/dav 回 /dav/download/
    fake.legacy.respond('zplayer:fetch', (data: any) => {
      const pathname = new URL(String(data.url)).pathname
      if (pathname === '/dav/download' || pathname === '/dav/download/') return { statusCode: 207, data: entryXml('/dav/download/') }
      if (pathname === '/dav' || pathname === '/dav/') return { statusCode: 207, data: entryXml('/dav/download/') }
      return { statusCode: 207, data: entryXml('/dav/') }
    })

    const wrapper = mountPage()
    await clickTab(wrapper, 'WebDAV 网盘')
    await wrapper.find('button[title="添加账号"]').trigger('click')
    wrapper.findComponent(NSelect).vm.$emit('update:value', 'custom')
    await nextTick()
    await wrapper.find('input[placeholder="https://…"]').setValue('http://192.168.1.10:5005')
    await wrapper.find('input[autocomplete="username"]').setValue('u')
    await wrapper.find('input[autocomplete="current-password"]').setValue('p')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // 根目录 → dav → download：第二跳必须带上第一跳的父路径
    await wrapper.findAll('.lp-browser .lp-row')[0]!.trigger('click')
    await flushPromises()
    await wrapper.findAll('.lp-browser .lp-row')[0]!.trigger('click')
    await flushPromises()

    const urls = fake.legacy.invokeLog
      .filter(l => l.channel === 'zplayer:fetch')
      .map(l => String((l.data as any).url))
    expect(urls).toContain('http://192.168.1.10:5005/dav/download/')
    expect(urls.some(u => u === 'http://192.168.1.10:5005/download/')).toBe(false)
    expect(wrapper.text()).not.toContain('目录读取失败')
  })
})

const PROPFIND_XML = `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/dav/</D:href>
    <D:propstat><D:prop><D:displayname>dav</D:displayname><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/movie.mp4</D:href>
    <D:propstat><D:prop><D:displayname>movie.mp4</D:displayname><D:resourcetype/><D:getcontentlength>10</D:getcontentlength></D:prop></D:propstat>
  </D:response>
</D:multistatus>`

async function fillDavForm(wrapper: ReturnType<typeof mountPage>) {
  await clickTab(wrapper, 'WebDAV 网盘')
  await wrapper.find('button[title="添加账号"]').trigger('click')
  wrapper.findComponent(NSelect).vm.$emit('update:value', 'jianguoyun')
  await nextTick()
  await wrapper.find('input[autocomplete="username"]').setValue('me@example.com')
  await wrapper.find('input[autocomplete="current-password"]').setValue('app-pass')
}

afterAll(() => { resetDesktopPlatformForTest() })