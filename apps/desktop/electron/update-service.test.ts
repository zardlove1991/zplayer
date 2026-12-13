// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sent: Array<{ channel: string, payload: any }> = []
const handlers: Record<string, (...args: any[]) => void> = {}
const win = { isDestroyed: () => false, webContents: { send: (channel: string, payload: any) => sent.push({ channel, payload }) } }

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0', isPackaged: true, getPath: () => '/tmp' },
}))
vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: (ev: string, cb: (...args: any[]) => void) => { handlers[ev] = cb },
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(() => Promise.resolve([])),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
    currentVersion: '1.0.0',
    logger: null,
  },
}))

import { autoUpdater } from 'electron-updater'
import { app } from 'electron'
import { initAutoUpdater, checkForUpdates, startDownloadUpdate, installUpdate } from './update-service'

beforeEach(() => {
  sent.length = 0
  delete process.env.ZPLAYER_UPDATE_FEED
  vi.mocked(autoUpdater.checkForUpdates).mockReset()
  initAutoUpdater(() => win as any)
  // lastStatus 是模块级变量，跨用例残留（如 checking 挂起态）会触发下一用例的 checking 守卫早退；
  // 用 not-available 事件把原始态 settles 到干净基线
  handlers['update-not-available']?.()
})

describe('update-service 薄壳语义', () => {
  it('download-progress 转发字节', () => {
    handlers['download-progress']({ percent: 42, transferred: 1000, total: 2000 })
    const last = sent.at(-1)!
    expect(last.channel).toBe('update:download-progress')
    expect(last.payload.downloadedBytes).toBe(1000)
    expect(last.payload.totalBytes).toBe(2000)
    expect(last.payload.progress).toBe(42)
  })

  it('下载中 error 广播原始态 downloading', async () => {
    vi.mocked(autoUpdater.checkForUpdates).mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } } as any)
    await checkForUpdates()
    startDownloadUpdate()
    handlers['error'](new Error('net down'))
    const err = sent.find(s => s.channel === 'update:error')!
    expect(err.payload.state).toBe('downloading')
    expect(err.payload.error).toContain('net down')
  })

  it('已下载后 error 广播原始态 downloaded', () => {
    handlers['update-downloaded']({ version: '2.0.0' })
    handlers['error'](new Error('install fail'))
    const err = sent.find(s => s.channel === 'update:error')!
    expect(err.payload.state).toBe('downloaded')
  })

  it('checking 阶段 error 事件抑制广播', () => {
    vi.mocked(autoUpdater.checkForUpdates).mockReturnValue(new Promise(() => {}) as any)
    void checkForUpdates()
    handlers['error'](new Error('check fail'))
    expect(sent.some(s => s.channel === 'update:error')).toBe(false)
  })

  it('checkForUpdates 失败返回 idle+error 且不广播', async () => {
    vi.mocked(autoUpdater.checkForUpdates).mockRejectedValue(new Error('releases.atom 404 not found'))
    const r = await checkForUpdates()
    expect(r.ok).toBe(false)
    expect(r.state).toBe('idle')
    expect(r.error).toContain('本仓库的 GitHub Releases')
    expect(sent.some(s => s.channel === 'update:error')).toBe(false)
  })

  it('installUpdate 不写 app.isQuitting 死代码', async () => {
    handlers['update-downloaded']({ version: '2.0.0' })
    const r = installUpdate()
    expect(r.ok).toBe(true)
    await new Promise(resolve => setImmediate(resolve))
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(true, true)
    expect((app as any).isQuitting).toBeUndefined()
  })
})