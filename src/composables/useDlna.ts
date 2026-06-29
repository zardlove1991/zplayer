import * as CastScreen from '@/uni_modules/lizhao-cast-screen'

// UTS 插件：编译期由 uni-app 处理；type-check 时按 any 兜底
const cast = CastScreen as any

/** 当前集可投屏媒体（投到电视的真实 URL） */
export interface CastMedia {
  url: string
  title?: string
  mimeType?: string
}

/** 内置面板选集项（仅当前集带 url，其余留空 → 点击时插件派发事件回传业务） */
export interface CastEpisodeItem {
  id?: string
  title: string
  url?: string
  mimeType?: string
  episodeIndex?: number
}

export interface UseDlnaOptions {
  /** 当前集媒体（开面板时作为「投屏当前媒体」） */
  getMedia: () => CastMedia
  /** 选集列表（仅当前集带 url） */
  getEpisodes: () => CastEpisodeItem[]
  /** 当前集下标（0 起，面板高亮用） */
  getCurrentIndex: () => number
  /** 面板内点集 → 业务切集并解析，返回新集 media 供 startCast */
  onEpisodeChange: (index: number) => Promise<CastMedia>
  /** 投屏状态变化：true=投屏中（暂停本地播放器）；false=恢复 */
  onCastingChange?: (casting: boolean) => void
}

// UTS 原生返回对象不能进 Vue 响应式，统一深拷贝成普通 JS 对象
function clone<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return value
  }
}

export function useDlna(opts: UseDlnaOptions) {
  const supported = ref(false)
  const casting = ref(false)
  const initialized = ref(false)
  let handler: ((event: any) => void) | null = null

  function ensureInit() {
    if (initialized.value) return
    cast.initCast({
      debug: true,
      success: () => {
        initialized.value = true
      },
      fail: () => {
        uni.showToast({ title: '投屏初始化失败', icon: 'none' })
      },
    })
  }

  function refreshCapabilities() {
    try {
      const caps = clone(cast.getCastCapabilities())
      supported.value = !!caps?.supported
    } catch {
      supported.value = false
    }
  }

  function startCastMedia(media: CastMedia) {
    cast.startCast({
      media: { url: media.url, title: media.title, mimeType: media.mimeType },
      autoConnect: true,
      success: () => {},
      fail: () => {
        uni.showToast({ title: '投屏失败', icon: 'none' })
      },
    })
  }

  async function handleEvent(event: any) {
    const name = event?.name
    const payload = clone(event?.payload) || {}

    // 面板内切集/上一集/下一集/投当前选中 → 业务解析新集 → startCast
    if (name === 'customAction') {
      const action = String(payload.action || '')
      if (['selectEpisode', 'previousEpisode', 'nextEpisode', 'startSelectedMedia'].includes(action)) {
        const targetIndex = payload?.payload?.index
        if (typeof targetIndex === 'number') {
          const media = await opts.onEpisodeChange(targetIndex)
          startCastMedia(media)
        }
      }
      return
    }

    // 投屏状态：castStart / casting → 暂停本地；stopped/idle/disconnected → 恢复
    if (name === 'castStart') {
      if (!casting.value) {
        casting.value = true
        opts.onCastingChange?.(true)
      }
      return
    }
    if (name === 'disconnected') {
      if (casting.value) {
        casting.value = false
        opts.onCastingChange?.(false)
      }
      return
    }
    if (name === 'stateChange') {
      const state = String(payload?.state || '')
      if (state === 'casting' && !casting.value) {
        casting.value = true
        opts.onCastingChange?.(true)
      } else if ((state === 'stopped' || state === 'idle') && casting.value) {
        casting.value = false
        opts.onCastingChange?.(false)
      }
    }
  }

  function openPanel() {
    if (!supported.value) {
      uni.showToast({ title: '当前环境不支持投屏', icon: 'none' })
      return
    }
    ensureInit()
    cast.showCastPanel({
      useBuiltinUI: true,
      theme: 'auto',
      title: '投屏到电视',
      subtitle: '请选择同一 Wi-Fi 下的设备',
      media: opts.getMedia(),
      currentEpisodeIndex: opts.getCurrentIndex(),
      episodes: opts.getEpisodes(),
      showEpisodeControls: true,
      showQualityControls: false,
      success: () => {},
      fail: () => {
        uni.showToast({ title: '打开投屏面板失败', icon: 'none' })
      },
    })
  }

  // 自动初始化：注册全局事件监听 + 刷新能力
  refreshCapabilities()
  handler = handleEvent
  cast.onCastEvent('*', handler)

  // 自动清理
  onUnmounted(() => {
    if (handler) {
      cast.offCastEvent('*', handler)
    }
    handler = null
  })

  return { supported, casting, openPanel }
}
