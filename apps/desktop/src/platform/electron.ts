import type { DesktopPlatform } from '@zplayer/desktop-ui'
import { setEdgeTtsBridge } from '@zplayer/shared/novel'
import { videoCachePlatform } from '../../../../packages/desktop-ui/src/utils/video-cache/fs-adapter'

export function createElectronPlatform(): DesktopPlatform {
  const api = () => {
    if (!window.electronAPI) throw new Error('Electron preload 未就绪')
    return window.electronAPI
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
  return {
    capabilities: {
      settingsNavigation: true,
      videoCache: true,
      localNovel: true,
      updater: true,
      globalShortcuts: true,
      legacyServices: true,
    },
    network: {
      request: options => api().invoke('zplayer:fetch', {
        url: options.url,
        method: (options.method || 'GET').toUpperCase(),
        headers: options.headers || {},
        body: options.data,
        timeout: options.timeout || 12000,
        responseType: options.responseType,
      }),
      getDohConfig: () => api().invoke('zplayer:doh:get'),
      setDohConfig: config => api().invoke('zplayer:doh:set', config),
      speedTest: url => api().invoke('zplayer:channel-speed-test', url),
    },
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
    videoCache: videoCachePlatform,
    legacy: {
      invoke: (channel, data) => api().invoke(channel, data),
      on: (channel, callback) => api().on(channel, callback),
    },
  }
}
