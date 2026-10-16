/**
 * 兼容垫片：并发原语唯一事实源已晋升至 core/concurrency（批次 E——video/comic/
 * video-cache/torrent 等跨域消费方不应从 novel 域路径 import）。此处保留 re-export，
 * novel 域三个既有 import 方（useNovelRanking / useNovelCategory / rule-based）零改动。
 */
export { parallelWithLimit, createSingleFlight, createRateLimiter } from '../../core/concurrency'
