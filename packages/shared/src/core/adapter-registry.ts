// adapter-registry —— 内置适配器按启用状态 diff 启停的共享骨架（C15 收编）。
// comic/music 两个 factory 的 syncBuiltinAdapters 曾是逐字相同的复制粘贴：
//   注销已停用（或不再内置）的 → 注册新启用的（幂等，已存在的 key 不覆盖，避免与规则/插件源冲突）。
// 各 factory 的差异点（启用状态存哪个 store、adapter 如何构造、Pinia 未就绪的降级）
// 留在调用方，本骨架只收编 diff 启停本体。audio 的 enable/prune 直调模式语义不同，不硬塞。

export function syncBuiltinAdapters(params: {
  /** 模块的 adapter 注册表（key → adapter） */
  adapters: Map<string, any>
  /** 当前已注册的内置 key 集合（模块级状态，骨架就地增删） */
  builtinKeys: Set<string>
  /** store 读出的启用 key 列表 */
  enabledKeys: string[]
  /** 构造内置 adapter；返回 null/undefined 表示该 key 不可用，跳过 */
  createBuiltinAdapter: (key: string) => unknown | null | undefined
}): void {
  const enabled = new Set(params.enabledKeys)

  // 注销已停用（或不再内置）的适配器
  for (const key of params.builtinKeys) {
    if (!enabled.has(key)) {
      params.adapters.delete(key)
      params.builtinKeys.delete(key)
    }
  }

  // 注册新启用（幂等；已存在的 key 不覆盖，避免与规则/插件源冲突）
  for (const key of enabled) {
    if (params.builtinKeys.has(key) || params.adapters.has(key)) continue
    const adapter = params.createBuiltinAdapter(key)
    if (adapter) {
      params.adapters.set(key, adapter)
      params.builtinKeys.add(key)
    }
  }
}
