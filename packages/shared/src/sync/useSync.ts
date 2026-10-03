// useSync —— 数据同步编排层。
// 编排流程：pull（下载远程快照）→ merge（合并到本地 store）→ push（上传合并后的快照）。
// 各端注入自己的 SyncTransport（mobile: uni.request, desktop: fetch），shared 不依赖具体实现。
//
// v2 快照新增字段：
//   deleted  —— 各 store 的删除墓碑（key → deletedAt），让"清空/删除"能跨端传播，
//               而不是被远程旧快照复活。
//   scalarTs —— 各标量偏好自己的更新时间，做字段级 LWW，避免旧远程值覆盖新本地修改。
//
// C14 收编（2026-10）：18 个同步域的描述符与六处消费引擎（导出/key 收集/标量时间戳/
// 标量记录/增量合并/全量恢复）全部在 ./domains.ts，本文件只保留编排逻辑。
// 新增同步域 = 在 domains.ts 的 SYNC_DOMAINS 加一条描述符，不要在这里回填枚举——
// adStripEnabled 漏记 recordSyncedScalars 导致「本地设置被远端静默回滚」的活 bug
// （2026-10 修复）就是平行枚举漂移的直接产物。

import { computed } from 'vue'

// setting store 属于编排层自身配置（syncBackend/githubConfig/webdavConfig），
// 不是可同步数据域；可同步域的描述符在 ./domains.ts。
import { useSettingStore } from '../video/stores/setting'
import { isWebDAVConfigured, type WebDAVConfig } from '../core/webdav'
import { isGitHubConfigured, type GitHubConfig } from '../core/github'
import { tryGetStorageSync, trySetStorageSync } from '../core'
import type { SyncTransport, SyncBackendConfig } from './transport'
import { SYNC_FILENAME, isStorageQuotaExceededError, isRateLimitExceededError } from './transport'
import { useSyncStore } from './store'
import { encryptSnapshotGzip, decryptRemoteContent, utf8Encode, utf8ByteLength } from './crypto'
import {
  applyRemoteReplaceFromDomains,
  collectCollectionItemsFromDomains,
  exportScalarTsFromDomains,
  exportStoresFromDomains,
  mergeRemoteFromDomains,
  recordSyncedScalarsFromDomains,
} from './domains'
import type { SyncSnapshot, SyncResult } from './types'

const SCHEMA_VERSION = 2
const LEGACY_SCHEMA_VERSION = 1

/**
 * 同步字符串哈希（FNV-1a 双种子拼 64 位 hex）。
 * 用于「快照没变化就跳过 push」：只要求确定性 + 低碰撞，不要求密码学强度——
 * 哈希相同才跳过（语义相同），哈希不同照常上传，最坏情况只是多传一次，不会丢数据。
 * 同步实现、零依赖：SubtleCrypto 在部分 Android WebView 非安全上下文不可用，不能用。
 */
function hashString(input: string): string {
  const bytes = utf8Encode(input)
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < bytes.length; i++) {
    h1 = (h1 ^ bytes[i]) >>> 0
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ bytes[i], 0x85ebca6b) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

function isSupportedVersion(v: number | undefined): boolean {
  return v === SCHEMA_VERSION || v === LEGACY_SCHEMA_VERSION
}

// ---- Device ID（经 PlatformStorage 持久化，跨会话稳定）----
// 不能直接调 localStorage：APP 逻辑层无此全局，ReferenceError 被下方 catch 吞掉后
// 每次调用都生成新 id，WebDAV 同步的设备身份跨会话漂移（2026-09-09 修复）。
function getDeviceId(): string {
  const KEY = 'zplayer-device-id'
  let id = ''
  try {
    id = tryGetStorageSync<string>(KEY) || ''
    if (!id) {
      id = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      trySetStorageSync(KEY, id)
    }
  } catch {
    id = `dev-${Date.now().toString(36)}`
  }
  return id
}

/**
 * 推导本次需要传播的删除墓碑。
 * 必须在 pull 之前调用：否则远程旧条目会先被合并回本地，本地 key 又"存在"了，
 * 删除操作就会被掩盖，清空/删除依然无法跨端同步。
 */
function derivePendingTombstones(): void {
  const syncStore = useSyncStore()
  const localKeys = collectCollectionItemsFromDomains()
  const deleted: Record<string, Record<string, number>> = {}

  // 上次同步见过、现在本地不存在的 key → 生成本次删除墓碑
  for (const [store, keys] of Object.entries(syncStore.lastSyncedKeys || {})) {
    for (const key of Object.keys(keys)) {
      if (!localKeys[store]?.[key]) {
        const existing = syncStore.tombstones[store]?.[key]
        deleted[store] = deleted[store] || {}
        // 已有墓碑（上次上传失败或远端删除传播而来）保留原时间戳；
        // 只有本地新删除才用当前时间，避免把远端墓碑越刷越新。
        deleted[store][key] = existing != null
          ? Math.max(deleted[store][key] || 0, existing)
          : Date.now()
      }
    }
  }
  // 保留之前生成的墓碑（上次上传失败等场景）
  for (const [store, keys] of Object.entries(syncStore.tombstones || {})) {
    for (const [key, ts] of Object.entries(keys)) {
      if (!localKeys[store]?.[key]) {
        deleted[store] = deleted[store] || {}
        deleted[store][key] = Math.max(deleted[store][key] || 0, ts)
      }
    }
  }
  // 本地仍存在的 key 不需要墓碑（重新添加 = 撤销删除）
  for (const [store, keys] of Object.entries(localKeys)) {
    if (!deleted[store]) continue
    for (const key of Object.keys(keys)) delete deleted[store][key]
  }
  syncStore.tombstones = deleted
}

/** 导出前的快照组装：先推导墓碑，再生成 stores + 标量时间戳。 */
function prepareSnapshotStores(): {
  stores: ReturnType<typeof exportStoresFromDomains>
  deleted: Record<string, Record<string, number>>
  scalarTs: Record<string, Record<string, number>>
} {
  const syncStore = useSyncStore()
  derivePendingTombstones()
  return { stores: exportStoresFromDomains(), deleted: syncStore.tombstones, scalarTs: exportScalarTsFromDomains() }
}

/** 解析并校验远程快照（兼容 v1）。 */
function parseSnapshot(raw: string): SyncSnapshot {
  let remote: SyncSnapshot
  try {
    remote = JSON.parse(raw) as SyncSnapshot
  } catch {
    throw new Error('远程数据已损坏，无法解析')
  }
  if (!isSupportedVersion(remote.version)) {
    throw new Error(`快照版本不兼容（期望 v${SCHEMA_VERSION} 或 v${LEGACY_SCHEMA_VERSION}，实际 v${remote.version ?? '?'}）`)
  }
  if (!remote.stores) throw new Error('快照格式无效')
  return remote
}

/** 「仅下载」：远程为权威，整组替换本地集合 + 标量（域级实现见 domains.ts）。 */
function applyRemoteReplace(remote: SyncSnapshot): void {
  applyRemoteReplaceFromDomains(remote)
  recordSyncedState()
}

/** 成功同步/上传后，记录当前状态作为下一次墓碑推导的基准。 */
function recordSyncedState(): void {
  const syncStore = useSyncStore()
  const localKeys = collectCollectionItemsFromDomains()
  syncStore.lastSyncedKeys = localKeys
  for (const [store, keys] of Object.entries(localKeys)) {
    const t = syncStore.tombstones[store]
    if (!t) continue
    for (const key of Object.keys(keys)) delete t[key]
  }
  recordSyncedScalarsFromDomains()
}

// ---- useSync composable ----

export function useSync(transport: SyncTransport) {
  const settingStore = useSettingStore()
  const syncStore = useSyncStore()

  // 按当前后端取配置：gist 走 githubConfig（token/gistId/syncPassword），webdav 走 webdavConfig。
  // 联合成员结构不相交，分支内按已知形状收窄。
  const config = computed<SyncBackendConfig>(() =>
    settingStore.syncBackend === 'gist' ? settingStore.githubConfig : settingStore.webdavConfig,
  )
  const isConfigured = computed(() =>
    settingStore.syncBackend === 'gist'
      ? isGitHubConfigured(config.value as GitHubConfig)
      : isWebDAVConfigured(config.value as WebDAVConfig),
  )
  const notConfiguredError = computed(() =>
    settingStore.syncBackend === 'gist' ? '请先配置 GitHub Gist 同步' : '请先配置 WebDAV',
  )

  /**
   * 上传：把本地 store 快照推到 WebDAV。
   * 内容与上次成功 push 完全一致（哈希相同）且目标配置未变时跳过上传，返回 false；
   * force=true 无视哈希强制上传（手动「仅上传」、quota 恢复验证场景）。
   */
  async function push(opts: { force?: boolean } = {}): Promise<boolean> {
    if (!isConfigured.value) throw new Error(notConfiguredError.value)

    const { stores, deleted, scalarTs } = prepareSnapshotStores()
    // 哈希只算语义内容：exportedAt/deviceId 每次都变，掺进来会造成「永远不同」的假象。
    // 算在明文上而非密文：AES-GCM 每次随机 IV，密文永不相等。
    const payloadHash = hashString(JSON.stringify({ stores, deleted, scalarTs }))
    // 目标指纹必须含后端标识 + syncPassword 指纹 + schema 版本：切后端/改密码/换 gist 后，
    // 远端文件需要用新密钥/新目标重写，内容没变也不能跳过（AES-GCM 随机 IV 使密文比对无效，
    // 所以哈希算在明文上，目标用字段指纹判断）。gist 指纹含 gistId：gist 被重建（id 回填变化）
    // 后哈希自动失效强制重推。token 刻意不入指纹：换 token 后同 gistId 的远端目标与内容不变，
    // 跳过是安全的；token 无权限时 PATCH 404 → transport 自愈重建 → gistId 变化触发重推。
    // 密码只入指纹不存明文：lastPushedTarget 会被 persist(2026-09 审计 2.4.3),
    // 哈希指纹达成同样的「改密码即失效」语义,且不在第二个 store 留明文。
    const backend = settingStore.syncBackend
    const webdav = config.value as WebDAVConfig
    const github = config.value as GitHubConfig
    const buildTarget = (b: string, cfg: SyncBackendConfig): string => {
      // 密码指纹:hashString 与 payloadHash 同通道,只用于变更检测
      const pwdFp = (pwd: string) => (pwd ? `h:${hashString(pwd)}` : '')
      return b === 'gist'
        ? `gist|${SCHEMA_VERSION}|${(cfg as GitHubConfig).gistId.trim()}|${pwdFp((cfg as GitHubConfig).syncPassword.trim())}`
        : `webdav|${SCHEMA_VERSION}|${(cfg as WebDAVConfig).url}|${(cfg as WebDAVConfig).username}|${(cfg as WebDAVConfig).remotePath}|${pwdFp((cfg as WebDAVConfig).syncPassword?.trim() ?? '')}`
    }
    const target = buildTarget(backend, config.value)
    if (!opts.force && payloadHash === syncStore.lastPushedHash && target === syncStore.lastPushedTarget) {
      return false
    }

    const snapshot: SyncSnapshot = {
      version: SCHEMA_VERSION,
      deviceId: getDeviceId(),
      exportedAt: Date.now(),
      stores,
      deleted,
      scalarTs,
    }

    // v2 gzip 信封两端通用：JSON 压缩 70-90%，同时服务坚果云月流量限额与 Gist 1MB 上限
    const password = config.value.syncPassword?.trim()
    const content = password
      ? await encryptSnapshotGzip(password, JSON.stringify(snapshot))
      : JSON.stringify(snapshot)

    // 目录/gist 确认会话级缓存：同一目标只确认一次（WebDAV MKCOL 一次；gist 的 ensureDir 是
    // no-op，gist 创建在 transport.upload 内部带 id 回填）。目标变化或上传失败时重置。
    const dirKey = backend === 'gist'
      ? `gist|${github.gistId.trim()}`
      : `webdav|${webdav.url}|${webdav.username}|${webdav.remotePath}`
    try {
      if (ensuredDirKey !== dirKey) {
        await transport.ensureDir(config.value)
        ensuredDirKey = dirKey
      }
      await transport.upload(config.value, SYNC_FILENAME, content)
    } catch (err) {
      ensuredDirKey = ''
      throw err
    }
    // 流量估算：统计实际上传的字节数（加密后含 base64 膨胀，与网端一致）
    useSyncStore().recordTraffic(utf8ByteLength(content), 0)
    syncStore.lastPushedHash = payloadHash
    // 用上传后的最新配置重算目标指纹:gist 首建时 transport 会回填新 gistId(config computed
    // 已更新),若沿用上传前的 target,里面是空 gistId → 下次 push 必不匹配,多一次全量上传
    // (2026-09 审计 2.4.2)。密码指纹同理走最新值。
    syncStore.lastPushedTarget = buildTarget(backend, config.value)
    return true
  }

  /** 下载 + 合并：从 WebDAV 拉远程快照，merge 到本地 store。 */
  async function pull(): Promise<{ added: number; updated: number; unchanged: number }> {
    if (!isConfigured.value) throw new Error(notConfiguredError.value)

    const raw = await transport.download(config.value, SYNC_FILENAME)
    if (!raw) return { added: 0, updated: 0, unchanged: 0 }
    // 流量估算：只统计真实发生的 200 下载（404 无 body 不计）
    useSyncStore().recordTraffic(0, utf8ByteLength(raw))

    const plain = await decryptRemoteContent(config.value.syncPassword?.trim(), raw)
    const remote = parseSnapshot(plain)
    // 必须在合并前先推导本地的待传播墓碑：否则本地新删除会被远程旧条目先合并回来。
    derivePendingTombstones()
    return mergeRemoteFromDomains(remote.stores, remote.exportedAt || 0, remote.deleted, remote.scalarTs)
  }

  /** 双向同步：先 pull 合并远程数据，再把合并后的本地状态 push 回去（无变更时跳过上传）。 */
  async function sync(): Promise<SyncResult> {
    return enqueueSync(async () => {
      if (!isConfigured.value) throw new Error(notConfiguredError.value)

      syncStore.startSync()
      try {
        const pulled = await pull()
        // quotaExceeded / rateLimited 时强制上传：用户点「立即同步试试」就是要验证配额/限流
        // 是否恢复，跳过上传会让恢复判定失真（拉取成功 ≠ 能写）。
        const pushed = await push({ force: syncStore.quotaExceeded || syncStore.rateLimited })
        recordSyncedState()
        syncStore.finishSync()
        // 手动同步成功 → 清除配额/限流停用标志（用户处理后第一次成功）
        if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
        if (syncStore.rateLimited) syncStore.clearRateLimited()

        const parts: string[] = []
        if (pulled.added > 0) parts.push(`新增 ${pulled.added}`)
        if (pulled.updated > 0) parts.push(`更新 ${pulled.updated}`)
        const message = pushed
          ? (parts.length ? `同步完成：${parts.join('，')}` : '同步完成，无新数据')
          : '同步完成：本地无变更，已跳过上传'

        return { pulled, pushed, message }
      } catch (err) {
        // quota exceeded：标记后不 throw 给 caller（避免 Settings.vue 把消息刷成红色错误）；
        // 这里仍 throw 出去（保持 caller 行为一致），但 store 里已经设了 quotaExceeded 标志。
        if (isStorageQuotaExceededError(err)) {
          syncStore.markQuotaExceeded()
        }
        else if (isRateLimitExceededError(err)) {
          syncStore.markRateLimited()
        }
        syncStore.failSync((err as Error).message)
        throw err
      }
    })
  }

  /** 仅上传（覆盖远程，不合并）。用于首次推送或强制覆盖场景。无视哈希强制上传。 */
  async function forcePush(): Promise<void> {
    return enqueueSync(async () => {
      if (!isConfigured.value) throw new Error(notConfiguredError.value)
      syncStore.startSync()
      try {
        await push({ force: true })
        recordSyncedState()
        syncStore.finishSync()
        if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
        if (syncStore.rateLimited) syncStore.clearRateLimited()
      } catch (err) {
        if (isStorageQuotaExceededError(err)) {
          syncStore.markQuotaExceeded()
        }
        else if (isRateLimitExceededError(err)) {
          syncStore.markRateLimited()
        }
        syncStore.failSync((err as Error).message)
        throw err
      }
    })
  }

  /** 仅下载（远程为权威，整体恢复本地数据）。 */
  async function forcePull(): Promise<void> {
    return enqueueSync(async () => {
      if (!isConfigured.value) throw new Error(notConfiguredError.value)
      syncStore.startSync()
      try {
        // 恢复场景必须全量：绕过条件请求（304 会被误判为"远程没有快照"）
        const raw = await transport.download(config.value, SYNC_FILENAME, { fresh: true })
        if (!raw) throw new Error('远程没有快照，无法恢复')
        useSyncStore().recordTraffic(0, utf8ByteLength(raw))
        const plain = await decryptRemoteContent(config.value.syncPassword?.trim(), raw)
        const remote = parseSnapshot(plain)
        applyRemoteReplace(remote)
        syncStore.finishSync()
        // forcePull 不一定 push，但仍说明远端可写，清除配额/限流停用标志让用户下次 sync 试试 push
        if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
        if (syncStore.rateLimited) syncStore.clearRateLimited()
      } catch (err) {
        if (isStorageQuotaExceededError(err)) {
          syncStore.markQuotaExceeded()
        }
        else if (isRateLimitExceededError(err)) {
          syncStore.markRateLimited()
        }
        syncStore.failSync((err as Error).message)
        throw err
      }
    })
  }

  return {
    config,
    isConfigured,
    syncing: computed(() => syncStore.syncing),
    lastSyncedAt: computed(() => syncStore.lastSyncedAt),
    error: computed(() => syncStore.error),
    quotaExceeded: computed(() => syncStore.quotaExceeded),
    quotaExceededAt: computed(() => syncStore.quotaExceededAt),
    rateLimited: computed(() => syncStore.rateLimited),
    rateLimitedAt: computed(() => syncStore.rateLimitedAt),
    sync,
    forcePush,
    forcePull,
    testConnection: () => transport.testConnection(config.value),
  }
}

/**
 * 启动时自动同步：已配置 WebDAV 且当前无同步任务时，后台执行一次双向同步
 * （先拉远程合并到本地，再推合并结果）。失败只记 console 日志，不阻塞首屏。
 * 本地数据被清空（历史/收藏/站点等）后重启，远程快照会据此恢复到本机。
 *
 * quotaExceeded = true 时静默跳过（不再尝试 push，避免每次启动被 403 顶回来）。
 * 用户清理完文件后需在 Settings 里手动点一次同步以恢复。
 */
export async function autoSyncOnLaunch(transport: SyncTransport): Promise<void> {
  const sync = useSync(transport)
  if (!sync.isConfigured.value || sync.syncing.value) return
  if (useSyncStore().quotaExceeded) return
  if (useSyncStore().rateLimited) return
  try {
    await sync.sync()
  } catch (err) {
    console.warn('[sync] 启动自动同步失败:', (err as Error).message)
  }
}

// ---- 所有同步路径共用一条串行队列（启动/手动/延迟不会并发写远程）----
let syncQueue: Promise<unknown> = Promise.resolve()

/** 已确认存在的远程目录指纹（会话级）。避免每次 push 都白发一个 MKCOL（坚果云免费版限 600 请求/30 分钟）。 */
let ensuredDirKey = ''

function enqueueSync<T>(task: () => Promise<T>): Promise<T> {
  const run = syncQueue.then(task, task)
  syncQueue = run.catch(() => {})
  return run
}

// ---- 关键操作触发的延迟同步（防抖 + 串行，避免高频操作刷爆 WebDAV）----
let syncTimer: ReturnType<typeof setTimeout> | null = null
let syncRunning = false
let syncQueued = false

async function runScheduledSync(transport: SyncTransport): Promise<void> {
  if (syncRunning) {
    // 同步还在跑：结束后自动补跑一次，避免本次变更被覆盖
    syncQueued = true
    return
  }
  // quotaExceeded / rateLimited = true 时静默跳过（不再刷日志、不再 throw）
  if (useSyncStore().quotaExceeded) return
  if (useSyncStore().rateLimited) return
  syncRunning = true
  try {
    await useSync(transport).sync()
  }
  catch (err) {
    console.warn('[sync] 变更同步失败:', (err as Error).message)
  }
  finally {
    syncRunning = false
    if (syncQueued) {
      syncQueued = false
      void runScheduledSync(transport)
    }
  }
}

/**
 * 关键操作（收藏、退出播放页、清空数据等）后的延迟上传：
 * 防抖 delay ms 合并连续操作，串行执行双向同步（先拉合并再推），失败静默。
 *
 * quotaExceeded = true 时静默 no-op：避免每次操作都排队一次注定失败的同步。
 */
export function scheduleSync(transport: SyncTransport, delay = 3000): void {
  if (!useSync(transport).isConfigured.value) return
  if (useSyncStore().quotaExceeded) return
  if (useSyncStore().rateLimited) return
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    syncTimer = null
    void runScheduledSync(transport)
  }, delay)
}
