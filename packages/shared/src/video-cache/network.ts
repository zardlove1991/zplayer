/**
 * 网络类型判断 + 获取（C11 收编）。
 * scope A（下载前检查）和 scope B（下载中切换）共用，避免逻辑重复。
 *
 * isMetered/isNonMetered 两端逐字相同（纯函数）；getCurrentNetworkType 平台差异
 * 走 networkIo 注入（desktop 恒 'wifi' 不计费流量 / mobile uni.getNetworkType
 * 失败兜底 'unknown' 保守按计费处理）。
 */
import { getVideoCachePlatform } from './platform'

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
 * 获取当前网络类型（平台差异在 adapter）。
 * mobile 失败兜底 'unknown'（保守，让 scope A/B 按移动网络处理）。
 */
export async function getCurrentNetworkType(): Promise<string> {
  return getVideoCachePlatform().networkIo.getCurrentNetworkType()
}
