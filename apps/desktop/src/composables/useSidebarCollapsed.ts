import { ref } from 'vue'

// 侧栏收起态：模块级单例 + localStorage 持久化（纯端内偏好，不走跨端同步）
const STORAGE_KEY = 'zplayer:sidebar-collapsed'

function readInitial(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

const collapsed = ref(readInitial())

export function useSidebarCollapsed() {
  function toggle() {
    collapsed.value = !collapsed.value
    try {
      localStorage.setItem(STORAGE_KEY, collapsed.value ? '1' : '0')
    } catch {
      // 存储失败只影响下次启动的初始态，不影响本次切换
    }
  }
  return { collapsed, toggle }
}
