/**
 * 规则漫画源 Store
 *
 * 管理 JSON 规则漫画源：内置 + 用户导入（与 novel-source 对齐）。
 * 持久化到 localStorage；自定义规则由 comic factory 的 syncCustomRuleAdapters()
 * 在每次注册表访问时同步注册/注销，对增删无需重启。
 *
 * 另管理「内置硬编码漫画适配器开关」（copymanga / rela 镜像，非 JSON 规则）：
 * 空壳模式（__INCLUDE_DEFAULT_SOURCES__=false）下由聚合插件 comicBuiltins 写入
 * enabledBuiltinKeys，factory 按 key 注册对应适配器。
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { ComicSourceRule } from '../adapters/rule-types'
import { builtInRules } from '../adapters/rules'

/** 构建期开关：VITE_DEFAULT_SOURCES=false 时内置规则不注入（App 空壳，由聚合插件导入）。 */
const BUILTIN_RULES: ComicSourceRule[] = __INCLUDE_DEFAULT_SOURCES__ ? builtInRules : []

export const useComicSourceStore = defineStore('comic-source', () => {
  /** 用户自定义规则（持久化） */
  const customRules = ref<ComicSourceRule[]>([])

  /** 用户启用的内置硬编码漫画适配器 key（copymanga / rela1~3，持久化） */
  const enabledBuiltinKeys = ref<string[]>([])

  /** 所有规则 = 内置 + 用户自定义 */
  const allRules = computed<ComicSourceRule[]>(() => [
    ...BUILTIN_RULES,
    ...customRules.value,
  ])

  /** 规则总数 */
  const ruleCount = computed(() => allRules.value.length)

  /**
   * 导入规则（JSON 字符串 → 解析 → 合并）
   *
   * LWW（Last-Write-Wins）：同 origin 已存在时，按 updatedAt 决定是否整体替换；
   * 无 updatedAt 的导入以当前时间戳写入，但内容未变化时保持原时间戳并跳过，
   * 避免重复导入持续刷新时间戳、误统计为新增。
   */
  function importRules(json: string): number {
    const parsed = JSON.parse(json)
    const rules: ComicSourceRule[] = Array.isArray(parsed) ? parsed : [parsed]
    let written = 0
    for (const rule of rules) {
      if (!rule.name || !rule.origin) continue
      if (BUILTIN_RULES.some(r => r.origin === rule.origin)) continue
      const incomingAt = rule.updatedAt || Date.now()
      const idx = customRules.value.findIndex(r => r.origin === rule.origin)
      if (idx > -1) {
        const existingAt = customRules.value[idx].updatedAt || 0
        if (incomingAt < existingAt) continue
        const existing = { ...customRules.value[idx] }
        delete existing.updatedAt
        const incoming = { ...rule }
        delete incoming.updatedAt
        if (JSON.stringify(existing) === JSON.stringify(incoming)) continue
        customRules.value[idx] = { ...rule, updatedAt: incomingAt }
        written++
        continue
      }
      customRules.value.push({ ...rule, updatedAt: incomingAt })
      written++
    }
    return written
  }

  /** 启用内置硬编码漫画适配器（幂等） */
  function enableBuiltinKey(key: string) {
    if (!enabledBuiltinKeys.value.includes(key)) enabledBuiltinKeys.value.push(key)
  }

  /** 停用内置硬编码漫画适配器 */
  function removeBuiltinKey(key: string) {
    const idx = enabledBuiltinKeys.value.indexOf(key)
    if (idx > -1) enabledBuiltinKeys.value.splice(idx, 1)
  }

  /** 清理 enabledBuiltinKeys 中不在 validKeys 内的历史遗留 key，返回清理数量。 */
  function pruneBuiltinKeys(validKeys: string[]): number {
    const valid = new Set(validKeys)
    const before = enabledBuiltinKeys.value.length
    enabledBuiltinKeys.value = enabledBuiltinKeys.value.filter(k => valid.has(k))
    return before - enabledBuiltinKeys.value.length
  }

  /** 内置硬编码漫画适配器是否已启用 */
  function hasBuiltinKey(key: string): boolean {
    return enabledBuiltinKeys.value.includes(key)
  }

  /** 删除用户自定义规则 */
  function removeRule(origin: string) {
    const idx = customRules.value.findIndex(r => r.origin === origin)
    if (idx > -1) customRules.value.splice(idx, 1)
  }

  /** 导出用户自定义规则 */
  function exportRules(): string {
    return JSON.stringify(customRules.value, null, 2)
  }

  /** 清空全部用户自定义规则 */
  function clearCustomRules() {
    customRules.value.splice(0)
  }

  return {
    customRules,
    enabledBuiltinKeys,
    allRules,
    ruleCount,
    importRules,
    enableBuiltinKey,
    removeBuiltinKey,
    pruneBuiltinKeys,
    hasBuiltinKey,
    removeRule,
    exportRules,
    clearCustomRules,
  }
}, {
  persist: true,
})
