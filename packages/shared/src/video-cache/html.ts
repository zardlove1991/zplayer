/**
 * HTML 资源提取与 URL 改写 —— 用于 iframe HTML 缓存的"自包含"生成。
 *
 * 提取器用 node-html-parser 解析 DOM；改写器基于传入的 map 替换已知 URL。
 * 未在 map 中的 URL 保留原样（运行时回退在线）。
 *
 * 选用 node-html-parser 而非 cheerio：
 * - 项目已装 node-html-parser（dependencies），零新增依赖
 * - 体积比 cheerio 小约 70%，跨端打包对 APP 友好
 * - API 类似 cheerio 子集，足够本模块使用
 */

import { parse as parseHTML } from 'node-html-parser'
import { resolveAbsoluteUrl } from './url'

export type ResourceKind = 'script' | 'style' | 'image' | 'media' | 'iframe' | 'font' | 'other'
export type ResourceAttr = 'src' | 'href' | 'srcset' | 'poster' | 'inline-url'

export interface ResourceRef {
  attr: ResourceAttr
  rawUrl: string
  absoluteUrl: string
  kind: ResourceKind
}

const SKIP_SCHEMES = /^(javascript|data|mailto|about|blob):/i

function classify(tag: string): ResourceKind {
  if (tag === 'script') return 'script'
  if (tag === 'link' || tag === 'style') return 'style'
  if (tag === 'img') return 'image'
  if (tag === 'video' || tag === 'audio' || tag === 'source') return 'media'
  if (tag === 'iframe') return 'iframe'
  return 'other'
}

export function extractResourceRefs(html: string, baseUrl: string): ResourceRef[] {
  const root = parseHTML(html)
  const refs: ResourceRef[] = []
  const seen = new Set<string>()

  const push = (ref: Omit<ResourceRef, 'absoluteUrl'> & { absoluteUrl?: string }) => {
    if (SKIP_SCHEMES.test(ref.rawUrl)) return
    if (ref.rawUrl.startsWith('#')) return
    try {
      // 用 resolveAbsoluteUrl 而非 `new URL()`：APP 老 webview 没有 URL 全局（详见 ./url.ts 注释）
      const abs = resolveAbsoluteUrl(ref.rawUrl, baseUrl)
      if (seen.has(abs)) return
      seen.add(abs)
      refs.push({ ...ref, absoluteUrl: abs } as ResourceRef)
    }
    catch {
      // 解析失败：忽略
    }
  }

  const collect = (selector: string, attr: ResourceAttr, kind: ResourceKind) => {
    root.querySelectorAll(selector).forEach((el) => {
      const v = el.getAttribute(attr)
      if (v) push({ attr, rawUrl: v, kind })
    })
  }

  collect('script[src]', 'src', 'script')
  collect('link[href]', 'href', 'style')
  collect('img[src]', 'src', 'image')
  collect('video[src]', 'src', 'media')
  collect('video[poster]', 'poster', 'image')
  collect('audio[src]', 'src', 'media')
  collect('iframe[src]', 'src', 'iframe')

  // source 标签的 tagName 单独判断 kind
  root.querySelectorAll('source[src]').forEach((el) => {
    const v = el.getAttribute('src')
    if (v) push({ attr: 'src', rawUrl: v, kind: classify(el.tagName?.toLowerCase() || 'source') })
  })

  // inline style url(...)
  root.querySelectorAll('style').forEach((el) => {
    const css = el.textContent || ''
    const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(css)) !== null) {
      push({ attr: 'inline-url', rawUrl: m[2], kind: 'image' })
    }
  })

  return refs
}

/**
 * 根据 url → localRelPath 映射改写 HTML 中的引用。
 *
 * 仅替换"资源元素"（script/link/img/video/audio/source/iframe）以及 inline-style
 * url() 中匹配 map 的 URL。未在 map 中的 URL 保持原样；anchor href 等导航链接**永不**改写，
 * 即便其 URL 出现在 map 中 — 避免误把用户链接指向本地缓存路径。
 */
export function rewriteHtmlRefs(html: string, urlMap: Record<string, string>, _baseUrl: string): string {
  const root = parseHTML(html)

  const rewriteAttr = (el: any, attr: string) => {
    const v = el.getAttribute(attr)
    if (v && urlMap[v] !== undefined) {
      el.setAttribute(attr, urlMap[v])
    }
  }

  // 资源元素
  root.querySelectorAll('script[src]').forEach(el => rewriteAttr(el, 'src'))
  root.querySelectorAll('link[href]').forEach(el => rewriteAttr(el, 'href'))
  root.querySelectorAll('img[src]').forEach(el => rewriteAttr(el, 'src'))
  root.querySelectorAll('video[src]').forEach(el => rewriteAttr(el, 'src'))
  root.querySelectorAll('video[poster]').forEach(el => rewriteAttr(el, 'poster'))
  root.querySelectorAll('audio[src]').forEach(el => rewriteAttr(el, 'src'))
  root.querySelectorAll('source[src]').forEach(el => rewriteAttr(el, 'src'))
  root.querySelectorAll('iframe[src]').forEach(el => rewriteAttr(el, 'src'))

  // inline-style url()
  root.querySelectorAll('style').forEach((el) => {
    const css = el.textContent || ''
    const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g
    el.set_content(css.replace(re, (_full, quote, url) => {
      const local = urlMap[url]
      return local ? `url(${quote}${local}${quote})` : _full
    }))
  })

  return root.toString()
}
