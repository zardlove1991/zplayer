// apps/desktop/src/subtitle/useSubtitle.ts
// 字幕装载/渲染/偏好组合式（设计 §1.4）。Provider 搜索与文件下载走 providers/index，
// 本文件只负责「字节 → 解码 → 转 cue → overlay 渲染」与生命周期（换集卸载、销毁链）。

import { ref, watch } from 'vue'
import { usePlayerStore } from '@zplayer/shared/video'
import { getDesktopPlatform } from '@/platform/current'
import { decodeSubtitleBytes, toVttCues } from './convert'
import type { VttCue } from './convert'
import { SubtitleOverlay } from './overlay'

export interface LoadedSubtitleInfo {
  name: string
  cueCount: number
  /** 不可全屏提示（overlay 降级挂到了容器根） */
  fullscreenLimited?: boolean
}

export interface SubtitleSearchResultFile {
  name: string
  format: string
  bytes: Uint8Array
}

export function useSubtitle(options: {
  /** 拿 DPlayer 容器（overlay 挂载点） */
  getPlayerContainer: () => HTMLElement | null
  /** 用户提示（toast） */
  notify: (msg: string) => void
}) {
  const playerStore = usePlayerStore()
  const overlay = new SubtitleOverlay()

  const loadedName = ref<string | null>(null)
  const searchOpen = ref(false)
  let cues: VttCue[] = []

  // 偏好即时生效
  watch(() => playerStore.subtitleFontSize, (px) => { overlay.setFontSize(px) })
  watch(() => playerStore.subtitleDelayMs, (ms) => { overlay.setDelay(ms) })

  /** 字节 → 文本（解码）→ cue → overlay。返回 null = 解码/解析失败（已 toast）。 */
  function loadFromBytes(name: string, bytes: Uint8Array): LoadedSubtitleInfo | null {
    let text: string
    try {
      const decoded = decodeSubtitleBytes(bytes)
      text = decoded.text
    } catch {
      options.notify('无法识别字幕编码')
      return null
    }
    const { cues: parsed, warnings } = toVttCues(name, text)
    if (parsed.length === 0) {
      options.notify(warnings[0] || '字幕解析结果为空')
      return null
    }
    cues = parsed
    overlay.setCues(cues)
    overlay.setDelay(playerStore.subtitleDelayMs)
    overlay.setFontSize(playerStore.subtitleFontSize)
    loadedName.value = name
    // 未 attach（视频未出首帧）时不判全屏能力——此刻的全屏误报会误导用户
    const fullscreenLimited = overlay.isAttached ? !overlay.fullscreenOk : false
    if (warnings.length > 0) options.notify(warnings[0])
    return { name, cueCount: parsed.length, fullscreenLimited }
  }

  function applyLoadResult(result: LoadedSubtitleInfo | null): void {
    if (!result) return
    const parts = [`已加载「${result.name}」（${result.cueCount} 条）`]
    if (result.fullscreenLimited) parts.push('（当前不支持全屏显示）')
    options.notify(parts.join(''))
  }

  /** 本地文件：走主进程文件选择 + 读字节（base64 过桥） */
  async function loadLocal(): Promise<void> {
    if (!getDesktopPlatform().capabilities.legacyServices && !getDesktopPlatform().capabilities.localFiles) {
      options.notify('仅桌面端支持')
      return
    }
    const res = await getDesktopPlatform().legacy.invoke<{ canceled: boolean, name?: string, base64?: string, error?: string }>('zplayer:subtitle:pick-and-read')
    if (!res || res.canceled) return
    if (res.error) {
      options.notify(res.error)
      return
    }
    // base64/name 在 canceled/error 分支后必然存在（main.js handler 契约）
    const bytes = Uint8Array.from(atob(res.base64!), c => c.charCodeAt(0))
    applyLoadResult(loadFromBytes(res.name!, bytes))
  }

  /** 拖拽进入：渲染层直接读 File 字节，零新增权限面 */
  async function loadFromFile(file: File): Promise<void> {
    const buffer = await file.arrayBuffer()
    applyLoadResult(loadFromBytes(file.name, new Uint8Array(buffer)))
  }

  /** 在线搜索下载完成后的装载入口（SearchModal 调用） */
  function loadDownloaded(files: { name: string, bytes: Uint8Array }[]): void {
    // zip 内全是 .ass 等不支持格式时为空：诚实提示而非 TypeError
    if (files.length === 0) {
      options.notify('压缩包内没有可用的 SRT/VTT/RT 字幕')
      return
    }
    applyLoadResult(loadFromBytes(files[0].name, files[0].bytes))
    if (files.length > 1) options.notify(`该压缩包含 ${files.length} 个字幕，已加载第一个`)
  }

  /** 换集/销毁：卸载 overlay 并清空 cues（不清的话换集后旧字幕按旧时间轴继续渲染 = 幻影字幕） */
  function dispose(): void {
    cues = []
    overlay.setCues([])
    overlay.detach()
    loadedName.value = null
  }

  return {
    loadedName,
    searchOpen,
    overlay,
    loadFromBytes,
    loadLocal,
    loadFromFile,
    loadDownloaded,
    dispose,
  }
}
