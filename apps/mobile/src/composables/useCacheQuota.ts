import { useVideoCacheStore } from '@zplayer/shared/video-cache'
import { formatBytes, formatStorageBytes } from '@/utils/cache'

/**
 * 配额 composable —— 把「缓存占用量 / 磁盘容量 / 警告色调」的计算集中到此（deep module）。
 *
 * 页面（QuotaBar）只消费这里算好的 label / percent / tone，不再各自重复计算。
 * 磁盘探测 IO 仍在 store.refreshDiskInfo（内部委托 utils.readDiskInfo），这里只暴露刷新入口。
 */
export function useCacheQuota() {
  const store = useVideoCacheStore()

  const totalLabel = computed(() => formatBytes(store.totalBytes || 0))
  /** 磁盘总量 / 剩余:走 GB/MB/KB 自适应(手机存储常见 100+ GB),formatBytes 仅到 MB 不够用。 */
  const diskTotalLabel = computed(() =>
    store.diskTotalBytes > 0 ? formatStorageBytes(store.diskTotalBytes) : '—',
  )
  const diskFreeLabel = computed(() =>
    store.diskFreeBytes > 0 ? formatStorageBytes(store.diskFreeBytes) : '—',
  )
  const totalEpCount = computed(() => Object.keys(store.entries).length)

  /** 缓存占手机存储总量的百分比（拿不到磁盘容量时为 0）。 */
  const percent = computed(() => {
    const cap = store.diskTotalBytes
    if (!cap) return 0
    return Math.min(100, Math.round((store.totalBytes / cap) * 100))
  })

  /** 配额色调：磁盘严重不足 → danger；占比 ≥90% → danger；≥70% → warn；其余 normal。 */
  const tone = computed(() => {
    if (store.diskLowWarning) return 'danger'
    if (percent.value >= 90) return 'danger'
    if (percent.value >= 70) return 'warn'
    return 'normal'
  })

  /** wd-progress 颜色：normal 留空走默认（跟随 --wot-color-theme = accent）。 */
  const progressColor = computed(() => {
    if (tone.value === 'danger') return '#ef4444'
    if (tone.value === 'warn') return '#f59e0b'
    return ''
  })

  /** 刷新磁盘容量（store.refreshDiskInfo 自身 5 分钟去重）。 */
  async function refreshDiskInfo(): Promise<void> {
    await store.refreshDiskInfo()
  }

  return {
    totalLabel,
    diskTotalLabel,
    diskFreeLabel,
    totalEpCount,
    percent,
    tone,
    progressColor,
    diskLowWarning: computed(() => store.diskLowWarning),
    refreshDiskInfo,
  }
}
