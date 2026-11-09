// TauriPlatform —— DesktopPlatform 契约的 Tauri 实现（P2 核心壳）。
// 桥面：network→Rust http_fetch / window→窗口命令+maximize 事件 / novel→本地小说命令 /
// credentialStore→config_store / boot→no-op；updater/shortcuts/stream/videoCache/legacy
// 按 spec P2 范围 capability 关闭（P4/P5 逐项对齐），对应调用抛稳定错误。
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { DesktopPlatform, DesktopLegacyBridge, DesktopInvokeChannel } from '@zplayer/desktop-ui'
import { DesktopPlatformError } from '@zplayer/desktop-ui'
import { createVideoCachePlatform } from '../../../../packages/desktop-ui/src/utils/video-cache/fs-adapter'

export function createTauriPlatform(): DesktopPlatform {
  const capabilities = {
    settingsNavigation: true,
    videoCache: false,
    localNovel: true,
    updater: false,
    // P4 Task 4：全局媒体快捷键经 tauri-plugin-global-shortcut 接线（Rust shortcuts_cmd.rs）
    globalShortcuts: true,
    legacyServices: false,
    // WebView2 无 ACAO 注入（Electron 非全量分流）：全部 HTTP 走 Rust http_fetch
    forceNetworkBridge: true,
  }

  let probeCounter = 0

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

  // legacy 桩语义与真桥对齐：invoke 走 async reject（调用方的 .catch 链能兜住——
  // 同步 throw 会绕过 .catch 变未捕获异常，TorrentClipboardHost 实测踩过）；on 是对
  // 不存在事件源的订阅，no-op 解绑 + warn 提示开发者（P5 接线后替换）。
  // zplayer:open-external 是 Tauri 能真实服务的通道（Rust open_external 已注册）：
  // 磁力/网盘/新闻/同步页六处外链入口全走它，blanket reject 会退化成死链 window.open。
  const legacyStub: DesktopLegacyBridge = {
    invoke: async <T>(channel: DesktopInvokeChannel, data?: unknown): Promise<T> => {
      if (channel === 'zplayer:open-external') {
        await invoke('open_external', { raw: data as string })
        return true as T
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
      console.warn(`[tauri] legacy 事件通道 ${String(channel)} 在 P2 壳未接线（P5 对齐）`)
      return () => {}
    },
  }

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
            },
          })
        }
        catch (err) {
          throw toPlatformError(err)
        }
      },
      // DoH 是 Electron 主进程专属能力（undici dispatcher）；Tauri P2 无对应面，按禁用处理
      getDohConfig: async () => undefined,
      setDohConfig: async () => ({ ok: false }),
      // 频道测速（P4）：Rust channel_speed_test 命令（DNS 判 IP 族 + Range 0-1 首字节延迟），
      // 语义对齐 Electron zplayer:channel-speed-test {ok, latency, ipVersion?}
      speedTest: url => invoke('channel_speed_test', { url }) as Promise<{ ok: boolean, latency?: number, ipVersion?: string, error?: string }>,
      // 探测桥（P4 探测下沉唯一缝）：http_fetch 前缀模式（maxReadBytes 读够即断流）+
      // cancelKey（AbortSignal → http_fetch_cancel 映射）+ finalUrl/bytesRead 回传
      probeFetch: async (req) => {
        const startedAt = Date.now()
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
              headers: req.range ? { Range: req.range } : {},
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
        finally {
          req.signal?.removeEventListener('abort', onAbort)
        }
      },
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
      probeFetch: async (req) => {
        const r = await invoke<{ statusCode: number, data: unknown, contentType?: string, finalUrl?: string, bytesRead?: number }>('http_fetch', {
          input: { url: req.url, method: 'GET', headers: req.range ? { Range: req.range } : {}, timeoutMs: req.timeoutMs, maxReadBytes: req.maxBytes },
        })
        return {
          status: r.statusCode,
          bodyText: typeof r.data === 'string' ? r.data : String(r.data ?? ''),
          contentType: r.contentType,
          finalUrl: r.finalUrl || req.url,
          bytesRead: r.bytesRead ?? 0,
          elapsedMs: 0,
        }
      },
    }, capabilities),
    legacy: legacyStub,
  }
}
