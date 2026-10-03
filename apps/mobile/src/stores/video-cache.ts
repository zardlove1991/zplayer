// C11 收编：video-cache store 定义迁 @zplayer/shared/video-cache（以 mobile 版为基座，
// readDiskInfo 走平台注入）。本文件保留为转发 shim，store 消费方 import 路径不变；
// commit 3 删净时把消费方改直连后删除本文件。
export * from '@zplayer/shared/video-cache'
