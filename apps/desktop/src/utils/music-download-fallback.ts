/**
 * 下载场景的跨源取地址入口。实现已收编 shared tryCrossSource（2026-10 C9，
 * 原竞速漂移副本删除）——保留本模块只为维持 music-download.ts 动态 import 的
 * 懒加载 chunk 边界（启动性能批次先例），不要再往这里加逻辑。
 */
export { tryCrossSource as tryCrossSourceForDownload } from '@zplayer/shared/music'
