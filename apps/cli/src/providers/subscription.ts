// apps/cli/src/providers/subscription.ts
// 订阅供应方（spec §6.3）：tvbox JSON → mapSiteToSite/mapLivesToSources；
// m3u/txt/auto → detectIptvFormat 判定 + 解析验证（解析器不抛，0 频道即失败）。
// 缓存 30min（--refresh 强拉）；上游挂且有过期缓存 → stale 兜底；单订阅失败不连坐。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  detectIptvFormat, fetchTvboxConfig, mapLivesToSources, mapSiteToSite, parseM3uSource, parseTxtSource, parseTvboxConfig,
} from '@zplayer/shared/cli-kit'
import type { SubscriptionEntry } from '../config/store'
import { subscriptionCachePath } from '../config/store'
import { redactText } from '../redact'
import type { LivePackEntry, ProviderLoadResult, SourcePack, SourceProvider } from './types'

const CACHE_TTL_MS = 30 * 60 * 1000

interface CacheFile { fetchedAt: number, text: string }

function readCache(url: string): CacheFile | undefined {
  const p = subscriptionCachePath(url)
  if (!existsSync(p)) return undefined
  try { return JSON.parse(readFileSync(p, 'utf8')) as CacheFile }
  catch { return undefined }
}

function writeCache(url: string, text: string): void {
  const p = subscriptionCachePath(url)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, JSON.stringify({ fetchedAt: Date.now(), text } satisfies CacheFile))
}

export function createSubscriptionProvider(
  subs: SubscriptionEntry[],
  opts: { refresh: boolean, timeoutMs: number },
): SourceProvider {
  return {
    id: 'subscription',
    async load(loadOpts): Promise<ProviderLoadResult> {
      const refresh = loadOpts.refresh || opts.refresh
      const timeoutMs = loadOpts.timeoutMs || opts.timeoutMs
      const notes: string[] = []
      const videoEntries: NonNullable<SourcePack['domains']['video']> = []
      const liveEntries: LivePackEntry[] = []
      let skippedCount = 0

      for (const sub of subs) {
        let text: string
        try {
          const cached = readCache(sub.url)
          if (!refresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
            text = cached.text
          }
          else {
            text = await fetchTvboxConfig(sub.url, timeoutMs)
            writeCache(sub.url, text)
          }
        }
        catch (err) {
          const cached = readCache(sub.url)
          if (cached) {
            text = cached.text
            notes.push(`订阅 ${sub.name} 拉取失败（${redactText(err instanceof Error ? err.message : String(err))}），使用过期缓存（stale）`)
          }
          else if (sub.kind === 'm3u' || sub.kind === 'txt') {
            // 显式清单 kind：拉取失败也产条目——探测层如实报 fail（否则退出码 1 不可达，
            // 死订阅静默消失会让「存在 fail」语义失效）
            notes.push(`订阅 ${sub.name} 拉取失败（${redactText(err instanceof Error ? err.message : String(err))}），仍按清单探测（预期 fail）`)
            liveEntries.push({ id: `sub_${sub.id}`, name: sub.name, url: sub.url, type: 'remote' })
            continue
          }
          else {
            notes.push(`订阅 ${sub.name} 拉取失败：${redactText(err instanceof Error ? err.message : String(err))}`)
            continue
          }
        }

        try {
          if (looksLikeTvbox(text)) {
            const parsed = parseTvboxConfig(text, sub.url)
            if (parsed.kind !== 'single') {
              notes.push(`订阅 ${sub.name} 是多仓配置（urls），v1 不跟进`)
              continue
            }
            for (const raw of parsed.sites) {
              const mapped = mapSiteToSite(raw, sub.id, sub.url, '')
              if (mapped.ok) {
                videoEntries.push({ id: mapped.site.id, name: mapped.site.name, url: mapped.site.url, type: mapped.site.type, ext: mapped.site.ext })
              }
              else {
                skippedCount++
                // drpy 类 skip 以 t4-drpys 条目进 pack：引擎在任何请求前给 skipped
                // local-gateway-required（spec §6.3「如实记为 skipped 并在报告里汇总」）。
                // url 用不可达占位（仅作合并去重键，引擎 skip 先于一切网络请求）。
                if (mapped.reason.includes('本地引擎网关')) {
                  videoEntries.push({
                    id: mapped.key ? `tvbox_${sub.id}_${mapped.key}` : `tvbox_${sub.id}_drpy_${skippedCount}`,
                    name: mapped.name,
                    url: `http://drpy.gateway.invalid/${sub.id}/${skippedCount}`,
                    type: 't4-drpys',
                  })
                }
              }
            }
            const mappedLives = mapLivesToSources(parsed.lives, sub.id, sub.url)
            skippedCount += mappedLives.skipped.length
            for (const l of mappedLives.sources) {
              liveEntries.push({ id: l.id, name: l.name, url: l.url, type: 'remote', epgUrl: l.epgUrl })
            }
            continue
          }

          // 非 tvbox：多仓（顶层 urls）先行拦下报准确原因；kind=tvbox 明确报错；m3u/txt/auto 走清单判定
          if (looksLikeMultiRepo(text)) {
            notes.push(`订阅 ${sub.name} 是多仓配置（顶层 urls），v1 不跟进`)
            continue
          }
          if (sub.kind === 'tvbox') {
            notes.push(`订阅 ${sub.name} 不是合法 TVBox 配置（JSON 解析失败或缺 sites/lives）；原文前 200 字符：${redactText(text.slice(0, 200))}`)
            continue
          }
          const format = detectIptvFormat(text)
          const channels = format === 'm3u'
            ? parseM3uSource(text, sub.id).channels
            : parseTxtSource(text, sub.id)
          if (channels.length === 0) {
            notes.push(`订阅 ${sub.name}（${sub.id}）解析失败（tvbox JSON 与 m3u/txt 清单均不成立）；原文前 200 字符：${redactText(text.slice(0, 200))}`)
            continue
          }
          liveEntries.push({ id: `sub_${sub.id}`, name: sub.name, url: sub.url, type: 'remote' })
        }
        catch (err) {
          notes.push(`订阅 ${sub.name} 处理失败：${redactText(err instanceof Error ? err.message : String(err))}`)
        }
      }
      if (skippedCount) notes.push(`已跳过 ${skippedCount} 个 drpy/不支持源（CLI 无本地引擎网关）`)
      return {
        pack: {
          schemaVersion: 1,
          packVersion: `sub-${new Date().toISOString().slice(0, 10)}`,
          generatedAt: new Date().toISOString(),
          domains: { video: videoEntries, live: liveEntries },
        },
        notes,
      }
    },
  }
}

/** tvbox 形态探测：JSON.parse 成功且含 sites/lives/urls 键（纯多仓由 looksLikeMultiRepo 先行拦截，不再落清单判定）。 */
function looksLikeTvbox(text: string): boolean {
  let parsed: any
  try {
    parsed = JSON.parse(text)
  }
  catch {
    return false
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  if ('urls' in parsed && !('sites' in parsed)) return false
  return 'sites' in parsed || 'lives' in parsed
}

/** 纯多仓：顶层 urls 数组且无 sites/lives——looksLikeTvbox 不认它，会落到 m3u/txt 解析
 *  得到含糊的「解析失败」，此处先行拦下报准确的「多仓 v1 不跟进」。 */
function looksLikeMultiRepo(text: string): boolean {
  let parsed: any
  try {
    parsed = JSON.parse(text)
  }
  catch {
    return false
  }
  return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    && Array.isArray(parsed.urls) && !('sites' in parsed) && !('lives' in parsed)
}
