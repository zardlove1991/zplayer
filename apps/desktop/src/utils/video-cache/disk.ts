/**
 * 磁盘容量探测 —— 桌面端委托主进程 IPC（Node statfs）。
 */
import { readDiskInfoIpc } from './fs'

export async function readDiskInfo(): Promise<{ total: number; free: number }> {
  try {
    return await readDiskInfoIpc()
  }
  catch {
    return { total: 0, free: 0 }
  }
}
