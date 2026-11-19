// TVBox/LunaTV 订阅自动同步调度（2026-11-20 LunaTV 配置支持批次）。桌面专属挂载
// （App.vue onMounted 一行启动）；mobile/TV 无此订阅面，天然不跑。
// 调度策略：启动 20s 后先跑一轮（避开启动网络高峰）+ 每 10min tick（后台跳过，
// 前台恢复由 visibilitychange 补跑）；到期订阅静默串行同步——成功不打扰（结果落
// tvbox store 的 lastResult，源管理页可见）、失败退避 30min 不记 lastSyncAt（下个
// 到期窗重试）、全程零 toast。drpy 网关刻意不拉起（启动期不起本地服务）：drpy 源
// 按「未就绪」跳过标注，手动同步（TvboxSettings）才拉网关补齐。
import { ref } from 'vue'
import { useTvboxConfig, useTvboxStore } from '@zplayer/shared/tvbox'
import type { TvboxSubscription } from '@zplayer/shared/tvbox'

const TICK_INTERVAL_MS = 10 * 60 * 1000
const STARTUP_DELAY_MS = 20_000
const FAILURE_BACKOFF_MS = 30 * 60 * 1000
/** 与 store 添加订阅默认值一致（12h） */
const DEFAULT_INTERVAL_MIN = 720

export function useTvboxAutoSync() {
  const running = ref(false)
  let timer: ReturnType<typeof setInterval> | null = null
  const failureAt = new Map<string, number>()

  function isDue(sub: TvboxSubscription): boolean {
    if (!sub.enabled || !sub.autoSync) return false
    if (!sub.lastSyncAt) return true
    const intervalMin = sub.autoSyncIntervalMinutes ?? DEFAULT_INTERVAL_MIN
    if (Date.now() - sub.lastSyncAt < intervalMin * 60_000) return false
    const failAt = failureAt.get(sub.id)
    if (failAt && Date.now() - failAt < FAILURE_BACKOFF_MS) return false
    return true
  }

  async function runDueSyncs(): Promise<void> {
    if (running.value) return
    running.value = true
    try {
      const store = useTvboxStore()
      const { syncSubscription } = useTvboxConfig()
      const due = store.subscriptions.filter(isDue)
      // 串行：订阅数少（个位数）且避免并发拉爆同域配置仓库
      for (const sub of due) {
        try {
          await syncSubscription(sub)
        } catch {
          failureAt.set(sub.id, Date.now())
        }
      }
    }
    finally {
      running.value = false
    }
  }

  function start(): void {
    if (timer) return
    window.setTimeout(() => { void runDueSyncs() }, STARTUP_DELAY_MS)
    timer = setInterval(() => {
      if (!document.hidden) void runDueSyncs()
    }, TICK_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisibility)
  }

  function stop(): void {
    if (timer) { clearInterval(timer); timer = null }
    document.removeEventListener('visibilitychange', onVisibility)
  }

  function onVisibility(): void {
    if (!document.hidden) void runDueSyncs()
  }

  return { start, stop, running }
}
