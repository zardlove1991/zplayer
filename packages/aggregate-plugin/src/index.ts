/**
 * zplayer 聚合插件入口（M1）
 *
 * 构建为单个 CJS bundle（dist/index.js），上传到坚果云 WebDAV。
 * App 端拉取后用插件沙箱（mountPluginSync）执行，读取 sources 分发到各分类 store。
 *
 * 导出格式（与 MusicFree 插件沙箱兼容，必须有 platform 字段）：
 *   module.exports = {
 *     platform: 'zplayer-aggregate',
 *     id: 'zplayer-aggregate',
 *     name: 'zplayer 聚合源',
 *     version: '0.1.0',
 *     sources: { novel, comic, video, live, music }
 *   }
 *
 * M2 扩展：sources.music 支持 MusicFree 兼容插件代码字符串数组，App 端逐条 installPlugin；
 * 内置清单不再内嵌插件（与 musicBuiltins 重复），字段保留为空以兼容第三方清单。
 */
import { builtInRules as novelRules } from '../../shared/src/novel/adapters/rules'
import { builtInRules as comicRules } from '../../shared/src/comic/adapters/rules'
import defaultSitesData from '../../shared/src/video/stores/default-sites.json'
import type { NovelSourceRule } from '../../shared/src/novel/adapters/rule-types'
import type { ComicSourceRule } from '../../shared/src/comic/adapters/rule-types'
import type { Site } from '../../shared/src/video/stores/site'
import { DEFAULT_IPTV_SOURCES, type IptvSource } from '../../shared/src/live'

/** 内置硬编码漫画适配器开关（copymanga / rela 镜像，非 JSON 规则，App 端按 key 启用） */
export interface ComicBuiltinSource {
  key: string
  name: string
}

/**
 * 内置硬编码漫画适配器（copymanga + 热辣漫画镜像）。
 * 与规则源不同：这些适配器是 API 型（JSON 响应），无法用 ComicSourceRule 描述，
 * 故以「开关描述符」形式随聚合插件分发，App 端 enableBuiltinKey 后注册。
 */
export const comicBuiltins: ComicBuiltinSource[] = [
  { key: 'copymanga', name: '拷贝漫画' },
  { key: 'rela1', name: '热辣漫画1' },
  { key: 'rela2', name: '热辣漫画2' },
  { key: 'rela3', name: '热辣漫画3' },
]

/** M2：MusicFree 兼容音乐插件（code 为完整插件 JS）；内置清单不再内嵌，保留类型兼容第三方清单 */
export interface AggregateMusicSource {
  platform: string
  name?: string
  version?: string
  /** 插件源码（可含 require('crypto-js') 等，App 沙箱执行） */
  code: string
}

/** 内置硬编码音乐适配器开关（netease/kuwo 等，非 MusicFree 插件，App 端按 key 启用） */
export interface MusicBuiltinSource {
  key: string
  name: string
}

/**
 * 内置硬编码音乐适配器（netease / kuwo / kugou / qq / migu / bilibili / qianqian）。
 * 与 MusicFree 插件不同：这些是 TS 硬编码适配器，具备 getHotSongs/getHotArtists 等
 * 首页完整能力，无法用插件 API 描述，故以「开关描述符」形式随聚合插件分发，
 * App 端 enableBuiltinKey 后注册（与 comicBuiltins 同模式）。
 */
export const musicBuiltins: MusicBuiltinSource[] = [
  { key: 'netease', name: '网易云音乐' },
  { key: 'kuwo', name: '酷我音乐' },
  { key: 'kugou', name: '酷狗音乐' },
  { key: 'qq', name: 'QQ音乐' },
  { key: 'migu', name: '咪咕音乐' },
  { key: 'bilibili', name: 'B站音乐' },
  { key: 'qianqian', name: '千千音乐' },
]

/** 聚合插件清单 */
export interface AggregatePluginManifest {
  /** 固定标识，App 端 loader 只认这个 */
  platform: 'zplayer-aggregate'
  id: string
  name: string
  version: string
  description?: string
  sources: {
    /** 规则小说源（JSON 可序列化） */
    novel: NovelSourceRule[]
    /** 规则漫画源（JSON 可序列化） */
    comic: ComicSourceRule[]
    /** 内置硬编码漫画适配器开关（copymanga / rela 镜像，App 端按 key 启用） */
    comicBuiltins: ComicBuiltinSource[]
    /** CMS 视频站点 */
    video: Site[]
    /** IPTV 直播源（JSON 可序列化，按 id 去重导入） */
    live: IptvSource[]
    /** M2：音乐插件（内置清单为空，不再内嵌；第三方清单可携带） */
    music: AggregateMusicSource[]
    /** 内置硬编码音乐适配器开关（netease / kuwo 等，App 端按 key 启用） */
    musicBuiltins: MusicBuiltinSource[]
  }
}

const manifest: AggregatePluginManifest = {
  platform: 'zplayer-aggregate',
  id: 'zplayer-aggregate',
  name: 'zplayer 聚合源',
  version: '0.1.0',
  description: 'zplayer 内置小说/漫画/视频/直播/音乐源聚合包，由 @zplayer/aggregate-plugin 构建',
  sources: {
    novel: novelRules,
    comic: comicRules,
    comicBuiltins,
    video: defaultSitesData as Site[],
    live: DEFAULT_IPTV_SOURCES,
    music: [],
    musicBuiltins,
  },
}

export default manifest
