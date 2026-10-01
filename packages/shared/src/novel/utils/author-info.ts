/**
 * 小说作者资料（尽力而为层）：360百科词条提取 头像/简介/基本信息。
 *
 * 2026-10-01 实测调研（作者页功能选型）：
 *   - 360百科（baike.so.com）无反爬，Chrome UA 直出 → 采用
 *   - 百度百科：瑞数 JS challenge，纯 fetch 拿不到 → 排除
 *   - 起点搜索：202 反爬 → 排除；维基百科：直连不通（网络封锁）→ 排除
 * 页面锚点（实测样本：天蚕土豆/唐家三少）：
 *   - 首图  <img id="js-entry-image" ... src="https://so1.360tres.com/dr/...jpg">
 *   - 简介  <meta name=description content="名,名（1989...">（前缀是词条名重复，剥掉）
 *   - 基本信息  .cardlist-name/.cardlist-value 成对（中文名/别名/出生日期…）
 * 拿不到任何字段都算正常（返回 null）：调用方静默隐藏资料区，不阻塞作品列表。
 * 注意：360百科有基于频率的软反爬 —— 连续快速请求会 302 到 qcaptcha.so.com「访问异常页」
 * （JS 验证，非浏览器客户端过不了）。应用内单次进页一次请求 + 会话 memo，正常使用打不到阈值；
 * 撞上时本模块返回 null 静默降级，并做负缓存避免重试连击加深标记。
 * 作者页作品列表不走这里 —— 走 aggregatedSearch(作者名) 按作者过滤，见桌面端 NovelAuthor.vue。
 */
import { cleanText, decodeHTMLEntities, fetchText } from '../adapters/utils'

/** 词条基本信息卡的一条「字段名：值」 */
export interface NovelAuthorFact {
  label: string
  value: string
}

/** 作者资料（360百科词条）。字段都可能缺（description 为空串表示没拿到简介）。 */
export interface NovelAuthorInfo {
  /** 词条标题（可能是规范名，与搜索名不完全一致，如别名重定向） */
  name: string
  /** 词条首图（360tres CDN 静态地址，无签名不过期） */
  imageUrl?: string
  /** 词条 meta description 简介 */
  description: string
  /** 基本信息（中文名/别名/出生日期/国籍…，最多 8 条，顺序照页面） */
  facts: NovelAuthorFact[]
  /** 词条页 URL（搜索入口，会 302 到词条 doc 页；fetchText 只回 body 拿不到落点，故存此值） */
  sourceUrl: string
}

const BAIKE_ENTRY_URL = 'https://baike.so.com/doc/search?word='
/** 桌面 Electron 渲染层 UA 自带 Electron 字样，个别站点会区别对待；显式带浏览器 UA 保持与实测一致 */
const BAIKE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** 从 360百科词条页 HTML 提取作者资料；结构对不上返回 null。纯函数可单测。 */
export function extractAuthorInfoFromBaike(html: string, fallbackName: string, sourceUrl: string): NovelAuthorInfo | null {
  if (!html) return null

  const name = extractEntryTitle(html) || fallbackName

  const imageUrl = extractEntryImage(html)
  const description = extractMetaDescription(html, name)
  const facts = extractEntryFacts(html)

  // 词条页判定：首图和简介至少得有一个，否则大概率落在搜索列表页/404 上
  if (!imageUrl && !description && !facts.length) return null

  return { name, imageUrl, description, facts, sourceUrl }
}

/** `<title>天蚕土豆_360百科</title>` → `天蚕土豆`；优先词条 h1 标题 */
function extractEntryTitle(html: string): string {
  const h1 = html.match(/<h1[^>]*>\s*<span\s+class="?title"?[^>]*>([^<]+)<\/span>/i)
  if (h1?.[1]) return decodeHTMLEntities(h1[1]).trim()
  const title = html.match(/<title>([^<]+)<\/title>/i)
  if (title?.[1]) return decodeHTMLEntities(title[1]).replace(/_?360百科\s*$/, '').trim()
  return ''
}

/** 词条首图：`<img id="js-entry-image" ... src="...">`（属性引号不稳定；src 锚定在该 img 标签内，防误抓前一个 img 的 src） */
function extractEntryImage(html: string): string | undefined {
  const anchor = html.indexOf('js-entry-image')
  if (anchor < 0) return undefined
  const tagStart = html.lastIndexOf('<img', anchor)
  const tagEnd = html.indexOf('>', anchor)
  if (tagStart < 0 || tagEnd < 0) return undefined
  const src = html.slice(tagStart, tagEnd).match(/\ssrc=["']?([^"'\s>]+)/i)
  const url = src?.[1]
  return url && /^https?:\/\//.test(url) ? url : undefined
}

/** meta description：剥「词条名,」重复前缀（实测形态 `天蚕土豆,天蚕土豆（1989...`） */
function extractMetaDescription(html: string, name: string): string {
  for (const tag of html.match(/<meta\s+[^>]*>/gi) || []) {
    if (!/name=["']?description["']?/i.test(tag)) continue
    const content = tag.match(/content=["']([^"']*)["']/i)?.[1]
    if (!content) continue
    let text = decodeHTMLEntities(content)
    const prefix = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    text = text.replace(new RegExp(`^\\s*${prefix}\\s*[,，、]\\s*`), '')
    return cleanText(text)
  }
  return ''
}

/** 基本信息卡：`<p class="cardlist-name" title="中文名">…</p><p class="cardlist-value" title="李虎">…</p>` */
function extractEntryFacts(html: string): NovelAuthorFact[] {
  const facts: NovelAuthorFact[] = []
  const pattern = /cardlist-name[^>]*title=["']?([^"'>]+)["']?[^>]*>[^<]*<\/p>\s*<p\s+class="?cardlist-value"?[^>]*title=["']?([^"'>]+)["']?[^>]*>/g
  for (const m of html.matchAll(pattern)) {
    const label = decodeHTMLEntities(m[1]).trim()
    const value = decodeHTMLEntities(m[2]).trim()
    if (label && value) facts.push({ label, value })
    if (facts.length >= 8) break
  }
  return facts
}

const infoCache = new Map<string, Promise<NovelAuthorInfo | null>>()
/** 负缓存（取不到资料）：短 TTL 内不重试，防验证页期间反复请求加深风控标记 */
const negativeCache = new Map<string, number>()
const NEGATIVE_TTL_MS = 5 * 60 * 1000

/**
 * 拉取作者资料（360百科），尽力而为：
 * - 任何网络/解析失败 → resolve null（不 reject，调用方无需 try/catch）
 * - 成功结果按名字做会话级 memo；null 负缓存 5 分钟（验证页/无词条期间不重试连击）
 * - 302 跳词条页由 fetch 层自动跟随；超时 8s、不重试，避免阻塞作品列表渲染
 */
export async function fetchNovelAuthorInfo(name: string): Promise<NovelAuthorInfo | null> {
  const key = name.trim()
  if (!key) return null
  const cached = infoCache.get(key)
  if (cached) return cached

  const negatedAt = negativeCache.get(key)
  if (negatedAt !== undefined && Date.now() - negatedAt < NEGATIVE_TTL_MS) return null

  const promise = (async () => {
    try {
      const url = `${BAIKE_ENTRY_URL}${encodeURIComponent(key)}`
      const html = await fetchText(url, {
        timeout: 8000,
        retries: 0,
        headers: { 'User-Agent': BAIKE_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
      })
      const info = extractAuthorInfoFromBaike(html, key, url)
      if (!info) {
        negativeCache.set(key, Date.now())
        if (/qcaptcha\.so\.com|访问异常/.test(html)) {
          console.warn(`[author-info] 360百科软反爬命中（验证页），${NEGATIVE_TTL_MS / 60000} 分钟内跳过 ${key} 的资料请求`)
        }
      }
      return info
    }
    catch {
      negativeCache.set(key, Date.now())
      return null
    }
  })()
  infoCache.set(key, promise)
  // null 结果立即撤出 memo，交给 negativeCache 的 5min TTL 管控 —— 否则一次瞬时失败
  // 会把该作者的资料整场会话锁死为空（TTL 检查在 infoCache 命中之后，永远轮不到）
  void promise.then((info) => {
    if (!info) infoCache.delete(key)
  })
  return promise
}

/**
 * 作者名匹配（作品列表过滤用）：去空白后包含判定。
 * 兼容搜索结果里的作者变体（`天蚕土豆(合作)`、`天蚕土豆 著` 等）；
 * 不做反向包含 —— 书名撞作者名的杂音（作者字段为书名）不该被放进作品集。
 */
export function authorNameMatches(candidate: string, name: string): boolean {
  const c = (candidate || '').replace(/\s+/g, '').toLowerCase()
  const n = (name || '').replace(/\s+/g, '').toLowerCase()
  if (!c || !n) return false
  return c.includes(n)
}
