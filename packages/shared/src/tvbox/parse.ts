// packages/shared/src/tvbox/parse.ts
// TVBox 配置解析与源映射（纯函数，零运行时依赖，vitest 直测）。
//
// 契约（2026-09-27 实测 qist/tvbox 两份真实配置，见 spec §1.1）：
// - csp_ 前缀 api 依赖远程 jar 引擎 → 明确不支持（不在渲染层引入任意代码执行）
// - drpy 源（type 3 + api=drpy*.min.js + ext=脚本路径）是「客户端引擎」模式：
//   需经本地引擎网关（drpy-gateway，M2 落地）翻译成 mac-JSON 才能被 t4-drpys
//   适配器消费。mapSiteToSite 的 drpyGatewayUrl 参数就绪时映射为
//   t4-drpys（url=网关基址含 token，ext=脚本绝对地址）；未就绪时跳过并标注
// - api/ext/spider 字符串可能带 ";md5;<32位hex>" 完整性后缀，映射前剥除
// - 相对路径（./jar/… ./lib/… ./list.txt）相对配置 URL 所在目录解析
// - lives type 0 是 m3u/txt 清单 URL（live 模块 detectIptvFormat 已通吃两种）；
//   epg 含 {name}/{date} 模板时与 m3u 头 x-tvg-url 语义不同 → 不导入 epgUrl
import type { IptvSource, ParsedTvboxConfig, Site, TvboxLiveRaw, TvboxMultiRepoEntry, TvboxSiteRaw, TvboxSkippedEntry } from './types'

export class TvboxParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TvboxParseError'
  }
}

const MD5_SUFFIX_RE = /;md5;[0-9a-fA-F]{32}$/
const EPG_TEMPLATE_RE = /\{name\}|\{date\}/i

/** 剥掉 TVBox 资源地址尾部的 ";md5;<32位hex>" 完整性校验后缀（不带该后缀时原样返回） */
export function stripMd5Suffix(value: string): string {
  return MD5_SUFFIX_RE.test(value) ? value.replace(MD5_SUFFIX_RE, '') : value
}

/**
 * 相对路径 → 绝对 URL（相对配置文件所在目录）。
 * 已带协议的绝对地址原样返回；无法解析返回空串（调用方据此跳过该源）。
 */
export function resolveRelativeUrl(path: string, baseUrl: string): string {
  const raw = (path ?? '').trim()
  if (!raw) return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw
  if (!baseUrl) return ''
  try {
    return new URL(raw, baseUrl).toString()
  } catch {
    return ''
  }
}

/**
 * 解析配置文本。识别三种形态：
 * - 多仓：顶层 urls = [{url, name}…]（fast.json 系）；子配置 url 相对当前配置地址解析为绝对地址
 * - 单配置：sites / lives 数组（两者皆可缺省，视为空）
 * - LunaTV 站长配置：顶层 api_site 字典（{host: {name, api, detail}}），明文 JSON 或
 *   Base58 编码（LunaTV-config 仓库发布的密文形态）均可；规范化为 type 1 的
 *   TvboxSiteRaw[] 后走既有 t1 映射链（api 即苹果 CMS V10 端点）。
 */
export function parseTvboxConfig(text: string, configBaseUrl = ''): ParsedTvboxConfig {
  const trimmed = text.trim()
  let raw: any
  let isJson = false
  try {
    raw = JSON.parse(trimmed)
    isJson = true
  } catch { /* 非 JSON：落 Base58 尝试 */ }
  if (isJson) {
    return parseConfigObject(raw, configBaseUrl)
  }
  // 非 JSON：尝试 Base58（LunaTV-config 的发布形态）。纯 Base58 串特征：仅含字母表
  // 字符且长度足够（Base58 无 0OIl 四字符，排除十六进制哈希等短串误入）。
  if (/^[1-9A-HJ-NP-Za-km-z]{16,}$/.test(trimmed)) {
    const decoded = decodeBase58(trimmed)
    if (decoded) {
      try {
        const luna = normalizeLunaTvConfig(JSON.parse(new TextDecoder().decode(decoded)))
        if (luna) return luna
      } catch { /* 解出非 JSON / 非 LunaTV → 落通用错误 */ }
    }
  }
  throw new TvboxParseError('配置内容不是合法 JSON（可能是错误页或网关超时页面），也不是 Base58 编码的 LunaTV 配置')
}

/** 已解析出的 JSON 对象 → 配置形态判定（TVBox multi/single 与 LunaTV api_site 分流） */
function parseConfigObject(raw: any, configBaseUrl: string): ParsedTvboxConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TvboxParseError('配置结构不是 JSON 对象')
  }
  if (Array.isArray(raw.urls)) {
    const entries: TvboxMultiRepoEntry[] = raw.urls
      .filter((u: any) => u && typeof u.url === 'string' && u.url.trim())
      .map((u: any) => ({
        name: typeof u.name === 'string' && u.name.trim() ? u.name.trim() : undefined,
        url: resolveRelativeUrl(u.url.trim(), configBaseUrl),
      }))
      .filter((e: TvboxMultiRepoEntry) => !!e.url)
    if (entries.length) return { kind: 'multi', entries }
  }
  if (Array.isArray(raw.sites) || Array.isArray(raw.lives)) {
    return {
      kind: 'single',
      sites: Array.isArray(raw.sites) ? raw.sites.filter((s: any) => s && typeof s === 'object') : [],
      lives: Array.isArray(raw.lives) ? raw.lives.filter((s: any) => s && typeof s === 'object') : [],
    }
  }
  const luna = normalizeLunaTvConfig(raw)
  if (luna) return luna
  // 无 urls/sites/lives/api_site 的对象：保持旧行为（空 single），由调用方按空配置处理
  return { kind: 'single', sites: [], lives: [] }
}

/** LunaTV 站长配置（api_site 字典）→ TvboxSiteRaw[] 规范化；非 LunaTV 形态返回 null */
function normalizeLunaTvConfig(raw: any): ParsedTvboxConfig | null {
  const dict = raw?.api_site
  if (!dict || typeof dict !== 'object' || Array.isArray(dict)) return null
  const sites: TvboxSiteRaw[] = Object.entries(dict as Record<string, any>)
    .filter(([, v]) => v && typeof v === 'object')
    .map(([key, v]) => ({
      key,
      name: typeof v.name === 'string' ? v.name : '',
      // LunaTV 的 api 即完整苹果 CMS V10 端点（api.php/provide/vod），对齐 t1 契约
      // （site.url = 完整 API 端点）；detail 为 LunaTV 详情页地址，本应用不消费
      api: typeof v.api === 'string' ? v.api : '',
      type: 1,
    }))
  return { kind: 'single', sites, lives: [] }
}

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const BASE58_VALUES: Record<number, number> = {}
for (let i = 0; i < BASE58_ALPHABET.length; i++) BASE58_VALUES[BASE58_ALPHABET.charCodeAt(i)] = i

/** Base58（比特币字母表，无 0OIl）解码；非法字符 / 空串 / 超 1MB 返回 null。
 * 大整数逐位算法 O(n×m)，16KB 配置实测毫秒级；1MB 上限防大输入 O(n²) 发散。 */
export function decodeBase58(input: string): Uint8Array | null {
  if (!input || input.length > 1_048_576) return null
  const bytes = [0]
  for (let i = 0; i < input.length; i++) {
    const val = BASE58_VALUES[input.charCodeAt(i)]
    if (val === undefined) return null
    let carry = val
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58
      bytes[j] = carry & 0xff
      carry >>= 8
    }
    while (carry > 0) {
      bytes.push(carry & 0xff)
      carry >>= 8
    }
  }
  // 前导 '1' = 前导零字节（Base58 编码约定）
  let zeros = 0
  while (zeros < input.length && input.charCodeAt(zeros) === 49) zeros++
  const out = new Uint8Array(zeros + bytes.length)
  out.set(new Uint8Array(bytes).reverse(), zeros)
  return out
}

export type SiteMappingResult =
  | { ok: true; site: Site }
  | { ok: false; key: string; name: string; reason: string }

function skipSite(key: string, name: string, reason: string): SiteMappingResult {
  return { ok: false, key, name, reason }
}

/** drpy 引擎脚本文件名：drpy2.min.js / drpy.js / drpy3.min.js 等变体都认 */
const DRPY_ENGINE_RE = /^drpy[^/\\]*\.js$/i

/**
 * TVBox site → zplayer Site。映射规则见 spec §5：
 * type 0→t0、type 1→t1（playUrl 折叠进 ext object）、type 3 drpy→t4-drpys（仅当
 * drpyGatewayUrl 就绪，见下）、其余（csp_ jar 爬虫/嗅探/type 4/未知）一律跳过并给出原因。
 *
 * @param drpyGatewayUrl 本地引擎网关地址（含 drpy_token query，形如
 *   `http://127.0.0.1:28910/drpy?drpy_token=<hex>`）。桌面端同步前经
 *   zplayer:drpy:ensure 获取后传入；不传（或空串）时 drpy 源跳过并标注——
 *   drpy 客户端引擎模式必须经本地网关翻译成 mac-JSON（spec §1.1/§10）。
 *   生成形态：site.url = 网关基址（adapter 以 params.extend=ext 追加脚本地址，
 *   正好是网关分派所需的 extend 参数——adapter 零改动）。
 */
export function mapSiteToSite(
  raw: TvboxSiteRaw,
  subscriptionId: string,
  configBaseUrl: string,
  drpyGatewayUrl = '',
): SiteMappingResult {
  const key = String(raw?.key ?? '').trim()
  const name = String(raw?.name ?? '').trim() || key
  if (!key) return skipSite(key, name, '缺少 key 字段')
  const api = stripMd5Suffix(String(raw?.api ?? '').trim())
  if (!api) return skipSite(key, name, '缺少 api 字段')
  const type = Number(raw?.type)
  const siteId = `tvbox_${subscriptionId}_${key}`
  const extRaw = raw?.ext

  if (type === 0 || type === 1) {
    const url = resolveRelativeUrl(api, configBaseUrl)
    if (!url) return skipSite(key, name, 'api 无法解析为可用地址')
    if (type === 0) {
      return { ok: true, site: { id: siteId, name, url, type: 't0', enabled: true } }
    }
    // t1：ext object 透传（factory 消费 playUrl/categories）；TVBox 的 playUrl 是顶层字段，
    // 折叠进 ext 时让位给 ext 自带的 playUrl（源自带配置更具体）
    const extObj: Record<string, any> = extRaw && typeof extRaw === 'object' && !Array.isArray(extRaw) ? { ...extRaw } : {}
    const playUrl = typeof raw?.playUrl === 'string' ? raw.playUrl.trim() : ''
    if (playUrl && extObj.playUrl === undefined) extObj.playUrl = playUrl
    return {
      ok: true,
      site: { id: siteId, name, url, type: 't1', enabled: true, ext: Object.keys(extObj).length ? extObj : undefined },
    }
  }

  if (type === 3) {
    if (/^csp_/i.test(api)) return skipSite(key, name, '需要 jar 爬虫引擎（csp_）')
    const apiBase = api.split(/[?#]/)[0].split('/').pop() ?? ''
    if (DRPY_ENGINE_RE.test(apiBase)) {
      // drpy 客户端引擎模式：本地网关就绪时映射为 t4-drpys（url=网关基址含 token，
      // ext=脚本绝对地址——adapter 请求时以 params.extend 回传给网关分派）
      const extScript = typeof extRaw === 'string'
        ? (resolveRelativeUrl(stripMd5Suffix(extRaw.trim()), configBaseUrl) || '')
        : ''
      if (!drpyGatewayUrl) {
        return skipSite(key, name, 'drpy 客户端引擎源需本地引擎网关（未就绪）')
      }
      if (!extScript) return skipSite(key, name, 'drpy 源缺少脚本地址（ext）')
      return {
        ok: true,
        site: { id: siteId, name, url: drpyGatewayUrl, type: 't4-drpys', enabled: true, ext: extScript },
      }
    }
    return skipSite(key, name, '暂不支持的 type 3 源（嗅探/其它脚本）')
  }

  if (type === 4) return skipSite(key, name, '暂不支持的 type 4 源')
  return skipSite(key, name, `未知源类型（type ${String(raw?.type)}）`)
}

function sanitizeIdPart(input: string): string {
  const cleaned = input.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').replace(/^_+|_+$/g, '')
  return cleaned || 'src'
}

/**
 * TVBox lives[] → IPTV 源。type 0（m3u/txt 清单）才导入；
 * epg 仅在不含 {name}/{date} 模板时透传（zplayer EPG 走 m3u 头 x-tvg-url）。
 */
export function mapLivesToSources(
  raws: TvboxLiveRaw[],
  subscriptionId: string,
  configBaseUrl: string,
): { sources: IptvSource[]; skipped: TvboxSkippedEntry[] } {
  const sources: IptvSource[] = []
  const skipped: TvboxSkippedEntry[] = []
  const nameCount = new Map<string, number>()

  raws.forEach((raw, index) => {
    const name = String(raw?.name ?? '').trim() || `直播源${index + 1}`
    const type = Number(raw?.type ?? 0)
    if (type !== 0) {
      skipped.push({ key: `live_${index}`, name, reason: `暂不支持的直播类型（type ${String(raw?.type)}）` })
      return
    }
    const url = resolveRelativeUrl(String(raw?.url ?? ''), configBaseUrl)
    if (!/^https?:\/\//i.test(url)) {
      skipped.push({ key: `live_${index}`, name, reason: '直播清单地址缺失或无法解析' })
      return
    }
    const epgRaw = String(raw?.epg ?? '').trim()
    const epgUrl = epgRaw && !EPG_TEMPLATE_RE.test(epgRaw)
      ? (resolveRelativeUrl(epgRaw, configBaseUrl) || undefined)
      : undefined
    // lives 没有 key 字段，id 以「清洗后的 name」为锚（同 id 判定与去重计数同键，防止
    // 'A B'/'A.B' 这类清洗后同 id 的重名互相覆盖——importSources 不报重复，丢源无感知）；
    // 重名追加序号防撞（id 与 name 同步追加）
    const idKey = sanitizeIdPart(name)
    const seq = (nameCount.get(idKey) ?? 0) + 1
    nameCount.set(idKey, seq)
    sources.push({
      id: `tvbox_${subscriptionId}_live_${sanitizeIdPart(name)}${seq > 1 ? `_${seq}` : ''}`,
      name: seq > 1 ? `${name}@${seq}` : name,
      url,
      type: 'remote',
      enabled: true,
      epgUrl,
    })
  })

  return { sources, skipped }
}
