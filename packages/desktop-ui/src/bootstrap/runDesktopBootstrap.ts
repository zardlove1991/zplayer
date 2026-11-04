/** 启动协调器：平台注入必须早于任何 store/adapter 的平台调用（顺序红线）。
 *  独立小模块便于测试——不拖入 createDesktopApp 的完整模块图（uno.css 等虚拟模块）。 */
export function runDesktopBootstrap(steps: { setPlatform: () => void, setHttp: () => void, setStorage: () => void }): void {
  steps.setPlatform()
  steps.setHttp()
  steps.setStorage()
}
