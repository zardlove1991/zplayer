// @vitest-environment happy-dom
// SharePosterModal 组件集成测试（契约：.zp-spec/share-dialog-contract.md §4）。
// 走真组件 + 模块单例 useSharePoster 链路（openShare → zplayer:share:prepare IPC → 海报生成 → 弹窗），
// mock 面：@/platform/current（legacy 桥按 channel 应答）、qrcode、@/utils/share-poster
// （generateSharePoster/generateQrDataUrl 直出固定 dataURL，不画 canvas）、naive-ui useMessage。
// ShareFlipCard / metal-reflection 走真实现：happy-dom 无 WebGL2，initMetalReflection 降级返回 null（CSS 兜底）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { useSharePoster } from '@/composables/useSharePoster'

import SharePosterModal from './SharePosterModal.vue'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(),
  generateSharePoster: vi.fn(),
  generateQrDataUrl: vi.fn(),
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(() => ({ destroy: () => {} })),
  },
}))

vi.mock('@/platform/current', () => ({
  getDesktopPlatform: () => ({ legacy: { invoke: mocks.invoke, on: mocks.on } }),
}))

vi.mock('qrcode', () => ({
  toDataURL: vi.fn(async () => 'data:image/png;base64,qr'),
}))

vi.mock('@/utils/share-poster', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    generateSharePoster: mocks.generateSharePoster,
    generateQrDataUrl: mocks.generateQrDataUrl,
  }
})

vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, useMessage: () => mocks.message }
})

const LAN_URL = 'http://192.168.1.5:29050/s/abc'
const RAW_URL = 'http://192.168.1.5/seg.m3u8'
const COVER_URL = 'http://img.example.com/cover.jpg'
const POSTER_URL = 'data:image/png;base64,poster'
const QR_URL = 'data:image/png;base64,qr'

function makeEntry() {
  return {
    kind: 'video' as const,
    title: '测试片',
    sourceName: '量子资源',
    coverUrl: COVER_URL,
    currentIndex: 0,
    items: [{ name: '第1集', url: RAW_URL }],
  }
}

/** 去空白对比：契约文案（影视 · 量子资源 / 1080 × 1620 · PNG）不锁空格形态 */
function flat(s: string): string {
  return s.replace(/\s+/g, '')
}

let pinia: ReturnType<typeof createPinia>
let wrapper: ReturnType<typeof mount> | undefined

function mountModal() {
  const w = mount(SharePosterModal, {
    global: { plugins: [pinia], stubs: { teleport: true } },
  })
  wrapper = w
  return w
}

/** openShare 是模块单例链路：先挂弹层组件，再经 useSharePoster().openShare 触发生成与弹窗 */
async function openShare() {
  const w = mountModal()
  await useSharePoster().openShare(makeEntry())
  await flushPromises()
  return w
}

/** .list 三行按可见文案找行（weixin busy / 完成态会换 label，断言需在换字前持引用） */
function findRow(w: ReturnType<typeof mount>, label: string) {
  const row = w.findAll('.list .r').find(r => r.text().includes(label))
  expect(row, `找不到包含「${label}」的 .r 行`).toBeDefined()
  return row!
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  localStorage.clear()
  mocks.invoke.mockReset()
  mocks.invoke.mockImplementation(async (channel: string) => {
    if (channel === 'zplayer:share:prepare')
      return { ok: true, url: LAN_URL, id: 'sh1' }
    if (channel === 'zplayer:share:save-file' || channel === 'zplayer:share:copy-image' || channel === 'zplayer:share:weixin-image')
      return { ok: true }
    return {}
  })
  mocks.on.mockReset()
  mocks.generateSharePoster.mockReset()
  mocks.generateSharePoster.mockResolvedValue({ dataUrl: POSTER_URL, width: 1080, height: 1620 })
  mocks.generateQrDataUrl.mockReset()
  mocks.generateQrDataUrl.mockResolvedValue(QR_URL)
  mocks.message.success.mockClear()
  mocks.message.error.mockClear()
  mocks.message.warning.mockClear()
  mocks.message.info.mockClear()
  mocks.message.loading.mockClear()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true })
})

afterEach(() => {
  if (wrapper) {
    wrapper.unmount()
    wrapper = undefined
  }
  // posterModal/posterQrMode/lastEntry 是模块级单例，逐用例复位防串场
  useSharePoster().closePosterModal()
})

describe('sharePosterModal', () => {
  it('用例1 lan 打开：sheet/kick/卡片标签/三行/开关/说明/规格/舞台背景', async () => {
    const w = await openShare()
    expect(mocks.invoke).toHaveBeenCalledWith('zplayer:share:prepare', expect.objectContaining({
      kind: 'video',
      title: '测试片',
      items: [{ name: '第1集', url: RAW_URL }],
    }))
    expect(w.find('.sheet').exists()).toBe(true)
    expect(flat(w.find('.kick').text())).toBe('分享海报')
    expect(w.find('.fc h3').text()).toBe('测试片')
    expect(flat(w.find('.ptag').text())).toContain('影视·量子资源')
    expect(flat(w.find('.pm').text())).toContain('共1项')
    expect(w.find('.pqr .cap').text()).toContain('扫码选集')
    const rows = w.findAll('.list .r')
    expect(rows).toHaveLength(3)
    const rowText = flat(rows.map(r => r.text()).join('\n'))
    expect(rowText).toContain('分享到微信')
    expect(rowText).toContain('保存海报')
    expect(rowText).toContain('复制播放链接')
    expect(findRow(w, '保存海报').find('.hint').text()).toMatch(/^PNG ·/)
    expect(w.find('.switch').attributes('aria-checked')).toBe('false')
    expect(flat(w.find('.qdesc').text())).toContain('局域网选集页')
    expect(flat(w.find('.spec').text())).toContain('1080×1620·PNG')
    expect(w.find('.stage-bg').attributes('src')).toBe(COVER_URL)
  })

  it('用例2 点卡片翻面：aria-pressed 与背面 aria-hidden 切换，再点恢复', async () => {
    const w = await openShare()
    expect(w.find('.fc').attributes('aria-pressed')).toBe('false')
    expect(w.find('.fc-face--back').attributes('aria-hidden')).toBe('true')
    await w.find('.fc').trigger('click')
    await flushPromises()
    expect(w.find('.fc').attributes('aria-pressed')).toBe('true')
    expect(w.find('.fc-face--back').attributes('aria-hidden')).toBe('false')
    await w.find('.fc').trigger('click')
    await flushPromises()
    expect(w.find('.fc').attributes('aria-pressed')).toBe('false')
    expect(w.find('.fc-face--back').attributes('aria-hidden')).toBe('true')
  })

  it('用例3 点开关切 raw：重新生成 + aria-checked=true + 文案切到播放地址', async () => {
    const w = await openShare()
    expect(mocks.generateSharePoster).toHaveBeenCalledTimes(1)
    await w.find('.switch').trigger('click')
    await flushPromises()
    expect(mocks.generateSharePoster).toHaveBeenCalledTimes(2)
    expect(w.find('.switch').attributes('aria-checked')).toBe('true')
    expect(w.find('.pqr .cap').text()).toContain('扫码接着看')
    expect(flat(w.find('.qdesc').text())).toContain('播放地址')
  })

  it('用例4 复制播放链接：clipboard.writeText 收到 payload + 行 is-done；在途重入 no-op', async () => {
    const w = await openShare()
    let releaseCopy!: () => void
    const writeText = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { releaseCopy = resolve }))
      .mockImplementation(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const row = findRow(w, '复制播放链接')
    await row.trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledTimes(1)
    // 重入守卫：posterAction 在途时再点同一行必须 no-op，不叠加第二次写剪贴板
    await row.trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledTimes(1)
    releaseCopy()
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(LAN_URL)
    expect(row.classes()).toContain('is-done')
  })

  it('用例5 保存海报：invoke save-file + 行 is-done（已保存）', async () => {
    const w = await openShare()
    const row = findRow(w, '保存海报')
    await row.trigger('click')
    await flushPromises()
    expect(mocks.invoke).toHaveBeenCalledWith('zplayer:share:save-file', {
      dataUrl: POSTER_URL,
      filename: '测试片-海报.png',
    })
    expect(row.classes()).toContain('is-done')
    expect(flat(row.text())).toContain('已保存')
  })

  it('用例6 分享到微信：invoke weixin-image ok → posterModal 置空（.sheet 消失）', async () => {
    const w = await openShare()
    const row = findRow(w, '分享到微信')
    await row.trigger('click')
    await flushPromises()
    expect(mocks.invoke).toHaveBeenCalledWith('zplayer:share:weixin-image', { dataUrl: POSTER_URL })
    expect(useSharePoster().posterModal.value).toBeNull()
    await vi.waitFor(() => expect(w.find('.sheet').exists()).toBe(false))
  })

  it('用例7 repaint：同 mode 重新生成（prepare 重打、lan 文案不变）', async () => {
    const w = await openShare()
    const prepareBefore = mocks.invoke.mock.calls.filter(([channel]) => channel === 'zplayer:share:prepare').length
    expect(mocks.generateSharePoster).toHaveBeenCalledTimes(1)
    await w.find('.repaint').trigger('click')
    await flushPromises()
    expect(mocks.generateSharePoster).toHaveBeenCalledTimes(2)
    const prepareAfter = mocks.invoke.mock.calls.filter(([channel]) => channel === 'zplayer:share:prepare').length
    expect(prepareAfter).toBe(prepareBefore + 1)
    expect(w.find('.switch').attributes('aria-checked')).toBe('false')
    expect(w.find('.pqr .cap').text()).toContain('扫码选集')
    expect(w.find('.sheet').exists()).toBe(true)
  })

  it('用例8 弹窗关闭后 unmount 无错', async () => {
    const w = await openShare()
    expect(w.find('.sheet').exists()).toBe(true)
    useSharePoster().closePosterModal()
    await flushPromises()
    await vi.waitFor(() => expect(w.find('.sheet').exists()).toBe(false))
    expect(() => w.unmount()).not.toThrow()
    wrapper = undefined // 已手动卸载，避免 afterEach 二次 unmount
  })
})
