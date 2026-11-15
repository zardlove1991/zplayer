// sync 隐私排除表测试（C14 收编：一处声明，统一断言）。
// 声明表在 ../domains.ts 的 SYNC_PRIVACY_EXCLUSIONS；新增敏感模块在那里加一行即可，
// 不要再在各模块自己的测试里散落新的 grep（存量 emby/tvbox/torrent-search/news 四份保留作双保险）。
//
// 断言分三层：
//   1. 词面 —— useSync.ts 源码不得出现排除模块引用（与存量 grep 测试同口径）；
//   2. import 行 —— domains.ts 的 import 来源不得指向排除模块（排除表自身声明含模块名，故按行检查）；
//   3. 运行时 —— 可同步域名单不含任何排除模块（pan Token 等零护栏补齐）。
import { readFileSync } from 'node:fs'
import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { SYNC_PRIVACY_EXCLUSIONS, SYNC_DOMAINS, exportStoresFromDomains } from '../domains'
import { useSiteStore } from '../../video/stores/site'

const USESYNC_SOURCE = readFileSync(new URL('../useSync.ts', import.meta.url), 'utf8')
const DOMAINS_SOURCE = readFileSync(new URL('../domains.ts', import.meta.url), 'utf8')
// 只取 import 语句行，避开 domains.ts 里排除表声明本身的模块名字面量
const DOMAIN_IMPORT_LINES = DOMAINS_SOURCE.split('\n').filter(l => l.trimStart().startsWith('import '))

describe('sync 隐私排除表', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('排除表覆盖已知敏感模块', () => {
    const names = SYNC_PRIVACY_EXCLUSIONS.map(e => e.module)
    for (const required of ['emby', 'tvbox', 'torrent-search-history', 'news', 'pan']) {
      expect(names, `排除表缺少 ${required}`).toContain(required)
    }
  })

  it.each(SYNC_PRIVACY_EXCLUSIONS.map(e => [e.module, e.pattern, e.reason] as const))(
    'useSync.ts 不得引用 %s（%s）',
    (_module, pattern, _reason) => {
      expect(USESYNC_SOURCE).not.toMatch(pattern)
    },
  )

  it.each(SYNC_PRIVACY_EXCLUSIONS.map(e => [e.module, e.pattern, e.reason] as const))(
    'domains.ts 的 import 不得指向 %s（%s）',
    (module, pattern, _reason) => {
      for (const line of DOMAIN_IMPORT_LINES) {
        expect(line, `domains.ts import 行引用了排除模块 ${module}: ${line.trim()}`).not.toMatch(pattern)
      }
    },
  )

  it('可同步域名单与导出域均不含排除模块', () => {
    const excluded = new Set(SYNC_PRIVACY_EXCLUSIONS.map(e => e.module))
    const domainNames = SYNC_DOMAINS.map(d => d.name)
    for (const name of domainNames) {
      expect(excluded.has(name), `同步域 ${name} 与隐私排除模块冲突`).toBe(false)
    }
    // pan Token 零护栏的运行时补齐：pan store 永不出现在快照里
    const snap = exportStoresFromDomains() as any
    expect(Object.keys(snap)).not.toContain('pan')
    // 磁力搜索历史永不出本机（源配置已进同步域 'torrent-search'，历史仍本地）
    expect(Object.keys(snap)).not.toContain('searchHistory')
    expect(JSON.stringify(snap['torrent-search'] ?? {})).not.toContain('searchHistory')
  })

  it('emby 站点指针不进同步快照（凭据仅本机，mobile/TV 收到即死源）', () => {
    const siteStore = useSiteStore()
    siteStore.sites = [
      { id: 's1', name: '普通源', url: 'https://a.test/api.php', type: 't1', enabled: true, ext: '', updatedAt: 1 },
      { id: 'emby_x', name: '我的 Emby', url: 'https://emby.test', type: 'emby', enabled: true, ext: { serverId: 'srv1' }, updatedAt: 2 },
    ] as any

    // 导出侧：快照不含 emby 站点
    const snap = exportStoresFromDomains() as any
    const exported: any[] = snap.site?.sites ?? []
    expect(exported.some((s: any) => s.type === 'emby')).toBe(false)
    expect(exported.some((s: any) => s.id === 's1')).toBe(true)

    // 合并侧：远端旧快照（含 emby，如历史备份）合并后不写入本端；
    // 本机已有 emby 站在合并/恢复后存活（list() 不过滤本地侧）
    const siteDomain = SYNC_DOMAINS.find(d => d.name === 'site') as any
    expect(siteDomain.filterItem({ type: 'emby' })).toBe(false)
    expect(siteDomain.filterItem({ type: 't1' })).toBe(true)
    const restored: any[] = siteDomain.replaceList!([
      { id: 's1', name: '普通源', type: 't1' },
      { id: 'emby_old', name: '旧备份里的 Emby', type: 'emby' },
    ] as any[])
    expect(restored.some((s: any) => s.type === 'emby')).toBe(false)
  })
})
