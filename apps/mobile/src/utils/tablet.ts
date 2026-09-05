/**
 * 平板/宽屏适配 —— rpx 缩放封顶 + 内容铺满 + 网格自适应。
 *
 * pages.config.ts globalStyle 把 rpx 计算封顶在 SHELL_MAX_DEVICE_WIDTH（480）：
 * 设备宽度 ≤ 480 按真实宽度算（手机行为完全不变），> 480 一律按 480 基准渲染 ——
 * 控件（按钮/字号/悬浮球）不随屏幕放大。
 * 内容区则放开铺满全宽：列表网格用 `repeat(auto-fill, minmax(200rpx, 1fr))`
 * 让列数随宽度自动增加，**禁止写死 repeat(3, 1fr)**（平板上会变巨型海报）。
 *
 * JS 侧 rpx 换算一律走这里，禁止再用 `xx * windowWidth / 750` 手算 ——
 * 平板上 windowWidth 是全屏宽而 CSS rpx 按 480 基准渲染，直算必然和视觉不一致。
 *
 * 两处数值必须一致（改封顶宽度时同步）：
 *   pages.config.ts globalStyle.rpxCalcMaxDeviceWidth / rpxCalcBaseDeviceWidth
 *   本文件 SHELL_MAX_DEVICE_WIDTH
 *   App.vue :root --app-shell-max（阅读器/弹层等仍限宽的元素用）
 */

/** rpx 计算封顶宽度（px） */
export const SHELL_MAX_DEVICE_WIDTH = 480

function deviceWidth(): number {
  try {
    const sys = uni.getSystemInfoSync()
    return sys.windowWidth || sys.screenWidth || 375
  }
  catch {
    return 375
  }
}

/** rpx → px：按封顶规则换算，与页面 CSS 的 rpx 实际渲染值一致 */
export function rpx2px(rpx: number): number {
  const w = deviceWidth()
  const base = w > SHELL_MAX_DEVICE_WIDTH ? SHELL_MAX_DEVICE_WIDTH : w
  return (rpx / 750) * base
}

/** 封顶基准下的"满屏宽"（即 ≤480 设备的真实屏幕宽）。仍保持限宽的页面（小说阅读器）用它做分页宽度 */
export function getShellWidth(): number {
  return rpx2px(750)
}

/** 限宽元素（.app-shell-fixed，如小说阅读器）在视口中的左偏移，居中手势分区/边界计算用；手机恒为 0 */
export function getShellLeft(): number {
  return Math.max(0, (deviceWidth() - getShellWidth()) / 2)
}
