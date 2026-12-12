// packages/desktop-ui/src/assistant/commands.ts
// 桌面端助手接口（第 4 步）的渲染层能力面。main.js 经 executeJavaScript 调
// window.__zpAssistantApi，避免新增 legacy 事件通道（类型注释明确禁止新功能加进去）。
//
// 只暴露本机 App 自己引擎能做的事：drpy / Emby / 音乐登录态都在这里覆盖。
// 不含任何凭据：sources 只吐定位信息。
import { useFilm, useSiteStore, useHistoryStore } from '@zplayer/shared/video'
import { aggregatedSearch, useNovelSourceStore } from '@zplayer/shared/novel'
import { searchComic, useComicSourceStore } from '@zplayer/shared/comic'
import { getAllMusicPlatforms, getMusicAdapter } from '@zplayer/shared/music'
import router from '../router'
import { openVideoCardShare, openNovelBookShare, openComicCardShare } from '../composables/useSharePoster'

export interface AssistantSharePayload {
  domain: 'video' | 'live' | 'music' | 'novel' | 'comic'
  id: string
  siteId?: string
}

const sources = async () => {
  const siteStore = useSiteStore()
  const novelStore = useNovelSourceStore()
  const comicStore = useComicSourceStore()
  return {
    video: siteStore.enabledSites.map(s => ({ id: s.id, name: s.name, url: s.url, type: s.type })),
    live: [],
    novel: novelStore.customRules.map(r => ({ id: r.origin, name: r.name || r.origin, origin: r.origin })),
    comic: [
      ...comicStore.enabledBuiltinKeys.map((k: string) => ({ id: k, name: k, builtin: true })),
      ...comicStore.customRules.map((r: any) => ({ id: r.origin, name: r.name || r.origin, origin: r.origin })),
    ],
  }
}

const search = async (domain: string, keyword: string) => {
  if (domain === 'video') {
    const hits = await useFilm().crossSourceSearch(keyword)
    return {
      titles: hits.slice(0, 30).map(h => ({
        name: h.video?.name ?? '',
        year: h.video?.year ?? '',
        sourceId: h.sourceId,
        videoId: String(h.video?.id ?? ''),
      })),
    }
  }
  if (domain === 'novel') {
    const snap = await aggregatedSearch(keyword)
    return { titles: snap.results.slice(0, 30).map(b => ({ name: b.title, videoId: b.key })) }
  }
  if (domain === 'comic') {
    const results = await searchComic(keyword)
    return { titles: (results ?? []).slice(0, 30).map(c => ({ name: c.title ?? '', videoId: c.bookId ?? '' })) }
  }
  if (domain === 'music') {
    const titles: Array<{ name: string, videoId: string }> = []
    for (const platform of getAllMusicPlatforms().slice(0, 6)) {
      try {
        const adapter = getMusicAdapter(platform.source)
        const songs = await adapter?.search?.(keyword)
        for (const song of (songs ?? []).slice(0, 5)) titles.push({ name: song.title, videoId: song.id })
      }
      catch { /* 单平台失败不影响其它 */ }
    }
    return { titles: titles.slice(0, 30) }
  }
  return { titles: [] }
}

const open = async (payload: AssistantSharePayload) => {
  if (payload.domain === 'video') {
    await router.push({
      name: 'Detail',
      params: { id: payload.id },
      query: payload.siteId ? { site: payload.siteId } : {},
    })
    return { ok: true }
  }
  return { ok: false, error: `${payload.domain} 请在桌面端对应页面手动打开` }
}

const share = async (payload: AssistantSharePayload) => {
  try {
    if (payload.domain === 'video') {
      await openVideoCardShare({ id: payload.id } as any, { siteId: payload.siteId })
      return { ok: true }
    }
    if (payload.domain === 'novel') {
      await openNovelBookShare({ site: payload.siteId ?? '', bookId: payload.id })
      return { ok: true }
    }
    if (payload.domain === 'comic') {
      await openComicCardShare({ site: payload.siteId ?? '', bookId: payload.id })
      return { ok: true }
    }
    return { ok: false, error: '该类型暂不支持生成分享链接' }
  }
  catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

const history = async () => useHistoryStore().history.slice(0, 50)

/** 安装到 window，供 Electron 主进程 executeJavaScript 调用（Tauri 壳对齐时同样复用）。 */
export function installAssistantApi(): void {
  ;(window as any).__zpAssistantApi = { sources, search, open, share, history }
}
