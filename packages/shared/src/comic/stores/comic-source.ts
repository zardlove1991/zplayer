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

  /** 导入规则（JSON 字符串 → 解析 → 合并） */
  function importRules(json: string): number {
    const parsed = JSON.parse(json)
    const rules: ComicSourceRule[] = Array.isArray(parsed) ? parsed : [parsed]
    let added = 0
    for (const rule of rules) {
      if (!rule.name || !rule.origin) continue
      if (customRules.value.some(r => r.origin === rule.origin)) continue
      if (BUILTIN_RULES.some(r => r.origin === rule.origin)) continue
      customRules.value.push({ ...rule, updatedAt: rule.updatedAt || Date.now() })
      added++
    }
    return added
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
    hasBuiltinKey,
    removeRule,
    exportRules,
    clearCustomRules,
  }
}, {
  persist: true,
})
