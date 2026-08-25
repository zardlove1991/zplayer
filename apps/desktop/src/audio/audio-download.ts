import type { AudioEpisode } from '@zplayer/shared/audio'

/**
 * P0 占位：返回本地 file:// 路径（命中已下载），未命中返回 null。
 *
 * P1 实现下载队列后，这里查 download-store 找到匹配的 entry，调 toFileUrl(localPath)。
 * 现在所有 episode 都没有本地缓存，统一返回 null 让 player 走远程流。
 */
export function getLocalPlayUrl(_episode: AudioEpisode): string | null {
  return null
}
