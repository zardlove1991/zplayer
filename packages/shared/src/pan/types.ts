// packages/shared/src/pan/types.ts
// 网盘聚合搜索类型定义。服务端为可自建的 pansou（https://github.com/fish2018/pansou），
// 协议：/api/search 搜索、/api/check/links 链接有效性检测、/api/health 健康检查。

/** pansou 支持的网盘 / 链接类型（cloud_types 取值） */
export type PanCloudType =
  | 'baidu'
  | 'quark'
  | 'uc'
  | 'aliyun'
  | '115'
  | '123'
  | 'tianyi'
  | 'mobile'
  | 'pikpak'
  | 'xunlei'
  | 'magnetic'
  | 'ed2k'
  | 'others'

/** 展示用类型标签（设置页多选框 + 结果卡徽标共用） */
export const PAN_CLOUD_TYPE_LABELS: Record<string, string> = {
  baidu: '百度网盘',
  quark: '夸克网盘',
  uc: 'UC 网盘',
  aliyun: '阿里云盘',
  115: '115 网盘',
  123: '123 网盘',
  tianyi: '天翼云盘',
  mobile: '移动云盘',
  pikpak: 'PikPak',
  xunlei: '迅雷网盘',
  magnetic: '磁力链接',
  ed2k: '电驴链接',
  others: '其他',
}

/** 设置页盘类型过滤多选框的选项源（顺序即展示顺序） */
export const PAN_ALL_CLOUD_TYPES: PanCloudType[] = [
  'quark', 'baidu', 'aliyun', 'uc', '115', '123',
  'tianyi', 'mobile', 'pikpak', 'xunlei', 'magnetic', 'ed2k', 'others',
]

/** 一条网盘分享链接（/api/search results[].links[] 元素归一化后） */
export interface PanLink {
  url: string
  /** 提取码（部分盘类型无） */
  password?: string
  /** 网盘类型（归一化结果，未知类型原样保留） */
  diskType?: string
  /** 作品标题（同一条消息含多个作品的链接时用于区分） */
  workTitle?: string
  /** 备注（merged_by_type 形态才有） */
  note?: string
  /** 来源渠道（tg:频道名 / plugin:插件名，merged 形态） */
  source?: string
  /** 已格式化为 YYYY-MM-DD HH:mm（原始 RFC3339 解析失败时原样保留） */
  datetime?: string
}

/** /api/search results[] 元素（一条 TG 消息 / 插件记录，可含多条链接） */
export interface PanSearchItem {
  messageId?: string | number
  channel?: string
  datetime?: string
  title: string
  content?: string
  tags?: string[]
  links: PanLink[]
}

/** /api/search 响应（res=merge 时另有 merged_by_type，透传备用） */
export interface PanSearchResponse {
  total: number
  results: PanSearchItem[]
  mergedByType?: Record<string, PanLink[]>
}

/** /api/check/links 链接有效性 */
export type PanLinkState = 'ok' | 'bad' | 'locked' | 'unsupported' | 'uncertain'

export interface PanCheckItem {
  diskType: string
  url: string
  password?: string
}

export interface PanCheckResult extends PanCheckItem {
  state: PanLinkState
  /** 服务端判定说明（如「分享不存在」「need verify」「响应解析失败」），可用于二级判定与展示 */
  summary?: string
}

/** /api/health 归一化结果（UI 只用 authEnabled 判断是否提示配 token） */
export interface PanHealth {
  authEnabled: boolean
}

export interface PanConfig {
  /** 服务地址，如 http://192.168.1.10:8888 */
  baseURL: string
  /** 服务端 AUTH_ENABLED=true 时必填 */
  token: string
}
