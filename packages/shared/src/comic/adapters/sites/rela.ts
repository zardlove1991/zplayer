/**
 * 热辣漫画（relamanhua）— 拷贝漫画同后端镜像源。
 *
 * 2026-08-09 实测：mapi.hotmangasd.com / mapi.hotmangasf.com / mapi.hotmangasg.com
 * 与拷贝漫画（api.2024manga.com）是同一套后端（搜索/详情/章节/正文/首页/排行响应结构一致，
 * 搜索响应逐字节相同），直接复用 CopyMangaAdapter，仅换 baseURL/key/name/Referer。
 *
 * 三个域名互为容灾镜像：任一域名失效时健康检测会标记 unhealthy，用户可在漫画首页切换到
 * 其他镜像继续使用，避免"单域名挂了整站没数据"。
 */
import { CopyMangaAdapter } from './copymanga'
import type { CopyMangaSiteOptions } from './copymanga'

export const RELA_WEB = 'https://www.relamanhua.org'

export const RELA_SITES: Array<Pick<CopyMangaSiteOptions, 'key' | 'name' | 'baseURL'>> = [
  { key: 'rela1', name: '热辣漫画1', baseURL: 'https://mapi.hotmangasd.com' },
  { key: 'rela2', name: '热辣漫画2', baseURL: 'https://mapi.hotmangasf.com' },
  { key: 'rela3', name: '热辣漫画3', baseURL: 'https://mapi.hotmangasg.com' },
]

export function createRelaAdapters(): CopyMangaAdapter[] {
  return RELA_SITES.map(s => new CopyMangaAdapter({
    ...s,
    webUrl: RELA_WEB,
    referer: RELA_WEB + '/',
  }))
}
