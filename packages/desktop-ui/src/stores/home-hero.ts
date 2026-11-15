// 首页 Hero 轮播配置（desktop 专属，2026-11-15）。
// 数据面 = 豆瓣分类接口（fetchDoubanSubjects，10min TTL 缓存），配置面 = home-hero store：
// enabled 总开关 + combos（type × tag 组合列表，按 canonical 顺序轮转）。
// **刻意不进 SYNC_DOMAINS**：同 video-discover 先例，浏览偏好设备本地，同步价值低。
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { DISCOVER_DOUBAN_TAGS } from '@zplayer/shared/video'
import type { DiscoverDoubanType } from '@zplayer/shared/video'

/** Hero 轮播组合：豆瓣分类 type × tag。 */
export interface HomeHeroCombo {
  type: DiscoverDoubanType
  tag: string
}

/** 轮转顺序的 canonical 排序键：电影组在前，tag 按 DISCOVER_DOUBAN_TAGS 声明序。 */
const TYPE_ORDER: Record<DiscoverDoubanType, number> = { movie: 0, tv: 1 }

/**
 * 持久化 combos 的防御性归一（store 写入与 Hero 读取两侧共用）：
 * 非法 type/tag 丢弃、去重，并重排回 canonical 顺序——tag 清单若将来收缩，
 * 旧持久化数据不会把 Hero 拽进「组合全非法 → 恒隐藏」的死态。
 */
export function normalizeHeroCombos(raw: unknown): HomeHeroCombo[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: HomeHeroCombo[] = []
  for (const candidate of raw) {
    const combo = candidate as Partial<HomeHeroCombo> | null | undefined
    const validTags = combo ? DISCOVER_DOUBAN_TAGS[combo.type as DiscoverDoubanType] : undefined
    if (!combo || typeof combo.tag !== 'string' || !validTags?.includes(combo.tag)) continue
    const key = `${combo.type}|${combo.tag}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ type: combo.type as DiscoverDoubanType, tag: combo.tag })
  }
  return out.sort((a, b) =>
    TYPE_ORDER[a.type] - TYPE_ORDER[b.type]
    || DISCOVER_DOUBAN_TAGS[a.type].indexOf(a.tag) - DISCOVER_DOUBAN_TAGS[b.type].indexOf(b.tag),
  )
}

export const useHomeHeroStore = defineStore('home-hero', () => {
  /** 首页是否显示 Hero 轮播（关掉后首页不渲染该区块）。 */
  const enabled = ref(true)
  /** 轮播组合清单；默认「电影热门 + 剧集热门」两组合轮转。 */
  const combos = ref<HomeHeroCombo[]>(normalizeHeroCombos([
    { type: 'movie', tag: '热门' },
    { type: 'tv', tag: '热门' },
  ]))

  return {
    enabled,
    combos,
  }
}, {
  // persist 选项由 pinia-plugin-persistedstate 运行时消费；paths 写法同 cache-policy
  // store 先例（desktop tsconfig 已引入 module augmentation，类型合法）。
  persist: {
    paths: ['enabled', 'combos'],
  },
})
