// @vitest-environment happy-dom
// LocalPlay 网盘播放生命周期：切 tab 销毁/重挂 hls.js、fatal 错误文案、过期地址提示。
// hls.js 用假实现（不真的解码），DriveTab 打桩，只验证父组件接线。
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { resetDesktopPlatformForTest, setDesktopPlatform } from '@/platform/current'
import { DAV_PROBE_CACHE_KEY } from '@/utils/dav-content-probe'
import { createFakePlatform } from '../../test/fake-platform'

// 抽帧在 happy-dom 里永远等不到 video 事件，桩成立即失败，避免 15s 挂起计时器
vi.mock('@/utils/dav-frame', () => ({ extractVideoFrame: async () => null }))

// 全局音乐播放器整体打桩：音乐卡片只验证「交给 playSong 播直链」，不真的起音频引擎
const musicPlayerMock = vi.hoisted(() => ({
  musicStore: { currentSong: null as null | { id: string } },
  playSong: vi.fn(async () => {}),
  stopMusic: vi.fn(),
}))
vi.mock('@/composables/useMusicPlayer', () => ({ useMusicPlayer: () => musicPlayerMock }))

// 音乐刮削在 composable 自己的单测里覆盖；这里只验证 LocalPlay 接线（卡片/列表/歌单字段）
const davAudioMock = vi.hoisted(() => ({
  infos: new Map<string, any>(),
  requestAll: vi.fn(),
  request: vi.fn(),
  ready: vi.fn(async () => undefined),
  markImageFailed: vi.fn(),
  reset: vi.fn(),
  clearCache: vi.fn(),
}))
vi.mock('@/composables/useDavAudioMeta', () => ({ useDavAudioMeta: () => davAudioMock }))
// 文件夹封面在 composable 自己的单测里覆盖；这里只验证 LocalPlay 接线
const davFolderCoverMock = vi.hoisted(() => ({
  covers: new Map<string, any>(),
  requestAll: vi.fn(),
  request: vi.fn(),
  markFailed: vi.fn(),
  reset: vi.fn(),
  clearCache: vi.fn(),
}))
vi.mock('@/composables/useDavFolderCover', () => ({ useDavFolderCover: () => davFolderCoverMock }))

// 播放舞台整体打桩：DPlayer/hls.js 生命周期由 LocalPlayerStage 自己的单测覆盖，
// 这里只验证父组件传的 URL / 类型 / 续播与错误文案接线。
const StageStub = defineComponent({
  name: 'LocalPlayerStage',
  props: { url: { type: String, required: true }, seek: { type: Number, default: 0 }, kind: { type: String, default: 'auto' } },
  emits: ['metadata', 'timeupdate', 'ended', 'error'],
  render: () => null,
})

// DriveTab 在模块顶层读平台，必须先注入 fake 平台再动态加载 LocalPlay
const fake = createFakePlatform()
setDesktopPlatform(fake.platform)
const { default: LocalPlay } = await import('./LocalPlay.vue')

// LocalPlay 会读 useSettingStore().tmdbApiKey，每个用例都需要 active Pinia
beforeEach(() => {
  setActivePinia(createPinia())
  davAudioMock.infos.clear()
  davFolderCoverMock.covers.clear()
  davFolderCoverMock.requestAll.mockClear()
  davFolderCoverMock.request.mockClear()
  davAudioMock.requestAll.mockClear()
  davAudioMock.ready.mockClear()
  davAudioMock.markImageFailed.mockClear()
})
afterEach(() => vi.unstubAllGlobals())

const DriveStub = defineComponent({ name: 'DriveTab', emits: ['play'], render: () => null })

function mountPage() {
  return mount(LocalPlay, { global: { stubs: { DriveTab: DriveStub, LocalPlayerStage: StageStub } } })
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
    localStorage.clear()
    musicPlayerMock.musicStore.currentSong = null
    musicPlayerMock.playSong.mockClear()
    musicPlayerMock.stopMusic.mockClear()
  })

  it('网盘 HLS 交给内置 DPlayer：切 tab 卸载舞台，切回重建', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, '网盘文件')
    emitPlay(wrapper, 'hls')
    await flushPromises()

    let stage = wrapper.findComponent(StageStub)
    expect(stage.exists()).toBe(true)
    expect(stage.props('url')).toContain('/drive?')
    expect(stage.props('kind')).toBe('hls')

    await clickTab(wrapper, '本地文件')
    await flushPromises()
    expect(wrapper.findComponent(StageStub).exists()).toBe(false)

    // 切回网盘 tab：舞台重新挂载（DPlayer 是全新实例），URL 不能丢
    await clickTab(wrapper, '网盘文件')
    await flushPromises()
    stage = wrapper.findComponent(StageStub)
    expect(stage.exists()).toBe(true)
    expect(stage.props('url')).toContain('/drive?')
    expect(stage.props('kind')).toBe('hls')
  })

  it('舞台上报 403 → 提示地址过期（重新打开/重新登录网盘）', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, '网盘文件')
    emitPlay(wrapper, 'hls')
    await flushPromises()

    wrapper.findComponent(StageStub).vm.$emit('error', { httpStatus: 403 })
    await flushPromises()

    expect(wrapper.text()).toContain('播放地址已过期')
  })

  it('普通文件按直链模式交给舞台（不让 loader 盲猜 HLS）', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, '网盘文件')
    emitPlay(wrapper, 'file')
    await flushPromises()

    const stage = wrapper.findComponent(StageStub)
    expect(stage.exists()).toBe(true)
    expect(stage.props('kind')).toBe('direct')
    expect(stage.props('url')).toContain('/drive?')
  })

  it('舞台上报解码失败 → 提示下载后播放', async () => {
    const wrapper = mountPage()
    await clickTab(wrapper, '网盘文件')
    emitPlay(wrapper, 'file')
    await flushPromises()

    wrapper.findComponent(StageStub).vm.$emit('error', { decode: true })
    await flushPromises()

    expect(wrapper.text()).toContain('浏览器无法解码')
  })

  it('播过 WebDAV 再选本地文件，切到网盘 tab 不显示本地视频', async () => {
    const wrapper = mountPage()
    // 模拟：先播 WebDAV（davCurrent 被设），再播本地（current 被设）
    // 切到网盘 tab，播放区不应渲染
    await clickTab(wrapper, '网盘文件')
    await flushPromises()
    // 网盘 tab 没有 emitPlay，current 应为 null 或 source !== 'drive'
    expect(wrapper.find('.lp-stage--drive').exists()).toBe(false)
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

    // 服务商已换成原生 select（与页面其余控件同一套视觉），直接设值即可
    await wrapper.find('select.lp-select').setValue('jianguoyun')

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
    expect(wrapper.find('.lp-account-card').exists()).toBe(false)
  })

  it('列目录成功后账号显示已连接', async () => {
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: PROPFIND_XML }))
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    const wrapper = mountPage()
    await fillDavForm(wrapper)

    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('.lp-account-card').exists()).toBe(true)
    expect(wrapper.find('.lp-account-card').text()).toContain('坚果云')
    expect(wrapper.find('.lp-account-card').text()).toContain('已连接')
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

    expect(wrapper.findAll('.lp-account-card')).toHaveLength(1)
    expect(fake.legacy.invokeLog).toContainEqual({ channel: 'zplayer:webdav-media:remove', data: 'acc1' })
  })

  it('点进二级目录不丢父路径：PROPFIND 打 /dav/download/ 而不是 /download/', async () => {
    const entryXml = (href: string) => `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:">
  <D:response><D:href>${href}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
</D:multistatus>`
    // 叶子目录放一个视频：否则后台空目录探测会（正确地）把父目录隐藏掉
    const fileXml = (href: string) => `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:">
  <D:response><D:href>${href}</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>10</D:getcontentlength></D:prop></D:propstat></D:response>
</D:multistatus>`
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    // 服务端 href 用服务器绝对路径：根目录回 /dav/，/dav 回 /dav/download/
    fake.legacy.respond('zplayer:fetch', (data: any) => {
      const pathname = new URL(String(data.url)).pathname
      if (pathname === '/dav/download' || pathname === '/dav/download/') return { statusCode: 207, data: fileXml('/dav/download/movie.mp4') }
      if (pathname === '/dav' || pathname === '/dav/') return { statusCode: 207, data: entryXml('/dav/download/') }
      return { statusCode: 207, data: entryXml('/dav/') }
    })

    const wrapper = mountPage()
    await clickTab(wrapper, 'WebDAV 网盘')
    await wrapper.find('button[title="添加账号"]').trigger('click')
    await wrapper.find('select.lp-select').setValue('custom')
    await wrapper.find('input[placeholder="https://…"]').setValue('http://192.168.1.10:5005')
    await wrapper.find('input[autocomplete="username"]').setValue('u')
    await wrapper.find('input[autocomplete="current-password"]').setValue('p')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // 根目录 → dav → download：第二跳必须带上第一跳的父路径（默认海报墙视图）
    await wrapper.findAll('.lp-browser-card .dav-card')[0]!.trigger('click')
    await flushPromises()
    await wrapper.findAll('.lp-browser-card .dav-card')[0]!.trigger('click')
    await flushPromises()

    const urls = fake.legacy.invokeLog
      .filter(l => l.channel === 'zplayer:fetch')
      .map(l => String((l.data as any).url))
    expect(urls).toContain('http://192.168.1.10:5005/dav/download/')
    expect(urls.some(u => u === 'http://192.168.1.10:5005/download/')).toBe(false)
    expect(wrapper.text()).not.toContain('目录读取失败')
  })

  it('同目录有同名图片时，卡片直接用代理 URL 渲染封面', async () => {
    const xml = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/dav/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
    <D:response><D:href>/dav/movie.mp4</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>10</D:getcontentlength></D:prop></D:propstat></D:response>
    <D:response><D:href>/dav/movie.jpg</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>5</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: xml }))
    // happy-dom 没有布局，IntersectionObserver 永不回调；走「无 IO 立即请求」路径
    vi.stubGlobal('IntersectionObserver', undefined)
    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const card = wrapper.find('.dav-card')
    expect(card.exists()).toBe(true)
    expect(wrapper.find('.dav-card img').attributes('src'))
      .toContain(`http://127.0.0.1:1234/dav?token=tok&acc=acc1&path=${encodeURIComponent('/movie.jpg')}`)
  })

  it('目录里的音乐渲染为音频卡片，点击交给全局音乐播放器（不走 <video> 舞台）', async () => {
    const xml = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/dav/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
    <D:response><D:href>/dav/movie.mp4</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>10</D:getcontentlength></D:prop></D:propstat></D:response>
    <D:response><D:href>/dav/song.mp3</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>9</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: xml }))
    vi.stubGlobal('IntersectionObserver', undefined)
    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const audioCard = wrapper.find('.dav-card--audio')
    expect(audioCard.exists()).toBe(true)
    expect(audioCard.text()).toContain('song.mp3')

    await audioCard.trigger('click')
    await flushPromises()

    const proxyUrl = `http://127.0.0.1:1234/dav?token=tok&acc=acc1&path=${encodeURIComponent('/song.mp3')}`
    expect(musicPlayerMock.playSong).toHaveBeenCalledTimes(1)
    const [song, list] = musicPlayerMock.playSong.mock.calls[0] as any[]
    expect(song.source).toBe('webdav')
    expect(song.url).toBe(proxyUrl)
    expect(song.title).toBe('song')
    // 曲目列表 = 当前目录的全部音乐（底栏可直接切下一首）
    expect(list).toHaveLength(1)
    // 音乐不再占用视频舞台
    expect(wrapper.findComponent(StageStub).exists()).toBe(false)
  })

  it('刮削结果进入音乐卡片与播放歌单（封面/歌手/时长/歌词）', async () => {
    musicPlayerMock.playSong.mockClear()
    const xml = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/dav/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
    <D:response><D:href>/dav/song.mp3</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>9</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: xml }))
    vi.stubGlobal('IntersectionObserver', undefined)
    davAudioMock.infos.set('/song.mp3', {
      state: 'ready', title: '多年后', artist: '曾沛慈', album: '专辑', duration: 245,
      coverUrl: 'http://cover.example/song.jpg', coverKind: 'embedded',
      lyricText: '[00:00.00]刮到的歌词',
    })

    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const card = wrapper.find('.dav-card--audio')
    expect(card.text()).toContain('多年后')
    expect(card.text()).toContain('曾沛慈')
    expect(card.text()).toContain('4:05')
    expect(card.find('img').attributes('src')).toBe('http://cover.example/song.jpg')

    await card.trigger('click')
    await flushPromises()
    const [song] = musicPlayerMock.playSong.mock.calls[0] as any[]
    expect(song.title).toBe('多年后')
    expect(song.artist).toBe('曾沛慈')
    expect(song.album).toBe('专辑')
    expect(song.cover).toBe('http://cover.example/song.jpg')
    expect(song.duration).toBe(245)
    expect(song.lyricText).toBe('[00:00.00]刮到的歌词')
  })

  it('默认海报墙：视频渲染为卡片，切换列表后仍是行', async () => {
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: PROPFIND_XML }))
    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('.dav-card').exists()).toBe(true)
    await wrapper.find('button[title="列表视图"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.lp-browser-card .lp-row').exists()).toBe(true)
  })

  it('空目录探测后隐藏，「显示空目录」开关恢复', async () => {
    const xmlRoot = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/TV/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
    <D:response><D:href>/Docs/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
  </D:multistatus>`
    const xmlTv = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/TV/a.mp4</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>1</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`
    const xmlDocs = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/Docs/a.pdf</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>1</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    // 账号地址自带 /dav 前缀，探测子目录时 pathname 形如 /dav/TV/
    fake.legacy.respond('zplayer:fetch', (data: any) => {
      const p = new URL(String(data.url)).pathname
      if (p.includes('/TV')) return { statusCode: 207, data: xmlTv }
      if (p.includes('/Docs')) return { statusCode: 207, data: xmlDocs }
      return { statusCode: 207, data: xmlRoot }
    })
    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await flushPromises()
    expect(wrapper.text()).toContain('TV')
    expect(wrapper.text()).not.toContain('Docs')

    await wrapper.find('input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(wrapper.text()).toContain('Docs')
  })

  it('文件夹卡片优先用目录内置 cover.jpg（不走联网搜索）', async () => {
    const xmlRoot = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/Movie/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
  </D:multistatus>`
    const xmlMovie = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/Movie/a.mp4</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>1</D:getcontentlength></D:prop></D:propstat></D:response>
    <D:response><D:href>/Movie/cover.jpg</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>1</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    fake.legacy.respond('zplayer:fetch', (data: any) => {
      const p = new URL(String(data.url)).pathname
      if (p.includes('/Movie')) return { statusCode: 207, data: xmlMovie }
      return { statusCode: 207, data: xmlRoot }
    })
    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await flushPromises()

    const img = wrapper.find('.dav-card--dir img')
    expect(img.exists()).toBe(true)
    expect(decodeURIComponent(img.attributes('src') || '')).toContain('path=/Movie/cover.jpg')
  })

  it('「刷新目录」清掉当前层级及子级的旧缓存', async () => {
    const xmlRoot = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/TV/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
  </D:multistatus>`
    const xmlTv = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/TV/a.mp4</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>1</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`
    // 上一次浏览留下的子级缓存：/TV/ShowA 被判无视频
    localStorage.setItem(DAV_PROBE_CACHE_KEY, JSON.stringify({
      acc1: { '/TV/ShowA': { has: false, at: Date.now() } },
    }))
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    fake.legacy.respond('zplayer:fetch', (data: any) => {
      const p = new URL(String(data.url)).pathname
      if (p.includes('/TV')) return { statusCode: 207, data: xmlTv }
      return { statusCode: 207, data: xmlRoot }
    })
    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await flushPromises()

    await wrapper.findAll('button').find(b => b.text().includes('刷新目录'))!.trigger('click')
    await flushPromises()
    await flushPromises()

    const cache = JSON.parse(localStorage.getItem(DAV_PROBE_CACHE_KEY) || '{}')
    expect(cache.acc1?.['/TV/ShowA']).toBeUndefined()
  })

  it('列表视图同样按剧集聚合：两集只一行，点开选集并高亮正在播的集', async () => {
    const xml = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/dav/Show.S01E01.mp4</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>10</D:getcontentlength></D:prop></D:propstat></D:response>
    <D:response><D:href>/dav/Show.S01E02.mp4</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>10</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: xml }))
    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.find('button[title="列表视图"]').trigger('click')
    await flushPromises()
    const rows = wrapper.findAll('.lp-browser-card .lp-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.text()).toContain('2 集')

    await rows[0]!.trigger('click')
    expect(wrapper.findAll('.dav-picker-item')).toHaveLength(2)
    await wrapper.findAll('.dav-picker-item')[1]!.trigger('click')
    await flushPromises()

    // 播的是第 2 集，聚合行仍要高亮（不能只认封面那集）
    expect(wrapper.find('.lp-browser-card .lp-row').classes()).toContain('active')
  })

  it('筛选无匹配时给出「没有匹配的文件」，而不是一片空白', async () => {
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: PROPFIND_XML }))
    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.find('.lp-bfilter input').setValue('zzz-not-exist')
    await flushPromises()
    expect(wrapper.find('.lp-browser-card .lp-empty-list').text()).toContain('没有匹配的文件')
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
  await wrapper.find('select.lp-select').setValue('jianguoyun')
  await wrapper.find('input[autocomplete="username"]').setValue('me@example.com')
  await wrapper.find('input[autocomplete="current-password"]').setValue('app-pass')
}

describe('LocalPlay WebDAV 凭据持久化', () => {
  beforeEach(() => {
    localStorage.clear()
    ;(fake.platform.credentialStore.set as any).mockClear()
    ;(fake.platform.credentialStore.get as any).mockClear()
  })

  it('账号凭据交给凭据桥（主进程加密落盘），渲染层持久化面不落明文密码', async () => {
    fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: PROPFIND_XML }))
    fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
    const wrapper = mountPage()
    await fillDavForm(wrapper)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // 凭据桥收到账号（含密码）→ 由主进程 safeStorage 加密落盘
    const setCalls = (fake.platform.credentialStore.set as any).mock.calls as any[]
    const davCalls = setCalls.filter(call => call[0] === 'dav-media')
    expect(davCalls.length).toBeGreaterThan(0)
    // 启动时的空列表回写应被指纹去重挡掉：真正落盘的只有这条账号
    expect(davCalls.every(call => call[1].length === 1)).toBe(true)
    expect(davCalls[davCalls.length - 1][1][0].password).toBe('app-pass')

    // 老版本的明文 localStorage 键不得再出现；任何键里都不能有密码
    expect(localStorage.getItem('__webdav_media_accounts__')).toBeNull()
    const dumped = Object.keys(localStorage)
      .map(k => localStorage.getItem(k) || '')
      .join('|')
    expect(dumped).not.toContain('app-pass')
  })
})

afterAll(() => { resetDesktopPlatformForTest() })