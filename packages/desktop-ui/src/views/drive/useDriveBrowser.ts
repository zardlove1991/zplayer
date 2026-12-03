// 网盘目录浏览：目录栈 + 加载状态与错误。视图层只管渲染，逻辑在这里可单测。
// 只看当前目录一层（不分页滚动）；网盘目录动辄上千项的先按 pageSize 截断。
import { computed, ref } from 'vue'
import type { DriveAccount, DriveEntry, DriveProvider } from '@zplayer/shared/drive'

export interface DrivePathNode {
  fileId: string
  name: string
}

export function useDriveBrowser(options: {
  provider: DriveProvider
  /** 当前账号；未选账号时返回 null（错误文案由这里统一给） */
  account: () => DriveAccount | null
  pageSize?: number
}) {
  const entries = ref<DriveEntry[]>([])
  const stack = ref<DrivePathNode[]>([{ fileId: '0', name: '根目录' }])
  const loading = ref(false)
  const error = ref('')

  const pathLabel = computed(() => stack.value.map(node => node.name).join(' / '))

  async function load(): Promise<void> {
    const account = options.account()
    if (!account) {
      error.value = '请先添加网盘账号'
      entries.value = []
      return
    }
    loading.value = true
    error.value = ''
    try {
      const top = stack.value[stack.value.length - 1]
      const result = await options.provider.list(account, top.fileId, {
        page: 1,
        pageSize: options.pageSize ?? 100,
      })
      entries.value = result.entries
    }
    catch (err) {
      error.value = err instanceof Error ? err.message : '目录读取失败'
      entries.value = []
    }
    finally {
      loading.value = false
    }
  }

  async function enter(entry: DriveEntry): Promise<void> {
    if (entry.type !== 'folder') return
    stack.value.push({ fileId: entry.fileId, name: entry.name })
    await load()
  }

  async function up(): Promise<void> {
    if (stack.value.length <= 1) return
    stack.value.pop()
    await load()
  }

  return { entries, stack, pathLabel, loading, error, load, enter, up }
}