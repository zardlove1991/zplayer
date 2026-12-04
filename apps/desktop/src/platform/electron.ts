import type { DesktopPlatform, DesktopCredentialKey } from '@zplayer/desktop-ui'
// 深路径（审核 P1）：barrel 静态导出 createDesktopApp → 全图，会把 boot/pet/lyric
// 三个薄入口 chunk 重新吃进主包（P1 全量审核 R1/R2 的 chunk 拆分被打破）
import { rendererProbeFetch } from '../../../../packages/desktop-ui/src/utils/probe-fetch'
import type { TvPairingEvent } from '../types/electron'
// DesktopPlatformError 与 setEdgeTtsBridge 都走深路径 import：barrel（desktop-ui 或
// shared/novel）会静态引出 createDesktopApp / novel 全图（9 store+adapter factory 顶层副作用），
// 把 boot/pet/lyric 薄入口 chunk 从几 KB 膨胀为主窗体积（全量审核 R1/R2 落实）
import { DesktopPlatformError } from '../../../../packages/desktop-ui/src/platform/types'
import { setEdgeTtsBridge } from '@zplayer/shared/novel/tts/edge-transport'
import { createVideoCachePlatform } from '../../../../packages/desktop-ui/src/utils/video-cache/fs-adapter'

export function createElectronPlatform(): DesktopPlatform {
  const api = () => {
    if (!window.electronAPI) throw new Error('Electron preload 未就绪')
    return window.electronAPI
  }
  // IPC 错误 → 稳定平台错误码：取消语义按消息启发式判定；retryable 仅 network 为 true（取消不可重试）
  function toNetworkPlatformError(error: unknown): DesktopPlatformError {
    const message = error instanceof Error ? error.message : String(error)
    const code = /cancelled|canceled/i.test(message) ? 'cancelled' : 'network'
    return new DesktopPlatformError(code, message, code === 'network')
  }
  // Edge TTS 显式桥（P1 Task 5）：shared 不再嗅探 electronAPI；桥方法惰性调 api()，
  // 未注入/非 Electron 环境下 bridgeAvailable()=false 自然回退其他传输
  setEdgeTtsBridge({
    open: url => api().invoke('zplayer:tts:open', { url }),
    send: (channelId, text) => api().invoke('zplayer:tts:send', { channelId, text }),
    close: channelId => api().invoke('zplayer:tts:close', { channelId }),
    // preload 的 onTtsFrame 载荷声明为 unknown（宽松 d.ts）；运行时实为 BridgeFramePayload（见 preload.cjs 注释）
    onFrame: callback => api().onTtsFrame(callback as unknown as (payload: unknown) => void),
  })
  // 三件套提为局部常量：videoCache 工厂与 platform 字段共用同一组桥实例（防循环引用）。
  // capabilities 用「preload 桥存在性」一次性探测：Electron 渲染层 preload 恒先于脚本执行
  // （= true，与迁移前的 presence 判定等价）；纯浏览器跑 dist/dev 时为 false，
  // 使「legacy 不可用」降级分支（webdav 降级/canShare 门控/本地播放降级）保持可达——
  // 全量审核 R3-P1：硬编码 true 会把全部降级语义变成死代码。
  const bridgePresent = (() => {
    try { return !!window.electronAPI?.invoke } catch { return false }
  })()
  const capabilities = {
    settingsNavigation: bridgePresent,
    videoCache: bridgePresent,
    localNovel: bridgePresent,
    updater: bridgePresent,
    globalShortcuts: bridgePresent,
    legacyServices: bridgePresent,
    // P5.1 多窗口域（pet/lyric/boot/托盘/Boss Key/深链）：Electron 原生具备
    multiWindow: bridgePresent,
    // 网盘文件源：账号存储 + 媒体代理由 preload 具名桥提供
    drive: bridgePresent,
  }
  const legacy: DesktopPlatform['legacy'] = {
    invoke: (channel, data) => api().invoke(channel, data),
    // zplayer:share:resolve-request 与 tv-pairing:event 走 preload 具名受控桥（不进通用 on 白名单）；
    // 具名桥的 payload 形态更窄（d.ts 按主进程 handler 定型），回调按 unknown 透传保通用性
    on: (channel, callback) => {
      if (channel === 'zplayer:share:resolve-request') return api().onShareResolve(callback as (payload: unknown) => void)
      if (channel === 'tv-pairing:event') return api().onTvPairingEvent(callback as unknown as (event: TvPairingEvent) => void)
      return api().on(channel, callback)
    },
  }
  const network: DesktopPlatform['network'] = {
    request: async (options) => {
      try {
        return await api().invoke('zplayer:fetch', {
          url: options.url,
          method: (options.method || 'GET').toUpperCase(),
          headers: options.headers || {},
          body: options.data,
          timeout: options.timeout || 12000,
          responseType: options.responseType,
        })
      }
      catch (err) {
        throw toNetworkPlatformError(err)
      }
    },
    getDohConfig: () => api().invoke('zplayer:doh:get'),
    setDohConfig: config => api().invoke('zplayer:doh:set', config),
    speedTest: url => api().invoke('zplayer:channel-speed-test', url),
    // 探测桥（P4 探测下沉唯一缝）：渲染层 fetch readPrefix（Electron 渲染层直连无 CORS）
    probeFetch: rendererProbeFetch,
  }
  return {
    capabilities,
    network,
    stream: {
      // preload streamFetch 返回 stop()；契约形态包成 { abort() }
      streamFetch: (options, handlers) => {
        const stop = api().streamFetch(options, handlers)
        return { abort: () => stop() }
      },
    },
    updater: {
      status: () => api().invoke('update:status'),
      check: () => api().invoke('update:check'),
      download: () => api().invoke('update:download'),
      cancel: () => api().invoke('update:cancel'),
      install: () => api().invoke('update:install'),
      onEvent: (callback) => {
        const offs = [
          'update:checking', 'update:available', 'update:not-available',
          'update:download-progress', 'update:downloaded', 'update:error',
        ].map(ch => api().on(ch, callback))
        return () => offs.forEach(off => off())
      },
    },
    shortcuts: {
      get: () => api().invoke('shortcuts:get'),
      set: config => api().invoke('shortcuts:set', config),
    },
    // 凭据桥：映射主进程既有通道（与 legacy 形态逐字节一致；P2 契约演进，Tauri 用 appData JSON 实现）。
    // 查表而非三元：DesktopCredentialKey 扩第三键时此处类型报错，防凭据静默串台（审核 R1-P2-2）
    credentialStore: (() => {
      const channels: Record<DesktopCredentialKey, { get: string, set: string }> = {
        webdav: { get: 'zplayer:webdav-config:get', set: 'zplayer:webdav-config:set' },
        github: { get: 'zplayer:github-config:get', set: 'zplayer:github-config:set' },
        // WebDAV 媒体墙账号（地址/账号/密码）：主进程 safeStorage 加密落盘
        'dav-media': { get: 'zplayer:dav-media-accounts:get', set: 'zplayer:dav-media-accounts:set' },
      }
      return {
        get: key => api().invoke(channels[key].get),
        set: (key, value) => api().invoke(channels[key].set, value),
      }
    })(),
    window: {
      minimize: () => api().minimizeWindow(),
      maximize: () => api().maximizeWindow(),
      close: () => api().closeWindow(),
      isMaximized: () => api().isMaximized(),
      onMaximizedChange: callback => api().onMaximizedChange(callback),
    },
    boot: {
      done: () => api().bootDone(),
    },
    novel: {
      pickFile: async () => {
        const result = await api().invoke('zplayer-novel:local-pick') as { canceled?: boolean, fileName?: string, text?: string } | null
        return !result || result.canceled ? null : { fileName: result.fileName || '', text: result.text || '' }
      },
      readText: async bookId => {
        const result = await api().invoke('zplayer-novel:local-read', { bookId }) as { text?: string }
        return result?.text || ''
      },
      saveText: (bookId, text) => api().invoke('zplayer-novel:local-save', { bookId, text }),
      deleteText: bookId => api().invoke('zplayer-novel:local-delete', { bookId }),
    },
    // 网盘桥：具名方法（账号 CRUD + 注册播放流），不走 legacy 通用 invoke。
    // 未注入 preload 时方法不存在 → 调用方用 capabilities.drive / platform.drive 门控。
    drive: {
      listAccounts: () => api().listDriveAccounts(),
      saveAccount: account => api().saveDriveAccount(account),
      removeAccount: id => api().removeDriveAccount(id),
      resetAccounts: () => api().resetDriveAccounts(),
      registerStream: input => api().registerDriveStream(input),
    },
    legacy,
    videoCache: createVideoCachePlatform(legacy, network, capabilities),
  }
}
