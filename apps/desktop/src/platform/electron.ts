import type { DesktopPlatform } from '@zplayer/desktop-ui'
import { videoCachePlatform } from '../../../../packages/desktop-ui/src/utils/video-cache/fs-adapter'

export function createElectronPlatform(): DesktopPlatform {
  const api = () => {
    if (!window.electronAPI) throw new Error('Electron preload 未就绪')
    return window.electronAPI
  }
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
