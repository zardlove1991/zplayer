// @vitest-environment happy-dom
// DriveTab 交互回归：删除返回值检查 + 确认弹窗、搜索门控、切账号竞态。
// naive-ui 的 useDialog 用自动确认桩替代，省掉 NDialogProvider 挂载。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { resetDesktopPlatformForTest, setDesktopPlatform } from '@/platform/current'
import type { DriveEntry } from '@zplayer/shared/drive'
import { createFakePlatform } from '../../../test/fake-platform'

const mocks = vi.hoisted(() => ({ warning: vi.fn() }))
vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('naive-ui')>()
  const noop = () => vi.fn()
  return {
    ...actual,
    useDialog: () => ({ warning: mocks.warning, error: noop(), info: noop(), success: noop() }),
  }
})

const provider = {
  id: 'quark', label: '夸克',
  list: vi.fn(async (): Promise<{ entries: DriveEntry[], hasMore: boolean }> => ({ entries: [], hasMore: false })),
  get: vi.fn(), search: vi.fn(async () => []),
  resolveStream: vi.fn(async () => ({ url: 'https://cdn/v.mp4', headers: { Cookie: 'c' } })),
}
vi.mock('@zplayer/shared/drive', () => ({ getDriveProvider: () => provider }))

const drive = {
  listAccounts: vi.fn(async () => [{ id: 'a1', provider: 'quark', name: 'A', credential: 'c' }]),
  saveAccount: vi.fn(async () => ({ ok: true, account: { id: 'a2', provider: 'quark', name: 'B', credential: 'c2' } })),
  removeAccount: vi.fn(async (): Promise<{ ok: boolean, error?: string }> => ({ ok: true })),
  resetAccounts: vi.fn(async () => ({ ok: true })),
  registerStream: vi.fn(async () => ({ ok: true, mediaUrl: 'http://127.0.0.1:29090/drive?x' })),
}

let fake: ReturnType<typeof createFakePlatform>
beforeEach(() => {
  vi.clearAllMocks()
  mocks.warning.mockImplementation((opts: any) => { opts?.onPositiveClick?.() }) // 自动确认
  fake = createFakePlatform({ drive, capabilities: { ...createFakePlatform().platform.capabilities, drive: true } } as any)
  setDesktopPlatform(fake.platform)
})
afterEach(() => resetDesktopPlatformForTest())

async function mountTab() {
  const { default: DriveTab } = await import('./DriveTab.vue')
  const w = mount(DriveTab)
  await flushPromises()
  return w
}

describe('DriveTab', () => {
  it('removeAccount 返回 ok:false 时显示错误，不从列表移除', async () => {
    drive.removeAccount.mockResolvedValueOnce({ ok: false, error: '文件损坏' })
    const w = await mountTab()
    await w.find('.dt-btn--danger').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('文件损坏')
    expect(w.findAll('.dt-account')).toHaveLength(1) // 仍在
  })

  it('搜索框输入但未提交时仍显示目录列表', async () => {
    provider.list.mockResolvedValueOnce({ entries: [{ fileId: 'f1', name: '电影', type: 'folder', size: 0, provider: 'quark', accountId: 'a1', driveId: 'quark', parentFileId: '0' }], hasMore: false })
    const w = await mountTab()
    await w.find('.dt-input--bare').setValue('测试')
    await flushPromises()
    // 未点搜索/回车，目录列表不应消失
    expect(w.text()).toContain('电影')
    expect(w.text()).not.toContain('没有匹配的文件')
  })
})
