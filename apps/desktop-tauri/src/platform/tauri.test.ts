import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// mock @tauri-apps/api/core 的 invoke 与 @tauri-apps/api/event 的 listen（apps/desktop-tauri 是 @tauri-apps 合法宿主——
// verify:desktop-platform 边界只拦 packages 三根）
const invokeMock = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))

// tauri.ts 运行时不再消费 @zplayer/desktop-ui barrel（DesktopPlatformError 走
// platform/types.ts 深路径，其余是 import type 编译期擦除），所以这里不再需要 barrel 桩。
// 深路径也避免了 barrel → createDesktopApp → style.css 把全局样式漏进 pet/lyric 透明窗。
import { createTauriPlatform } from './tauri'
import type { DesktopInvokeChannel } from '@zplayer/desktop-ui'

const platform = createTauriPlatform()

/**
 * zplayer-cache:* 16 通道 → Rust 缓存命令映射表（tauri.ts CACHE_CHANNEL_TO_COMMAND 的镜像）。
 * payload 形态对齐 fs-adapter.ts / CacheManager 的调用面：
 * - scan-metas 带 excludeDirs（video reconcile 排除 music/novel/comic 子树）
 * - download 透传 keepPart + headers（host-policy 渲染层算好，Rust 不建第二份表）
 * - mp4:cancel 用裸字符串 data（CacheManager 调用形态）
 */
interface CacheCase {
  channel: DesktopInvokeChannel
  data?: unknown
  cmd: string
  args: Record<string, unknown>
}

const CACHE_CASES: CacheCase[] = [
  { channel: 'zplayer-cache:ensure-dir', data: { path: 'video/ep1' }, cmd: 'cache_ensure_dir', args: { path: 'video/ep1' } },
  { channel: 'zplayer-cache:write-text', data: { path: 'video/ep1/_meta.json', content: '{"title":"x"}' }, cmd: 'cache_write_text', args: { path: 'video/ep1/_meta.json', content: '{"title":"x"}' } },
  { channel: 'zplayer-cache:read-text', data: { path: 'video/ep1/_meta.json' }, cmd: 'cache_read_text', args: { path: 'video/ep1/_meta.json' } },
  { channel: 'zplayer-cache:exists', data: { path: 'video/ep1' }, cmd: 'cache_exists', args: { path: 'video/ep1' } },
  { channel: 'zplayer-cache:list-dir', data: { path: 'video/ep1' }, cmd: 'cache_list_dir', args: { path: 'video/ep1' } },
  { channel: 'zplayer-cache:remove-dir', data: { path: 'video/ep1' }, cmd: 'cache_remove_dir', args: { path: 'video/ep1' } },
  { channel: 'zplayer-cache:move', data: { from: 'video/a', to: 'video/b' }, cmd: 'cache_move', args: { from: 'video/a', to: 'video/b' } },
  { channel: 'zplayer-cache:open-path', data: { path: 'video' }, cmd: 'cache_open_path', args: { path: 'video' } },
  { channel: 'zplayer-cache:disk-info', cmd: 'cache_disk_info', args: {} },
  { channel: 'zplayer-cache:scan-metas', data: { path: 'zplayer-cache', excludeDirs: ['music', 'novel', 'comic'] }, cmd: 'cache_scan_metas', args: { path: 'zplayer-cache', excludeDirs: ['music', 'novel', 'comic'] } },
  {
    channel: 'zplayer-cache:download',
    data: {
      url: 'https://cdn.example/s.ts',
      path: 'video/s.ts',
      timeout: 30000,
      token: 'tok-1',
      keepPart: true,
      headers: { 'User-Agent': 'UA-x', Referer: 'https://cdn.example/' },
    },
    cmd: 'cache_download',
    args: {
      url: 'https://cdn.example/s.ts',
      path: 'video/s.ts',
      timeout: 30000,
      token: 'tok-1',
      keepPart: true,
      headers: { 'User-Agent': 'UA-x', Referer: 'https://cdn.example/' },
    },
  },
  { channel: 'zplayer-cache:cancel-download', data: { token: 'tok-1' }, cmd: 'cache_cancel_download', args: { token: 'tok-1' } },
  { channel: 'zplayer-cache:export', data: { scope: 'video' }, cmd: 'cache_export', args: { scope: 'video' } },
  { channel: 'zplayer-cache:mp4:list', cmd: 'cache_mp4_list', args: {} },
  { channel: 'zplayer-cache:mp4:export', data: { manifestAbs: 'D:/cache/video/manifest.m3u8', outName: 'EP01.mp4' }, cmd: 'cache_mp4_export', args: { manifestAbs: 'D:/cache/video/manifest.m3u8', outName: 'EP01.mp4' } },
  { channel: 'zplayer-cache:mp4:cancel', data: 'exp-1', cmd: 'cache_mp4_cancel', args: { exportId: 'exp-1' } },
]

describe('TauriPlatform 适配器回归锁（P4 审核缺口）', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
  })

  it('16 个 zplayer-cache:* 通道逐条映射 Rust 缓存命令，payload 关键字段摘取正确', async () => {
    expect(CACHE_CASES).toHaveLength(16)
    for (const c of CACHE_CASES) {
      await platform.legacy.invoke(c.channel, c.data)
      expect(invokeMock).toHaveBeenLastCalledWith(c.cmd, c.args)
    }
    // 16 次调用命令名互不重复（映射表无错位/漏项）
    const cmds = invokeMock.mock.calls.map(call => call[0])
    expect(new Set(cmds).size).toBe(16)
  })

  it('zplayer-cache:mp4:cancel 对象形态同样摘取 exportId（裸字符串/对象双形态兼容）', async () => {
    await platform.legacy.invoke('zplayer-cache:mp4:cancel', { exportId: 'exp-2' })
    expect(invokeMock).toHaveBeenLastCalledWith('cache_mp4_cancel', { exportId: 'exp-2' })
  })

  it('network.request 透传 maxBodyBytes（P4 窄化契约）；缺省时不注入', async () => {
    await platform.network.request({ url: 'https://x', maxBodyBytes: 64 * 1024 * 1024 })
    expect(invokeMock).toHaveBeenCalledTimes(1)
    expect(invokeMock.mock.calls[0][0]).toBe('http_fetch')
    // 透传语义：64MiB = 64 * 1024 * 1024 = 67108864，Rust 侧硬顶 64MiB（ADR 0004 第 9 条）
    expect((invokeMock.mock.calls[0][1] as any).input.maxBodyBytes).toBe(67108864)

    await platform.network.request({ url: 'https://x' })
    expect((invokeMock.mock.calls[1][1] as any).input.maxBodyBytes).toBeUndefined()
  })

  it('network.request 按 host-policy 传 useProxy：TMDB / 图床为 true，普通域名为 false', async () => {
    await platform.network.request({ url: 'https://api.themoviedb.org/3/search/multi' })
    await platform.network.request({ url: 'https://image.tmdb.org/t/p/w342/x.jpg' })
    await platform.network.request({ url: 'https://example.com/a' })
    await platform.network.request({ url: 'not-a-url' })

    const inputs = invokeMock.mock.calls.map(c => (c[1] as any).input)
    expect(inputs[0].useProxy).toBe(true)
    expect(inputs[1].useProxy).toBe(true)
    expect(inputs[2].useProxy).toBe(false)
    // URL 解析失败按不代理处理（与 shouldUseIpc 同口径），不能让 Rust 白扫一遍端口
    expect(inputs[3].useProxy).toBe(false)
  })

  it('probeFetch：http_fetch 前缀模式回传 PlatformProbeResponse，input 带 maxReadBytes/cancelKey，补 UA/Referer 头', async () => {
    invokeMock.mockResolvedValueOnce({
      statusCode: 200,
      data: '#EXTM3U\n#EXT-X-VERSION:3',
      contentType: 'application/vnd.apple.mpegurl',
      finalUrl: 'https://final/x/manifest.m3u8',
      bytesRead: 64,
    })
    const res = await platform.network.probeFetch({ url: 'https://cdn.example/live.m3u8', timeoutMs: 5000, maxBytes: 1024 })
    expect(res.status).toBe(200)
    expect(res.bodyText).toBe('#EXTM3U\n#EXT-X-VERSION:3')
    expect(res.contentType).toBe('application/vnd.apple.mpegurl')
    expect(res.finalUrl).toBe('https://final/x/manifest.m3u8')
    expect(res.bytesRead).toBe(64)
    expect(typeof res.elapsedMs).toBe('number')

    expect(invokeMock).toHaveBeenCalledTimes(1)
    expect(invokeMock.mock.calls[0][0]).toBe('http_fetch')
    const input = (invokeMock.mock.calls[0][1] as any).input
    expect(input.url).toBe('https://cdn.example/live.m3u8')
    expect(input.maxReadBytes).toBe(1024)
    expect(input.cancelKey).toMatch(/^probe-/)
    // host-policy buildResourceHeaders 补头（B站 CDN 等防盗链源探测 403 防）
    expect(input.headers['User-Agent']).toContain('Mozilla/5.0')
    expect(input.headers['Referer']).toBe('https://cdn.example/')
  })

  it('invoke 超时错误映射为 Request timeout 前缀（desktop-ui 两壳超时分类启发式依赖该文案）', async () => {
    invokeMock.mockRejectedValueOnce(new Error('reqwest: timed out'))
    await expect(platform.network.request({ url: 'https://x' })).rejects.toThrow(/Request timeout/)
  })

  it('capabilities：videoCache/globalShortcuts/multiWindow 开，legacyServices/updater 关（P4+P5.1 接线范围）', () => {
    expect(platform.capabilities.videoCache).toBe(true)
    expect(platform.capabilities.globalShortcuts).toBe(true)
    expect(platform.capabilities.multiWindow).toBe(true)
    expect(platform.capabilities.legacyServices).toBe(false)
    expect(platform.capabilities.updater).toBe(false)
    expect(platform.capabilities.forceNetworkBridge).toBe(true)
  })

  it('P5.1 多窗口通道映射：pet/lyric/reader/deep-link 走对应 Rust 命令', async () => {
    invokeMock.mockResolvedValue(null)
    const pet = [
      ['pet-window:show', 'pet_window_show'],
      ['pet-window:close', 'pet_window_close'],
      ['pet-window:toggle', 'pet_window_toggle'],
      ['pet-window:hide', 'pet_window_hide'],
      ['pet-window:set-fullscreen', 'pet_window_set_fullscreen'],
      ['pet-window:set-size', 'pet_window_set_size'],
      ['pet-window:move-by', 'pet_window_move_by'],
      ['pet-window:get-cursor', 'pet_window_get_cursor_position'],
      ['pet-window:open-main', 'pet_window_open_main'],
      ['pet-window:search-movie', 'pet_window_bridge'],
      ['pet-window:search-novel', 'pet_window_bridge'],
      ['pet-window:search-comic', 'pet_window_bridge'],
      ['pet-window:search-music', 'pet_window_bridge'],
      ['pet-window:open-detail', 'pet_window_bridge'],
      ['pet-window:open-novel-detail', 'pet_window_bridge'],
      ['pet-window:open-comic-detail', 'pet_window_bridge'],
      ['pet-window:play-music', 'pet_window_bridge'],
      ['lyric-window:toggle', 'lyric_window_toggle'],
      ['lyric-window:hide', 'lyric_window_hide'],
      ['lyric-window:is-visible', 'lyric_window_is_visible'],
      ['lyric-window:send-lyric', 'lyric_window_send_lyric'],
      ['zplayer:reader:open', 'reader_window_open'],
      ['zplayer:deep-link:take', 'deep_link_take'],
    ] as const
    for (const [channel, cmd] of pet) {
      await (platform.legacy as any).invoke(channel, {})
      const last = invokeMock.mock.calls.at(-1)!
      expect(last[0]).toBe(cmd)
    }
    // pet-bridge 通道的 kind/method 摘取
    invokeMock.mockClear()
    await (platform.legacy as any).invoke('pet-window:search-movie', 'kw')
    expect(invokeMock.mock.calls.at(-1)![1]).toMatchObject({ kind: 'search', method: 'searchMovie' })
    await (platform.legacy as any).invoke('pet-window:play-music', { id: 'x' })
    expect(invokeMock.mock.calls.at(-1)![1]).toMatchObject({ kind: 'bool', method: 'playMusic' })
    // set-fullscreen 布尔形态兼容
    await (platform.legacy as any).invoke('pet-window:set-fullscreen', true)
    expect(invokeMock.mock.calls.at(-1)![1]).toMatchObject({ hidden: true })
    // reader open 字符串形态（P5.1 审核 P1：Rust 参数名是 url 非 raw）
    await (platform.legacy as any).invoke('zplayer:reader:open', 'https://example.com/a')
    expect(invokeMock.mock.calls.at(-1)![1]).toMatchObject({ url: 'https://example.com/a' })
  })
})

describe('Tauri 原生文件/媒体桥映射（P2 缺口补齐）', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
  })

  it('字幕/壁纸/本地媒体/WebDAV 媒体通道映射 Rust 命令，参数形态对齐契约', async () => {
    await platform.legacy.invoke('zplayer:subtitle:pick-and-read')
    expect(invokeMock).toHaveBeenLastCalledWith('subtitle_pick_and_read')

    await platform.legacy.invoke('wallpaper-download', { url: 'https://x/a.jpg', title: '墙纸' })
    expect(invokeMock).toHaveBeenLastCalledWith('wallpaper_download', { url: 'https://x/a.jpg', title: '墙纸' })

    await platform.legacy.invoke('zplayer:local:pick', { folder: true })
    expect(invokeMock).toHaveBeenLastCalledWith('local_pick', { folder: true })

    const input = { baseUrl: 'https://dav.example', username: 'u', password: 'p' }
    await platform.legacy.invoke('zplayer:webdav-media:register', input)
    expect(invokeMock).toHaveBeenLastCalledWith('webdav_media_register', { input })

    await platform.legacy.invoke('zplayer:webdav-media:remove', 'acc-1')
    expect(invokeMock).toHaveBeenLastCalledWith('webdav_media_remove', { accId: 'acc-1' })
  })
})

describe('Tauri 服务型通道映射（TVBox / 扩展桥 / TV 配对）', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
  })

  it('各服务通道映射到 Rust 命令，参数形态对齐契约', async () => {
    await platform.legacy.invoke('zplayer:ext-bridge:sites:set', [{ name: 'A', url: 'https://a' }])
    expect(invokeMock).toHaveBeenLastCalledWith('ext_bridge_sites_set', { sites: [{ name: 'A', url: 'https://a' }] })
    await platform.legacy.invoke('zplayer:ext-bridge:continue-watch:set', [{ id: 'x' }])
    expect(invokeMock).toHaveBeenLastCalledWith('ext_bridge_continue_watch_set', { items: [{ id: 'x' }] })
    await platform.legacy.invoke('zplayer:ext-bridge:status')
    expect(invokeMock).toHaveBeenLastCalledWith('ext_bridge_status')

    await platform.legacy.invoke('tvbox:select-directory')
    expect(invokeMock).toHaveBeenLastCalledWith('tvbox_select_directory')
    await platform.legacy.invoke('tvbox:scan-scripts', 'D:/scripts')
    expect(invokeMock).toHaveBeenLastCalledWith('tvbox_scan_scripts', { dir: 'D:/scripts' })
    await platform.legacy.invoke('tvbox:start-server', 'D:/scripts')
    expect(invokeMock).toHaveBeenLastCalledWith('tvbox_start_server', { dir: 'D:/scripts' })
    await platform.legacy.invoke('tvbox:stop-server')
    expect(invokeMock).toHaveBeenLastCalledWith('tvbox_stop_server')
    await platform.legacy.invoke('tvbox:server-status')
    expect(invokeMock).toHaveBeenLastCalledWith('tvbox_server_status')
    await platform.legacy.invoke('zplayer:drpy:ensure')
    expect(invokeMock).toHaveBeenLastCalledWith('drpy_ensure')
    await platform.legacy.invoke('zplayer:drpy:status')
    expect(invokeMock).toHaveBeenLastCalledWith('drpy_status')

    await platform.legacy.invoke('tv-pairing:start', { payload: 'zpcfg3:xxx', pin: '123456' })
    expect(invokeMock).toHaveBeenLastCalledWith('tv_pairing_start', { payload: 'zpcfg3:xxx', pin: '123456' })
    await platform.legacy.invoke('tv-pairing:status')
    expect(invokeMock).toHaveBeenLastCalledWith('tv_pairing_status')
    await platform.legacy.invoke('tv-pairing:stop')
    expect(invokeMock).toHaveBeenLastCalledWith('tv_pairing_stop')
  })
})

describe('Tauri 播放增强通道映射（DLNA / Edge TTS）', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
  })

  it('DoH 配置读写映射到 Rust 命令', async () => {
    await platform.network.getDohConfig()
    expect(invokeMock).toHaveBeenLastCalledWith('doh_get')
    const config = { enabled: true, endpoint: 'https://doh.pub/dns-query' }
    await platform.network.setDohConfig(config)
    expect(invokeMock).toHaveBeenLastCalledWith('doh_set', { config })
  })

  it('DLNA 三通道与 TTS 哑管道命令参数形态对齐', async () => {
    await platform.legacy.invoke('zplayer:dlna:search')
    expect(invokeMock).toHaveBeenLastCalledWith('dlna_search')
    await platform.legacy.invoke('zplayer:dlna:cast', { controlURL: 'http://tv/ctrl', url: 'https://v/1.mp4', title: '片' })
    expect(invokeMock).toHaveBeenLastCalledWith('dlna_cast', { controlUrl: 'http://tv/ctrl', url: 'https://v/1.mp4', title: '片' })
    await platform.legacy.invoke('zplayer:dlna:control', { controlURL: 'http://tv/ctrl', action: 'Seek', positionSeconds: 90 })
    expect(invokeMock).toHaveBeenLastCalledWith('dlna_control', { controlUrl: 'http://tv/ctrl', action: 'Seek', positionSeconds: 90 })
  })
})

// 依赖约束回归锁（2026-11-20 宠物窗透明黑底事故）：对各 @zplayer/desktop-ui 只能
// `import type`。值导入会经 barrel → bootstrap/createDesktopApp.ts → `import '../style.css'`
// 把全局样式漏进 pet/lyric 页，`body { background: var(--bg-base) }` 让透明窗变实心深色块。
describe('tauri.ts 依赖约束', () => {
  it('不从 @zplayer/desktop-ui barrel 取值导入', () => {
    const source = readFileSync(new URL('./tauri.ts', import.meta.url), 'utf-8')
    const imports = [...source.matchAll(/import\s+(type\s+)?[^;'"]*from\s+'@zplayer\/desktop-ui'/g)]
    // 至少保留一条类型导入，否则本断言形同虚设
    expect(imports.length).toBeGreaterThan(0)
    for (const match of imports) expect(match[1]).toBe('type ')
  })
})
