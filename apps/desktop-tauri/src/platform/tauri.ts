// TauriPlatform —— DesktopPlatform 契约的 Tauri 实现（P2 核心壳）。
// 桥面：network→Rust http_fetch / window→窗口命令+maximize 事件 / novel→本地小说命令 /
// credentialStore→config_store / boot→no-op；updater/shortcuts/stream/videoCache/legacy
// 按 spec P2 范围 capability 关闭（P4/P5 逐项对齐），对应调用抛稳定错误。
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { DesktopPlatform, DesktopLegacyBridge, DesktopInvokeChannel, DesktopNetworkBridge } from '@zplayer/desktop-ui'
// DesktopPlatformError 必须走深路径：从 barrel（@zplayer/desktop-ui 的 index）取值会经
// createDesktopApp.ts 的 `import '../style.css'` 把全站全局样式带进 pet/lyric 页——
// style.css 的 `body { background: var(--bg-base) }` 会盖掉宠物页内联的
// `html, body { background: transparent }`，透明窗变实心深色块（Electron 侧只 import type
// 所以没有该副作用）。locale/平台类型一律按既有深路径约定引入。
import { DesktopPlatformError } from '../../../../packages/desktop-ui/src/platform/types'
import { createVideoCachePlatform } from '../../../../packages/desktop-ui/src/utils/video-cache/fs-adapter'
import { buildResourceHeaders, hostNeedsProxy } from '../../../../packages/desktop-ui/src/platform/host-policy.js'
import { setEdgeTtsBridge } from '../../../../packages/shared/src/novel/tts/edge-transport'

export function createTauriPlatform(): DesktopPlatform {
  const capabilities = {
    settingsNavigation: true,
    // P4 Task 3：videoCache 桥接线（Rust cache_cmd.rs 16 通道 + zplayercache 协议）
    videoCache: true,
    localNovel: true,
    updater: false,
    // P4 Task 4：全局媒体快捷键经 tauri-plugin-global-shortcut 接线（Rust shortcuts_cmd.rs）
    globalShortcuts: true,
    // P5.1 多窗口域（pet/lyric/boot 三窗 + 托盘 + Boss Key + 深链 zplayer-tauri://）
    multiWindow: true,
    legacyServices: false,
    // 局域网海报分享由 Rust share_cmd.rs 独立服务（不放开整个 legacy 面）
    share: true,
    // 原生文件对话框：字幕读取 / 壁纸保存（rfd + Rust 命令）
    localFiles: true,
    // 服务型能力（各自 Rust 命令，不放开整个 legacy 面）
    tvbox: true,
    extBridge: true,
    tvPairing: true,
    dlna: true,
    tts: true,
    // WebView2 无 ACAO 注入（Electron 非全量分流）：全部 HTTP 走 Rust http_fetch
    forceNetworkBridge: true,
  }

  let probeCounter = 0

  /** host-policy 判定该 URL 是否允许走本地代理；URL 解析失败按不代理处理（与 shouldUseIpc 同口径） */
  function needsProxy(url: string): boolean {
    try {
      return hostNeedsProxy(new URL(url).hostname)
    }
    catch {
      return false
    }
  }

  function unsupported(what: string): never {
    // 用户可见文案（toast/弹窗直出）：不用开发计划语言（审核 I-P1-8）
    throw new DesktopPlatformError('unsupported', `${what}在此版本暂未开放`, false)
  }
  // IPC/Rust 错误 → 稳定错误码（与 Electron 适配器同语义）；reqwest 超时映射为
  // 'Request timeout' 前缀——desktop-ui 的超时分类启发式依赖该文案（Electron 主进程同约定）
  function toPlatformError(error: unknown): DesktopPlatformError {
    const message = error instanceof Error ? error.message : String(error)
    if (/timed out|deadline has elapsed/i.test(message)) {
      return new DesktopPlatformError('network', `Request timeout: ${message}`, true)
    }
    const code = /cancelled|canceled/i.test(message) ? 'cancelled' : 'network'
    return new DesktopPlatformError(code, message, code === 'network')
  }

  // legacy 桥部分实现（P4 Task 3）：zplayer-cache:* 16 通道映射 Rust 缓存命令
  // （videoCache 桥 invoke 面——fs-adapter/CacheManager 经 DesktopLegacyBridge.invoke 消费）；
  // zplayer:open-external 真实现保留；其余通道仍 reject（P5 接线）。
  // payload 形态逐字对齐 fs-adapter.ts 消费面（DesktopInvokeChannel 合法通道白名单）。
  const CACHE_CHANNEL_TO_COMMAND: Record<string, { cmd: string, args?: (data: any) => Record<string, unknown> }> = {
    'zplayer-cache:ensure-dir': { cmd: 'cache_ensure_dir', args: d => ({ path: d?.path }) },
    'zplayer-cache:write-text': { cmd: 'cache_write_text', args: d => ({ path: d?.path, content: d?.content }) },
    'zplayer-cache:read-text': { cmd: 'cache_read_text', args: d => ({ path: d?.path }) },
    'zplayer-cache:exists': { cmd: 'cache_exists', args: d => ({ path: d?.path }) },
    'zplayer-cache:list-dir': { cmd: 'cache_list_dir', args: d => ({ path: d?.path }) },
    'zplayer-cache:remove-dir': { cmd: 'cache_remove_dir', args: d => ({ path: d?.path }) },
    'zplayer-cache:move': { cmd: 'cache_move', args: d => ({ from: d?.from, to: d?.to }) },
    'zplayer-cache:open-path': { cmd: 'cache_open_path', args: d => ({ path: d?.path }) },
    'zplayer-cache:disk-info': { cmd: 'cache_disk_info' },
    'zplayer-cache:scan-metas': { cmd: 'cache_scan_metas', args: d => ({ path: d?.path, excludeDirs: d?.excludeDirs }) },
    'zplayer-cache:download': { cmd: 'cache_download', args: d => ({ url: d?.url, path: d?.path, timeout: d?.timeout, token: d?.token, keepPart: d?.keepPart, headers: d?.headers }) },
    'zplayer-cache:cancel-download': { cmd: 'cache_cancel_download', args: d => ({ token: d?.token }) },
    'zplayer-cache:export': { cmd: 'cache_export', args: d => ({ scope: d?.scope }) },
    'zplayer-cache:mp4:list': { cmd: 'cache_mp4_list' },
    'zplayer-cache:mp4:export': { cmd: 'cache_mp4_export', args: d => ({ manifestAbs: d?.manifestAbs, outName: d?.outName }) },
    'zplayer-cache:mp4:cancel': { cmd: 'cache_mp4_cancel', args: d => ({ exportId: typeof d === 'string' ? d : d?.exportId }) },
  }

  function invokeCacheChannel<T>(channel: string, data: unknown): Promise<T> {
    const route = CACHE_CHANNEL_TO_COMMAND[channel]
    if (!route) unsupported('高级服务')
    const args = route.args ? route.args(data) : {}
    return invoke(route.cmd, args) as Promise<T>
  }

  // P5.1 多窗口域通道映射（pet/lyric/reader/deep-link take）——语义对齐 Electron
  // main.js 1217-1570/828-842；pet-window:search-*/play-music 走 pet_window_bridge
  //（eval_with_callback 单跳直拿 Promise 结果，主窗渲染层零改动）。
  const MULTIWINDOW_CHANNEL_TO_COMMAND: Record<string, { cmd: string, args?: (data: any) => Record<string, unknown> }> = {
    'pet-window:show': { cmd: 'pet_window_show' },
    'pet-window:close': { cmd: 'pet_window_close' },
    'pet-window:toggle': { cmd: 'pet_window_toggle' },
    'pet-window:hide': { cmd: 'pet_window_hide' },
    'pet-window:set-fullscreen': { cmd: 'pet_window_set_fullscreen', args: d => ({ hidden: d === true || d?.hidden === true }) },
    'pet-window:set-size': { cmd: 'pet_window_set_size', args: d => ({ width: d?.width, height: d?.height }) },
    'pet-window:move-by': { cmd: 'pet_window_move_by', args: d => ({ dx: d?.dx, dy: d?.dy }) },
    'pet-window:get-cursor': { cmd: 'pet_window_get_cursor_position' },
    'pet-window:open-main': { cmd: 'pet_window_open_main' },
    'pet-window:search-movie': { cmd: 'pet_window_bridge', args: d => ({ kind: 'search', method: 'searchMovie', payload: d }) },
    'pet-window:search-novel': { cmd: 'pet_window_bridge', args: d => ({ kind: 'search', method: 'searchNovel', payload: d }) },
    'pet-window:search-comic': { cmd: 'pet_window_bridge', args: d => ({ kind: 'search', method: 'searchComic', payload: d }) },
    'pet-window:search-music': { cmd: 'pet_window_bridge', args: d => ({ kind: 'search', method: 'searchMusic', payload: d }) },
    'pet-window:open-detail': { cmd: 'pet_window_bridge', args: d => ({ kind: 'fire', method: 'openDetail', payload: d }) },
    'pet-window:open-novel-detail': { cmd: 'pet_window_bridge', args: d => ({ kind: 'fire', method: 'openNovelDetail', payload: d }) },
    'pet-window:open-comic-detail': { cmd: 'pet_window_bridge', args: d => ({ kind: 'fire', method: 'openComicDetail', payload: d }) },
    'pet-window:play-music': { cmd: 'pet_window_bridge', args: d => ({ kind: 'bool', method: 'playMusic', payload: d }) },
    'lyric-window:toggle': { cmd: 'lyric_window_toggle' },
    'lyric-window:hide': { cmd: 'lyric_window_hide' },
    'lyric-window:is-visible': { cmd: 'lyric_window_is_visible' },
    'lyric-window:send-lyric': { cmd: 'lyric_window_send_lyric', args: d => ({ data: d }) },
    'zplayer:reader:open': { cmd: 'reader_window_open', args: d => ({ url: typeof d === 'string' ? d : d?.url }) },
    'zplayer:deep-link:take': { cmd: 'deep_link_take' },
    'app:quit': { cmd: 'app_quit' },
  }

  function invokeMultiwindowChannel<T>(channel: string, data: unknown): Promise<T> {
    const route = MULTIWINDOW_CHANNEL_TO_COMMAND[channel]
    if (!route) unsupported('高级服务')
    const args = route.args ? route.args(data) : {}
    return invoke(route.cmd, args) as Promise<T>
  }

  // 局域网海报分享（Rust share_cmd.rs）：prepare 登记条目 → resolve-request 事件转发
  // 渲染层解析 → resolve-reply 回投；剪贴板图片走 WebView Clipboard API（无原生剪贴板插件）。
  const SHARE_CHANNEL_TO_COMMAND: Record<string, { cmd: string, args?: (data: any) => Record<string, unknown> }> = {
    'zplayer:share:prepare': { cmd: 'share_prepare', args: d => ({ payload: d }) },
    'zplayer:share:resolve-reply': { cmd: 'share_resolve_reply', args: d => ({ payload: d }) },
    'zplayer:share:list': { cmd: 'share_list' },
    'zplayer:share:revoke': { cmd: 'share_revoke', args: d => ({ id: d?.id }) },
    'zplayer:share:save-file': {
      cmd: 'share_save_file',
      args: d => ({
        dataUrl: d?.dataUrl,
        bytes: d?.bytes ? Array.from(d.bytes as Uint8Array) : undefined,
        filename: d?.filename,
      }),
    },
  }

  async function copyPngToClipboard(dataUrl: unknown): Promise<boolean> {
    if (typeof dataUrl !== 'string' || !/^data:image\/png;base64,/.test(dataUrl)) return false
    const binary = atob(dataUrl.slice('data:image/png;base64,'.length))
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0))
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) }),
    ])
    return true
  }

  async function invokeShareChannel<T>(channel: string, data: any): Promise<T> {
    if (channel === 'zplayer:share:copy-image' || channel === 'zplayer:share:weixin-image') {
      const ok = await copyPngToClipboard(data?.dataUrl).catch(() => false)
      const launched = ok && channel === 'zplayer:share:weixin-image'
        ? await invoke('open_external', { raw: 'weixin://' }).then(() => true).catch(() => false)
        : false
      return { ok, launched } as T
    }
    if (channel === 'zplayer:share:weixin-file') {
      // 文件型没有 CF_HDROP 桥：降级为保存到下载目录，不伪装成已拉起微信
      const saved = await invokeShareChannel<{ ok: boolean }>('zplayer:share:save-file', data)
      return { ...saved, launched: false } as T
    }
    const route = SHARE_CHANNEL_TO_COMMAND[channel]
    if (!route) unsupported('高级服务')
    const args = route.args ? route.args(data) : {}
    return invoke(route.cmd, args) as Promise<T>
  }

  // legacy 桩语义与真桥对齐：invoke 走 async reject（调用方的 .catch 链能兜住——
  // 同步 throw 会绕过 .catch 变未捕获异常，TorrentClipboardHost 实测踩过）；
  // on 对 Tauri 能真实服务的事件源真订阅（global-shortcut:action / zplayer-cache:*），
  // 其余 no-op 解绑 + warn 提示开发者（P5 接线后替换）。
  const legacyStub: DesktopLegacyBridge = {
    invoke: async <T>(channel: DesktopInvokeChannel, data?: unknown): Promise<T> => {
      if (channel === 'zplayer:open-external') {
        await invoke('open_external', { raw: data as string })
        return true as T
      }
      if (typeof channel === 'string' && channel.startsWith('zplayer-cache:')) {
        return await invokeCacheChannel<T>(channel, data)
      }
      if (typeof channel === 'string' && (channel.startsWith('pet-window:') || channel.startsWith('lyric-window:') || channel === 'zplayer:reader:open' || channel === 'zplayer:deep-link:take' || channel === 'app:quit')) {
        return await invokeMultiwindowChannel<T>(channel, data)
      }
      if (typeof channel === 'string' && channel.startsWith('zplayer:share:')) {
        return await invokeShareChannel<T>(channel, data)
      }
      if (channel === 'zplayer:subtitle:pick-and-read') {
        return invoke('subtitle_pick_and_read') as Promise<T>
      }
      if (channel === 'wallpaper-download') {
        const opts = data as { url?: string, title?: string } | undefined
        return invoke('wallpaper_download', { url: opts?.url, title: opts?.title }) as Promise<T>
      }
      if (channel === 'zplayer:local:pick') {
        return invoke('local_pick', { folder: (data as { folder?: boolean } | undefined)?.folder === true }) as Promise<T>
      }
      if (channel === 'zplayer:webdav-media:register') {
        return invoke('webdav_media_register', { input: data }) as Promise<T>
      }
      if (channel === 'zplayer:webdav-media:remove') {
        return invoke('webdav_media_remove', { accId: data }) as Promise<T>
      }
      if (channel === 'zplayer:ext-bridge:sites:set') {
        return invoke('ext_bridge_sites_set', { sites: data }) as Promise<T>
      }
      if (channel === 'zplayer:ext-bridge:continue-watch:set') {
        return invoke('ext_bridge_continue_watch_set', { items: data }) as Promise<T>
      }
      if (channel === 'zplayer:ext-bridge:status') {
        return invoke('ext_bridge_status') as Promise<T>
      }
      if (channel === 'tvbox:select-directory') {
        return invoke('tvbox_select_directory') as Promise<T>
      }
      if (channel === 'tvbox:scan-scripts') {
        return invoke('tvbox_scan_scripts', { dir: data }) as Promise<T>
      }
      if (channel === 'tvbox:start-server') {
        return invoke('tvbox_start_server', { dir: data }) as Promise<T>
      }
      if (channel === 'tvbox:stop-server') {
        return invoke('tvbox_stop_server') as Promise<T>
      }
      if (channel === 'tvbox:server-status') {
        return invoke('tvbox_server_status') as Promise<T>
      }
      if (channel === 'zplayer:drpy:ensure') {
        return invoke('drpy_ensure') as Promise<T>
      }
      if (channel === 'zplayer:drpy:status') {
        return invoke('drpy_status') as Promise<T>
      }
      if (channel === 'tv-pairing:start') {
        const opts = data as { payload?: string, pin?: string } | undefined
        return invoke('tv_pairing_start', { payload: opts?.payload, pin: opts?.pin }) as Promise<T>
      }
      if (channel === 'tv-pairing:stop') {
        return invoke('tv_pairing_stop') as Promise<T>
      }
      if (channel === 'tv-pairing:status') {
        return invoke('tv_pairing_status') as Promise<T>
      }
      if (channel === 'zplayer:dlna:search') {
        return invoke('dlna_search') as Promise<T>
      }
      if (channel === 'zplayer:dlna:cast') {
        const opts = data as { controlURL?: string, url?: string, title?: string } | undefined
        return invoke('dlna_cast', { controlUrl: opts?.controlURL, url: opts?.url, title: opts?.title }) as Promise<T>
      }
      if (channel === 'zplayer:dlna:control') {
        const opts = data as { controlURL?: string, action?: string, positionSeconds?: number } | undefined
        return invoke('dlna_control', { controlUrl: opts?.controlURL, action: opts?.action, positionSeconds: opts?.positionSeconds }) as Promise<T>
      }
      unsupported('高级服务')
    },
    on: (channel, callback) => {
      // global-shortcut:action 是 Tauri 能真实服务的通道（Rust 插件 handler emit）：
      // App.vue 按 globalShortcuts capability 订阅路由到播放器 arbiter。
      if (channel === 'global-shortcut:action') {
        const un = listen<{ action: string }>(String(channel), (event) => {
          callback(event.payload as any)
        })
        return () => { void un.then(off => off()) }
      }
      // zplayer-cache 事件（P4 Task 3）：下载进度 / mp4 导出进度与完成，Rust emit
      if (channel === 'zplayer-cache:download-progress' || channel.startsWith('zplayer-cache:mp4:')) {
        const un = listen(channel, (event) => {
          callback(event.payload as any)
        })
        return () => { void un.then(off => off()) }
      }
      // Edge TTS 帧（Rust WS 哑管道 emit）
      if (channel === 'zplayer:tts:frame') {
        const un = listen(channel, (event) => {
          callback(event.payload as any)
        })
        return () => { void un.then(off => off()) }
      }
      // TV 配对状态/完成事件（Rust UDP+HTTP 服务 emit）
      if (channel === 'tv-pairing:event') {
        const un = listen(channel, (event) => {
          callback(event.payload as any)
        })
        return () => { void un.then(off => off()) }
      }
      // 局域网分享解析请求：Rust HTTP 服务 emit → 渲染层 useSharePoster 按 shareId 分派
      if (channel === 'zplayer:share:resolve-request') {
        const un = listen(channel, (event) => {
          callback(event.payload as any)
        })
        return () => { void un.then(off => off()) }
      }
      // P5.1 多窗口事件（Rust emit_to main）：歌词推送 / Boss Key / 深链三动作
      if (channel === 'lyric:update' || channel === 'boss-key:toggle' || channel.startsWith('deep-link:')) {
        const un = listen(channel, (event) => {
          callback(event.payload as any)
        })
        return () => { void un.then(off => off()) }
      }
      console.warn(`[tauri] legacy 事件通道 ${String(channel)} 在 P2 壳未接线（P5 对齐）`)
      return () => {}
    },
  }

  // 探测桥 Tauri 臂（P4，审核 P2 收编）：单一实现双消费（主 network 桥 + videoCache
  // 工厂内嵌桥），不复制第二份。host-policy 补 UA/Referer（B站 CDN 等防盗链源探测
  // 403 防）；错误套 toPlatformError（'Request timeout' 前缀——两壳超时分类启发式依赖）。
  const tauriProbeFetch: DesktopNetworkBridge['probeFetch'] = async (req) => {
    const startedAt = Date.now()
    // 已中止短路（spec 审核 P2：signal 在注册监听前已 aborted 则事件不再触发，取消失效）
    if (req.signal?.aborted) throw new Error('Aborted')
    const cancelKey = `probe-${++probeCounter}`
    const onAbort = () => { void invoke('http_fetch_cancel', { cancelKey }).catch(() => {}) }
    req.signal?.addEventListener('abort', onAbort)
    try {
      const r = await invoke<{
        statusCode: number
        data: unknown
        contentType?: string
        finalUrl?: string
        bytesRead?: number
      }>('http_fetch', {
        input: {
          url: req.url,
          method: 'GET',
          headers: { ...buildResourceHeaders(req.url), ...(req.range ? { Range: req.range } : {}) },
          timeoutMs: req.timeoutMs,
          maxReadBytes: req.maxBytes,
          cancelKey,
        },
      })
      return {
        status: r.statusCode,
        bodyText: typeof r.data === 'string' ? r.data : String(r.data ?? ''),
        contentType: r.contentType,
        finalUrl: r.finalUrl || req.url,
        bytesRead: r.bytesRead ?? 0,
        elapsedMs: Date.now() - startedAt,
      }
    }
    catch (err) {
      throw toPlatformError(err)
    }
    finally {
      req.signal?.removeEventListener('abort', onAbort)
    }
  }

  // Edge TTS 显式桥：与 Electron 同契约（open/send/close + frame 事件），
  // 让 shared 的 EdgeSynthesisSession 走哑管道而非浏览器 WS（自定义头握手必 403）。
  setEdgeTtsBridge({
    open: url => invoke('tts_open', { url }) as Promise<{ ok?: boolean, channelId?: string, error?: string }>,
    send: (channelId, text) => invoke('tts_send', { channelId, text }) as Promise<{ ok?: boolean, error?: string }>,
    close: channelId => invoke('tts_close', { channelId }),
    onFrame: callback => legacyStub.on('zplayer:tts:frame', callback as (payload: unknown) => void),
  })

  return {
    capabilities,
    network: {
      request: async (options) => {
        try {
          return await invoke('http_fetch', {
            input: {
              url: options.url,
              method: options.method || 'GET',
              headers: options.headers || {},
              body: options.data,
              timeoutMs: options.timeout || 12000,
              responseType: options.responseType,
              userAgent: options.userAgent,
              // 响应体上限透传（P4 窄化契约）：EPG gz 64MiB opt-in 等；缺省 Rust 侧 8MiB
              maxBodyBytes: options.maxBodyBytes,
              // 代理决策留在 host-policy（单一事实源）：TMDB / GitHub 这类被墙域名
              // 由 Rust 探测本地代理端口后挂上；其余域名不带该字段，Rust 侧直连。
              useProxy: needsProxy(options.url),
            },
          })
        }
        catch (err) {
          throw toPlatformError(err)
        }
      },
      // DoH 配置在 Tauri 持久化到 appData；active 恒 false（reqwest 无 dispatcher 装配点）
      getDohConfig: () => invoke<{ active?: boolean, enabled: boolean, endpoint: string } | undefined>('doh_get'),
      setDohConfig: config => invoke<{ ok: boolean }>('doh_set', { config }),
      // 频道测速（P4）：Rust channel_speed_test 命令（DNS 判 IP 族 + Range 0-1 首字节延迟），
      // 语义对齐 Electron zplayer:channel-speed-test {ok, latency, ipVersion?}
      speedTest: url => invoke('channel_speed_test', { url }) as Promise<{ ok: boolean, latency?: number, ipVersion?: string, error?: string }>,
      // 探测桥（P4 探测下沉唯一缝）：http_fetch 前缀模式（maxReadBytes 读够即断流）+
      // cancelKey（AbortSignal → http_fetch_cancel 映射）+ finalUrl/bytesRead 回传
      probeFetch: tauriProbeFetch,
    },
    window: {
      minimize: () => { void invoke('window_minimize') },
      maximize: () => { void invoke('window_maximize_toggle') },
      close: () => { void invoke('window_close') },
      isMaximized: () => invoke<boolean>('window_is_maximized'),
      onMaximizedChange: (callback) => {
        // Rust 侧 Resized → emit 'zplayer:window:maximized-changed'（payload bool）
        const un = listen<boolean>('zplayer:window:maximized-changed', (event) => {
          callback(event.payload)
        })
        return () => { void un.then(off => off()) }
      },
    },
    novel: {
      pickFile: async () => {
        const result = await invoke<{ fileName: string, text: string } | null>('novel_local_pick')
        return result ? { fileName: result.fileName, text: result.text } : null
      },
      readText: async bookId => (await invoke<string | null>('novel_local_read', { bookId })) || '',
      saveText: (bookId, text) => invoke('novel_local_save', { bookId, text }),
      deleteText: bookId => invoke('novel_local_delete', { bookId }),
    },
    boot: {
      done: () => invoke('boot_done'),
    },
    stream: {
      streamFetch: () => unsupported('AI 流式对话'),
    },
    updater: {
      status: async () => unsupported('更新器'),
      check: async () => unsupported('更新器'),
      download: async () => unsupported('更新器'),
      cancel: async () => unsupported('更新器'),
      install: async () => unsupported('更新器'),
      onEvent: () => unsupported('更新器事件'),
    },
    shortcuts: {
      get: () => invoke('shortcuts_get'),
      set: (config: any) => invoke('shortcuts_set', { config }),
    },
    credentialStore: {
      get: key => invoke('config_store_get', { key }),
      set: (key, value) => invoke('config_store_set', { key, value }),
    },
    // videoCache：capability false（P4 对齐），用工厂 + 抛错 legacy 桩装配满足契约类型
    videoCache: createVideoCachePlatform(legacyStub, {
      request: options => invoke('http_fetch', { input: { url: options.url, method: options.method || 'GET', headers: options.headers || {}, body: options.data, timeoutMs: options.timeout || 12000 } }),
      getDohConfig: async () => undefined,
      setDohConfig: async () => ({ ok: false }),
      speedTest: async () => unsupported('测速'),
      // 探测臂与主 network 桥共用同一实现（审核 P2：两份实现迟早漂移）
      probeFetch: tauriProbeFetch,
    }, capabilities),
    legacy: legacyStub,
  }
}
