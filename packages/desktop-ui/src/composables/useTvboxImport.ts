// TVBox 导入页状态层（OD tvbox-import.html 设计稿还原）：表单 / 添加 / 多仓 /
// 同步 / 删除清理确认 / 复制。业务编排原样承接旧 TvboxSettings.vue 内联逻辑
// （drpy 网关按需拉起、同 URL 幂等重同步、删除隐含清源），UI 下放到
// components/settings/tvbox/* 展示组件。
import { computed, reactive, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { fetchTvboxConfig, parseTvboxConfig, useTvboxConfig, useTvboxStore } from '@zplayer/shared/tvbox'
import type { TvboxMultiRepoEntry, TvboxSubscription } from '@zplayer/shared/tvbox'
import { getDesktopPlatform } from '@/platform/current'

export interface TvboxConfirmState {
  mode: 'remove' | 'cleanup'
  sub: TvboxSubscription
}

export function useTvboxImport() {
  const message = useMessage()
  const tvboxStore = useTvboxStore()
  const { syncSubscription, cleanupSubscription, countSubscriptionSources } = useTvboxConfig()

  // === 添加表单 ===
  const form = reactive({ url: '', name: '' })
  const adding = ref(false)
  const error = ref('')
  const multiEntries = ref<TvboxMultiRepoEntry[] | null>(null)

  // === 同步状态 ===
  const syncingIds = ref<string[]>([])
  const syncAllBusy = ref(false)

  // === 删除 / 清理确认 ===
  const confirm = ref<TvboxConfirmState | null>(null)
  const confirmCounts = computed(() =>
    confirm.value ? countSubscriptionSources(confirm.value.sub) : { sites: 0, lives: 0 },
  )

  function resetForm() {
    form.url = ''
    form.name = ''
    error.value = ''
    multiEntries.value = null
  }

  function validateUrl(raw: string): string {
    if (!raw) return '请先粘贴或输入配置地址'
    let parsed: URL
    try {
      parsed = new URL(raw)
    }
    catch {
      return '地址格式无效，请检查后重试'
    }
    if (!/https?:/.test(parsed.protocol)) return '配置地址需以 http:// 或 https:// 开头'
    return ''
  }

  async function submit() {
    const url = form.url.trim()
    if (adding.value) return
    error.value = validateUrl(url)
    if (error.value) return

    // 重复 URL：启用中的直接重同步拉最新配置（重导入=更新语义，对齐 Marco
    // ConfigLibrary.remember；store 层 addSubscription 同 URL 幂等双保险）；
    // 已停用的尊重停用意图，只提示不静默复活。
    const existing = tvboxStore.subscriptions.find(s => s.url === url)
    if (existing) {
      if (!existing.enabled) {
        message.warning(`该地址已存在；启用「${existing.name}」后可重新同步`)
        return
      }
      message.warning(`该地址已存在，已重新同步「${existing.name}」`)
      await runSync(existing)
      return
    }

    adding.value = true
    multiEntries.value = null
    try {
      const text = await fetchTvboxConfig(url)
      const parsed = parseTvboxConfig(text, url)
      if (parsed.kind === 'multi') {
        multiEntries.value = parsed.entries
        return
      }
      const sub = tvboxStore.addSubscription({ name: form.name, url })
      resetForm()
      message.success(`已添加「${sub.name}」，开始首次同步`)
      await runSync(sub)
    }
    catch (err) {
      error.value = err instanceof Error ? err.message : '添加失败'
    }
    finally {
      adding.value = false
    }
  }

  function addMulti(urls: string[]) {
    const already = new Set(tvboxStore.subscriptions.map(s => s.url))
    const entries = (multiEntries.value ?? []).filter(e => urls.includes(e.url) && !already.has(e.url))
    if (!entries.length) {
      message.info('所选子配置均已添加')
      return
    }
    for (const e of entries) {
      tvboxStore.addSubscription({ name: e.name ?? '', url: e.url })
    }
    resetForm()
    message.success(`已添加 ${entries.length} 个子配置，可逐个点「同步」拉取源`)
  }

  function cancelMulti() {
    multiEntries.value = null
  }

  /** 同步单个订阅；silent 时不发完成 toast（同步全部用）。返回是否成功。 */
  async function runSync(sub: TvboxSubscription, silent = false): Promise<boolean> {
    if (!sub.enabled || syncingIds.value.includes(sub.id)) return false
    syncingIds.value = [...syncingIds.value, sub.id]
    try {
      // drpy 客户端引擎源需要本地引擎网关（M3）：同步前按需拉起，失败不阻塞其他源导入
      let drpyGatewayUrl = ''
      try {
        const res = await getDesktopPlatform().legacy.invoke<{ ok?: boolean, url?: string, token?: string }>('zplayer:drpy:ensure')
        if (res?.ok && res.url && res.token) drpyGatewayUrl = `${res.url}/drpy?drpy_token=${res.token}`
      }
      catch { /* 网关不可用时 drpy 源按「未就绪」跳过 */ }
      const r = await syncSubscription(sub, { drpyGatewayUrl })
      if (!silent) message.success(`「${sub.name}」同步完成 · 点播 +${r.sitesAdded} / 直播 +${r.livesAdded}`)
      return true
    }
    catch (err) {
      message.error(`同步失败：${err instanceof Error ? err.message : '未知错误'}`)
      return false
    }
    finally {
      syncingIds.value = syncingIds.value.filter(id => id !== sub.id)
    }
  }

  /** 同步全部已启用订阅（串行，与 useTvboxAutoSync 的到期静默串行同口径） */
  async function syncAll() {
    if (syncAllBusy.value) return
    const targets = tvboxStore.subscriptions.filter(s => s.enabled && !syncingIds.value.includes(s.id))
    if (!targets.length) {
      message.info('没有可同步的已启用订阅')
      return
    }
    syncAllBusy.value = true
    let ok = 0
    for (const s of targets) {
      if (await runSync(s, true)) ok++
    }
    syncAllBusy.value = false
    const fail = targets.length - ok
    if (fail) message.warning(`已同步 ${ok} 个订阅，${fail} 个失败`)
    else message.success(`已同步 ${ok} 个订阅`)
  }

  const canSyncAll = computed(() =>
    !syncAllBusy.value && tvboxStore.subscriptions.some(s => s.enabled && !syncingIds.value.includes(s.id)),
  )

  // === 删除 / 清理（弹窗确认替代旧两步 arm 按钮） ===
  function requestRemove(sub: TvboxSubscription) {
    confirm.value = { mode: 'remove', sub }
  }

  function requestCleanup(sub: TvboxSubscription) {
    confirm.value = { mode: 'cleanup', sub }
  }

  function cancelConfirm() {
    confirm.value = null
  }

  /** 删除隐含清源——源 id 命名空间归订阅所有，行没了清源入口就没了，
   *  不先清的话导入的几百个死源会永久孤儿化 */
  function confirmAction() {
    const c = confirm.value
    confirm.value = null
    if (!c) return
    const cleaned = cleanupSubscription(c.sub)
    if (c.mode === 'remove') {
      tvboxStore.removeSubscription(c.sub.id)
      message.success(`已删除「${c.sub.name}」，清理 ${cleaned.sites} 个点播源、${cleaned.lives} 个直播源`)
    }
    else {
      message.success(`已清理「${c.sub.name}」导入的源`)
    }
  }

  function updateSub(id: string, patch: Partial<Omit<TvboxSubscription, 'id' | 'lastResult' | 'lastSyncAt'>>) {
    tvboxStore.updateSubscription(id, patch)
  }

  async function copyUrl(url: string) {
    let ok = false
    try {
      await navigator.clipboard.writeText(url)
      ok = true
    }
    catch {
      const ta = document.createElement('textarea')
      ta.value = url
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      try { ok = document.execCommand('copy') }
      catch { /* 两条路都失败时提示手动复制 */ }
      ta.remove()
    }
    if (ok) message.success('配置地址已复制')
    else message.warning('复制失败，请手动选择地址')
  }

  return {
    tvboxStore,
    form,
    adding,
    error,
    multiEntries,
    syncingIds,
    syncAllBusy,
    canSyncAll,
    confirm,
    confirmCounts,
    submit,
    addMulti,
    cancelMulti,
    resetForm,
    runSync,
    syncAll,
    requestRemove,
    requestCleanup,
    cancelConfirm,
    confirmAction,
    updateSub,
    copyUrl,
  }
}