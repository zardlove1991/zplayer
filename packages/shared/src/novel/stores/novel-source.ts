/**
 * 规则书源 Store
 *
 * 管理 JSON 规则书源：内置 + 用户导入。
 * 持久化到 localStorage。
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { NovelSourceRule } from '../adapters/rule-types'
import { builtInRules } from '../adapters/rules'

/** 构建期开关：VITE_DEFAULT_SOURCES=false 时内置规则不注入（App 空壳，由聚合插件导入）。 */
const BUILTIN_RULES: NovelSourceRule[] = __INCLUDE_DEFAULT_SOURCES__ ? builtInRules : []

export const useNovelSourceStore = defineStore('novel-source', () => {
  /** 用户自定义规则（持久化） */
  const customRules = ref<NovelSourceRule[]>([])

  /** 当前选中书源 key（榜单/分类用；空串 = 自动按序竞速） */
  const currentSourceKey = ref('')

  /** 设置当前书源 */
  function setCurrentSourceKey(key: string) {
    currentSourceKey.value = key
  }

  /** 所有规则 = 内置 + 用户自定义 */
  const allRules = computed<NovelSourceRule[]>(() => [
    ...BUILTIN_RULES,
    ...customRules.value,
  ])

  /** 规则总数 */
  const ruleCount = computed(() => allRules.value.length)

  /**
   * 导入规则（JSON 字符串 → 解析 → 合并）
   *
   * LWW（Last-Write-Wins）：同 origin 已存在时，若导入规则的 updatedAt
   * 不早于现有规则则整体替换（保留 name/origin，新增字段如 rank/category
   * 立即生效），返回实际写入条数（新增 + 内容变化的更新）。
   * 无 updatedAt 的重复导入内容未变化时保持原时间戳并跳过，避免每次
   * 重新导入都把规则标记为「刚刚修改」、误统计为新增。
   */
  function importRules(json: string): number {
    const parsed = JSON.parse(json)
    const rules: NovelSourceRule[] = Array.isArray(parsed) ? parsed : [parsed]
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
    currentSourceKey,
    setCurrentSourceKey,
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
