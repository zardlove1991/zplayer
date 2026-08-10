/**
 * 规则漫画源 Store
 *
 * 管理 JSON 规则漫画源：内置 + 用户导入（与 novel-source 对齐）。
 * 持久化到 localStorage；自定义规则由 comic factory 的 syncCustomRuleAdapters()
 * 在每次注册表访问时同步注册/注销，导入/删除无需重启。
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

  /** 删除用户自定义规则 */
  function removeRule(origin: string) {
    const idx = customRules.value.findIndex(r => r.origin === origin)
    if (idx > -1) customRules.value.splice(idx, 1)
  }

  /** 导出用户自定义规则 */
  function exportRules(): string {
    return JSON.stringify(customRules.value, null, 2)
  }

  /** 清除全部用户自定义规则 */
  function clearCustomRules() {
    customRules.value.splice(0)
  }

  return {
    customRules,
    allRules,
    ruleCount,
    importRules,
    removeRule,
    exportRules,
    clearCustomRules,
  }
}, {
  persist: true,
})
