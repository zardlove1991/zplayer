// domains 描述符一致性测试：
// 1. record/export 枚举一致性 —— lastSyncedScalars 必须覆盖 exportScalarTs 的全部 (store,field)，
//    锁死 adStripEnabled 漏记 recordSyncedScalars 导致「本地设置被远端静默回滚」的活 bug（C14）。
// 2. adStripEnabled 字段级 LWW 端到端传播。
// 3. 远端旧快照不回滚本地新改动。
// 4. SYNC_DOMAINS 与 exportStores 输出域名单一致（19 域，批次 F +live-favorite）。
import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { useSync } from '../useSync'
import { useSyncStore } from '../store'
import type { SyncTransport } from '../transport'
import { exportScalarTsFromDomains, exportStoresFromDomains, SYNC_DOMAINS } from '../domains'
import { usePlayerStore } from '../../video/stores/player'
import { useSettingStore } from '../../video/stores/setting'

const CONFIG = {
  url: 'https://webdav.example.com/dav',
  remotePath: '/zplayer-sync',
  username: 'user',
  password: 'pass',
}

class MemoryTransport implements SyncTransport {
  remote: string | null = null

  async testConnection(): Promise<boolean> {
    return true
  }

  async ensureDir(): Promise<void> {}

  async upload(_config: any, _filename: string, content: string): Promise<void> {
    this.remote = content
  }

  async download(_config: any, _filename: string): Promise<string | null> {
    return this.remote
  }
}

function newDevice(): ReturnType<typeof useSync> & { transport: MemoryTransport } {
  setActivePinia(createPinia())
  useSettingStore().webdavConfig = { ...CONFIG }
  const transport = new MemoryTransport()
  return Object.assign(useSync(transport), { transport })
}

describe('domains：标量 record/export 枚举一致性', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('一轮 sync 后 lastSyncedScalars 覆盖 exportScalarTs 的全部 (store,field)，无漏记', async () => {
    const transport = new MemoryTransport()
    useSettingStore().webdavConfig = { ...CONFIG }
    await useSync(transport).sync()

    const recorded = useSyncStore().lastSyncedScalars
    const exported = exportScalarTsFromDomains()
    for (const [store, fields] of Object.entries(exported)) {
      for (const field of Object.keys(fields)) {
        expect(recorded[store]?.[field], `${store}.${field} 漏记 recordSyncedScalars（会导致本地改动时间戳塌缩为 0，被远端静默回滚）`).toBeDefined()
      }
    }
    // 反向：record 不应引入导出面之外的字段
    for (const [store, fields] of Object.entries(recorded)) {
      for (const field of Object.keys(fields)) {
        expect(exported[store]?.[field], `${store}.${field} 在 record 有而 export 没有（两边枚举漂移）`).toBeDefined()
      }
    }
  })

  it('SYNC_DOMAINS 名单与 exportStores 输出域一致（23 域，P2 +music/comic-builtin-keys+iptv + torrent-search）', () => {
    const names = SYNC_DOMAINS.map(d => d.name)
    expect(names).toHaveLength(23)
    expect(new Set(names)).toEqual(new Set(Object.keys(exportStoresFromDomains())))
  })
})

describe('domains：adStripEnabled 字段级 LWW（C14 活 bug 回归）', () => {
  it('A 端新开关经 sync 传播到 B 端（bug 版本远端 ts 恒 0，B 永不采纳）', async () => {
    // A 端：先 sync 一轮建立标量 record（prev），再改开关并同步
    const a = newDevice()
    await a.sync()
    usePlayerStore().adStripEnabled = true
    await a.sync()

    // A 推出的快照里 adStripEnabled 必须带有效时间戳（> 0）
    const pushed = JSON.parse(a.transport.remote!)
    expect(pushed.stores.player.adStripEnabled).toBe(true)
    expect(pushed.scalarTs.player.adStripEnabled).toBeGreaterThan(0)

    // B 端：默认 false，sync 后应采纳 A 的新值
    const b = newDevice()
    b.transport.remote = a.transport.remote
    await b.sync()
    expect(usePlayerStore().adStripEnabled).toBe(true)
  })

  it('远端旧快照（ts 更早）不回滚本地新改动', async () => {
    const a = newDevice()
    await a.sync()
    usePlayerStore().adStripEnabled = true
    await a.sync()

    // 构造一份更旧的远端快照：adStripEnabled=false、ts=500（早于 A 改动的时间戳）
    const oldSnapshot = {
      version: 2,
      deviceId: 'device-old',
      exportedAt: 500,
      stores: { player: { adStripEnabled: false } },
      deleted: {},
      scalarTs: { player: { adStripEnabled: 500 } },
    }
    a.transport.remote = JSON.stringify(oldSnapshot)

    await a.sync()
    expect(usePlayerStore().adStripEnabled).toBe(true)
  })
})

/**
 * 配置类同步字段全清单快照（2026-10-16 审计后锁）：期望表与 SYNC_DOMAINS 实际
 * 对齐——未来漏登记新配置字段 / 误删既有字段，本断言直接红（「配置类的都同步」
 * 的机械化防线；新增字段 = 先在这里加期望，再在 domains.ts 登记）。
 */
describe('SYNC_DOMAINS 标量域字段清单（配置类防漏网）', () => {
  it('player/setting/novel-setting/comic-setting 的字段集与期望表完全一致', async () => {
    const { SYNC_DOMAINS } = await import('../domains')
    const expected: Record<string, string[]> = {
      player: [
        'defaultPlaybackRate', 'autoPlayNext', 'autoSkipIntroOutro', 'adStripEnabled',
        'skipHeadSeconds', 'skipEndSeconds', 'subtitleFontSize', 'subtitleDelayMs',
        'subtitlePreferredLangs', 'opensubtitlesApiKey', 'assrtToken',
        // 2026-10-16 补登记
        'quickSkipSeconds', 'adStripGenericEnabled',
        'danmakuEnabled', 'danmakuApi', 'danmakuUserId',
        'danmakuShieldRules', 'danmakuMergeEnabled', 'danmakuMergeWindowSeconds',
        'watermarkRegionsBySite', 'watermarkPatchMode', 'identifyVisionApiKey',
      ],
      setting: ['themeColorValue', 'wifiOnlyDownload', 'preferCache', 'tmdbApiKey',
        'themeMode', 'petEnabled', 'autoCheckUpdates'],
      'novel-setting': ['fontSize', 'lineHeight', 'readerTheme', 'turnPageType', 'autoLoadNext',
        'charSet', 'ttsRate', 'ttsEngine', 'ttsMultiVoice',
        'ttsVoiceMale', 'ttsVoiceFemale', 'ttsVoiceChild', 'ttsSpeakerOverrides'],
      'comic-setting': ['readerBackground', 'lastSearchKeyword', 'readingMode'],
    }
    for (const [name, fields] of Object.entries(expected)) {
      const def = SYNC_DOMAINS.find(d => d.name === name)
      expect(def, `域 ${name} 缺失`).toBeDefined()
      const actual = (def as any).fields.map((f: any) => f.name).sort()
      expect(actual, `域 ${name} 字段漂移`).toEqual([...fields].sort())
    }
  })
})
