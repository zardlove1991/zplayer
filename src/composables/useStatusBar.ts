const _statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

export function useStatusBar() {
  return { statusBarHeight: _statusBarHeight }
}
