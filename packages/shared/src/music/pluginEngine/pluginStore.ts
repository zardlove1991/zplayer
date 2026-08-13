/**
 * pluginStore — Pinia store for managing music plugin lifecycle.
 *
 * Manages:
 * - Plugin installation (from source code string)
 * - Enable / disable / uninstall
 * - Ordering
 * - User variables per plugin
 * - Persistence (localStorage via Pinia persist)
 */

import { defineStore } from 'pinia'
import { mountPlugin, mountPluginSync, type MountedPlugin } from './sandbox'
import { MusicFreeAdapter } from './MusicFreeAdapter'
import { resetFactory } from '../adapters/factory'
import { BUILTIN_MUSIC_SOURCES } from '../adapters/types'

export interface StoredPlugin {
  /** Unique hash (SHA-256 of source) */
  hash: string
  /** Platform name */
  platform: string
  /** Display name */
  name: string
  /** Source code (stored for re-mount) */
  code: string
  /** File path / URL identifier */
  path: string
  /** Plugin version */
  version?: string
  /** Enabled? */
  enabled: boolean
  /** Sort order (lower = higher) */
  order: number
  /** User-configurable variables */
  userVariables: Record<string, string>
}

export interface PluginMeta {
  platform: string
  hash: string
  enabled: boolean
  order: number
  userVariables: Record<string, string>
}

/**
 * Estimate localStorage usage (approximate).
 * Returns bytes used by this store's persisted data.
 */
function estimateStorageUsage(plugins: StoredPlugin[]): number {
  try {
    const data = JSON.stringify(plugins)
    return new Blob([data]).size
  } catch {
    return 0
  }
}

export const useMusicPluginStore = defineStore('musicPlugin', {
  state: () => ({
    plugins: [] as StoredPlugin[],
    /** 用户启用的内置硬编码音乐适配器 key（netease/kuwo 等，持久化）。
     *  空壳模式下由聚合插件 musicBuiltins 写入，factory 按 key 注册对应适配器。 */
    enabledBuiltinKeys: [] as string[],
  }),

  getters: {
    /** Get all enabled plugins, sorted by order */
    enabledPlugins(state): StoredPlugin[] {
      return state.plugins
        .filter(p => p.enabled)
        .sort((a, b) => a.order - b.order)
    },

    /** Get all plugins (including disabled), sorted by order */
    sortedPlugins(state): StoredPlugin[] {
      return [...state.plugins].sort((a, b) => a.order - b.order)
    },

    /** Check if a plugin with given hash already exists */
    isInstalled(state) {
      return (hash: string) => state.plugins.some(p => p.hash === hash)
    },

    /** Check if a platform name is already used */
    isPlatformExists(state) {
      return (platform: string) => state.plugins.some(p => p.platform === platform)
    },

    /** Estimated storage usage in bytes */
    storageUsage(): number {
      return estimateStorageUsage(this.plugins)
    },
  },

  actions: {
    /**
     * Install a plugin from its source code.
     * Returns the installed plugin, or throws if invalid.
     */
    async installPlugin(code: string, path: string): Promise<StoredPlugin> {
      // 预检查：估算存储容量，防止超限（localStorage 通常 5-10MB 限制）
      const estimatedSize = new Blob([code]).size + this.storageUsage
      const STORAGE_LIMIT = 4 * 1024 * 1024 // 4MB 预留（部分浏览器限制更低）
      if (estimatedSize > STORAGE_LIMIT) {
        const currentMB = (this.storageUsage / (1024 * 1024)).toFixed(2)
        const neededMB = (estimatedSize / (1024 * 1024)).toFixed(2)
        throw new Error(`存储空间不足（当前 ${currentMB}MB，需 ${neededMB}MB，上限 4MB）。请删除部分插件后重试。`)
      }

      const mounted = await mountPlugin(code, path)

      // Check for duplicate hash
      if (this.plugins.some(p => p.hash === mounted.hash)) {
        throw new Error(`插件已安装：${mounted.platform}`)
      }

      // Check for duplicate platform name（空壳模式无内置源，同名插件可安装）
      if (__INCLUDE_DEFAULT_SOURCES__ && (BUILTIN_MUSIC_SOURCES as readonly string[]).includes(mounted.platform.toLowerCase())) {
        throw new Error(`平台名 "${mounted.platform}" 与内置源冲突，请在插件中使用不同名称`)
      }
      if (this.plugins.some(p => p.platform === mounted.platform)) {
        throw new Error(`平台名 "${mounted.platform}" 已被其他插件占用`)
      }

      const stored: StoredPlugin = {
        hash: mounted.hash,
        platform: mounted.platform,
        // 优先用插件自带 name（如「QQ音乐(聚合)」），否则回退 platform
        name: mounted.raw?.name || mounted.platform,
        code,
        path,
        version: mounted.version,
        enabled: true,
        order: this.plugins.length,
        userVariables: {},
      }

      this.plugins.push(stored)

      // 重新注册 factory，使新插件立即可用
      try {
        resetFactory()
      } catch {
        // factory 未初始化时跳过
      }

      return stored
    },

    /**
     * 原子升级插件：先 mount 新代码，成功后才原位替换旧条目。
     * 保留旧插件的 enabled / order / userVariables；mount 失败时旧插件不受影响。
     * 与 installPlugin 的「先卸载再安装」不同，不会出现升级失败丢插件的情况。
     */
    async replacePlugin(hash: string, code: string, path: string): Promise<StoredPlugin> {
      const existingIdx = this.plugins.findIndex(p => p.hash === hash)
      if (existingIdx === -1) {
        throw new Error(`插件不存在：${hash}，无法升级`)
      }
      const existing = this.plugins[existingIdx]

      // 先挂载新代码，任何失败都提前抛出，旧条目保持原样
      const mounted = await mountPlugin(code, path)
      if (mounted.hash === existing.hash) {
        return existing
      }

      if (__INCLUDE_DEFAULT_SOURCES__ && (BUILTIN_MUSIC_SOURCES as readonly string[]).includes(mounted.platform.toLowerCase())) {
        throw new Error(`平台名 "${mounted.platform}" 与内置源冲突，请在插件中使用不同名称`)
      }
      if (this.plugins.some(p => p.platform === mounted.platform && p.hash !== existing.hash)) {
        throw new Error(`平台名 "${mounted.platform}" 已被其他插件占用`)
      }

      const next: StoredPlugin = {
        hash: mounted.hash,
        platform: mounted.platform,
        name: mounted.raw?.name || mounted.platform,
        code,
        path,
        version: mounted.version,
        enabled: existing.enabled,
        order: existing.order,
        userVariables: existing.userVariables,
      }
      this.plugins[existingIdx] = next

      try {
        resetFactory()
      } catch {
        // factory 未初始化时跳过
      }
      return next
    },

    /**
     * Uninstall a plugin by hash.
     */
    uninstallPlugin(hash: string): void {
      const idx = this.plugins.findIndex(p => p.hash === hash)
      if (idx !== -1) {
        this.plugins.splice(idx, 1)
        // 重新注册 factory
        try {
          resetFactory()
        } catch {
          // factory 未初始化时跳过
        }
      }
    },

    /**
     * Enable or disable a plugin.
     */
    setPluginEnabled(hash: string, enabled: boolean): void {
      const plugin = this.plugins.find(p => p.hash === hash)
      if (plugin) {
        plugin.enabled = enabled
        // 重新注册 factory
        try {
          resetFactory()
        } catch {
          // factory 未初始化时跳过
        }
      }
    },

    /**
     * Update plugin order (pass array of hashes in desired order).
     */
    setPluginOrder(hashes: string[]): void {
      hashes.forEach((hash, idx) => {
        const plugin = this.plugins.find(p => p.hash === hash)
        if (plugin) {
          plugin.order = idx
        }
      })
    },

    /**
     * Set user variables for a plugin.
     */
    setUserVariables(hash: string, variables: Record<string, string>): void {
      const plugin = this.plugins.find(p => p.hash === hash)
      if (plugin) {
        plugin.userVariables = { ...variables }
      }
    },

    /** 启用内置硬编码音乐适配器（幂等） */
    enableBuiltinKey(key: string): void {
      if (!this.enabledBuiltinKeys.includes(key)) {
        this.enabledBuiltinKeys.push(key)
        try {
          resetFactory()
        } catch {
          // factory 未初始化时跳过
        }
      }
    },

    /** 停用内置硬编码音乐适配器 */
    removeBuiltinKey(key: string): void {
      const idx = this.enabledBuiltinKeys.indexOf(key)
      if (idx > -1) {
        this.enabledBuiltinKeys.splice(idx, 1)
        try {
          resetFactory()
        } catch {
          // factory 未初始化时跳过
        }
      }
    },

    /** 内置硬编码音乐适配器是否已启用 */
    hasBuiltinKey(key: string): boolean {
      return this.enabledBuiltinKeys.includes(key)
    },

    /** 一次性批量启用（聚合插件导入用，避免逐个触发 resetFactory） */
    enableBuiltinKeys(keys: string[]): number {
      let added = 0
      for (const key of keys) {
        if (!this.enabledBuiltinKeys.includes(key)) {
          this.enabledBuiltinKeys.push(key)
          added++
        }
      }
      if (added > 0) {
        try {
          resetFactory()
        } catch {
          // factory 未初始化时跳过
        }
      }
      return added
    },

    /** 清理 enabledBuiltinKeys 中不在 validKeys 内的历史遗留 key（清单已删除/非法），返回清理数量。 */
    pruneBuiltinKeys(validKeys: string[]): number {
      const valid = new Set(validKeys)
      const before = this.enabledBuiltinKeys.length
      this.enabledBuiltinKeys = this.enabledBuiltinKeys.filter(k => valid.has(k))
      const removed = before - this.enabledBuiltinKeys.length
      if (removed > 0) {
        try {
          resetFactory()
        } catch {
          // factory 未初始化时跳过
        }
      }
      return removed
    },

    /**
     * Get a MusicFreeAdapter for a plugin by hash.
     * Returns null if not found or disabled.
     */
    getAdapter(hash: string): MusicFreeAdapter | null {
      const stored = this.plugins.find(p => p.hash === hash)
      if (!stored || !stored.enabled) return null

      try {
        const mounted = mountPluginSync(stored.code, stored.path)
        return new MusicFreeAdapter(mounted, stored.userVariables)
      } catch (err) {
        console.warn(`[music-plugin] adapter 挂载失败: ${stored.platform}`, err)
        return null
      }
    },

    /**
     * Get all enabled adapters.
     */
    getAllAdapters(): MusicFreeAdapter[] {
      return this.enabledPlugins
        .map(p => {
          try {
            const mounted = mountPluginSync(p.code, p.path)
            return new MusicFreeAdapter(mounted, p.userVariables)
          } catch (err) {
            // 单个插件挂载失败不阻塞其他插件，但必须留日志便于诊断
            console.warn(`[music-plugin] 插件挂载失败，已跳过: ${p.platform}`, err)
            return null
          }
        })
        .filter((a): a is MusicFreeAdapter => a !== null)
    },

    /**
     * Export plugin as JSON (for backup / sharing).
     */
    exportPlugin(hash: string): string | null {
      const plugin = this.plugins.find(p => p.hash === hash)
      if (!plugin) return null
      return JSON.stringify({
        platform: plugin.platform,
        version: plugin.version,
        code: plugin.code,
      }, null, 2)
    },

    /**
     * Import plugin from exported JSON.
     */
    async importPlugin(json: string): Promise<StoredPlugin | null> {
      try {
        const data = JSON.parse(json)
        if (!data.code || !data.platform) return null
        return await this.installPlugin(data.code, `imported:${data.platform}`)
      } catch {
        return null
      }
    },
  },

  persist: {
    key: 'zplayer-music-plugins',
    storage: localStorage,
  },
})
