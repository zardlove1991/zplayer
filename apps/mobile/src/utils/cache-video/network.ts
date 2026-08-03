/**
 * 网络类型判断 + uni.getNetworkType 封装。
 * scope A（下载前检查）和 scope B（下载中切换）共用，避免逻辑重复。
 */

/** 非计费网络类型（不触发流量保护）：wifi + ethernet（有线，平板/盒子插网线）。 */
export function isNonMetered(networkType: string): boolean {
  return networkType === 'wifi' || networkType === 'ethernet'
}

/**
 * 计费网络类型（触发流量保护）。
 * unknown 也算计费（保守：不知道就保护）。
 * none 不算（无网络时下载本就失败，pause 制造混乱无意义）。
 */
export function isMetered(networkType: string): boolean {
  return !isNonMetered(networkType) && networkType !== 'none'
}

/**
 * 获取当前网络类型（uni.getNetworkType 的 Promise 封装）。
 * 失败兜底 'unknown'（保守，让 scope A/B 按移动网络处理）。
 *
 * 注：uni 在 APP/H5 运行时存在，vitest 单测不 import 此函数（只测纯函数）。
 */
export function getCurrentNetworkType(): Promise<string> {
  return new Promise((resolve) => {
    uni.getNetworkType({
      // @ts-expect-error uni-app 类型在测试环境缺失
      success: (res: { networkType: string }) => resolve(res.networkType || 'unknown'),
      fail: () => resolve('unknown'),
    })
  })
}
