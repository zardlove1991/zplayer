<!-- 首页 section（2026-11-15）：Hero 轮播配置。
     配置面 = home-hero store（desktop 专属）；数据面 = shared 豆瓣分类 client（10min TTL）。
     Hero 组件只负责展示，组合增删一律走本面板（AGENTS：勿回填 Settings.vue）。 -->
<script setup lang="ts">
import { NSwitch } from 'naive-ui'
import { DISCOVER_DOUBAN_TAGS } from '@zplayer/shared/video'
import type { DiscoverDoubanType } from '@zplayer/shared/video'
import { useHomeHeroStore, normalizeHeroCombos } from '@/stores/home-hero'

defineOptions({ name: 'SettingsHome' })

const heroStore = useHomeHeroStore()

const TYPE_LABELS: Record<DiscoverDoubanType, string> = { movie: '电影', tv: '剧集' }
const TYPE_KEYS = Object.keys(DISCOVER_DOUBAN_TAGS) as DiscoverDoubanType[]

function isOn(type: DiscoverDoubanType, tag: string): boolean {
  return heroStore.combos.some(c => c.type === type && c.tag === tag)
}

/** 增删一个组合；写入前归一（canonical 顺序 + 去重 + 非法过滤），轮转顺序与展示顺序一致。 */
function toggle(type: DiscoverDoubanType, tag: string) {
  const next = isOn(type, tag)
    ? heroStore.combos.filter(c => !(c.type === type && c.tag === tag))
    : [...heroStore.combos, { type, tag }]
  heroStore.combos = normalizeHeroCombos(next)
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">首页</h2>

    <section class="setting-section">
      <h3 class="section-title">轮播</h3>
      <div class="set-row">
        <span class="set-text">显示首页轮播</span>
        <n-switch :value="heroStore.enabled" @update:value="(v: boolean) => heroStore.enabled = v" />
      </div>
      <div class="set-hint">
        关闭后首页顶部不再显示豆瓣推荐轮播（Hero），其余内容不受影响。
        偏好只影响本设备，不参与云同步。
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">轮播内容</h3>
      <div v-for="typeKey in TYPE_KEYS" :key="typeKey" class="combo-group">
        <span class="combo-label">{{ TYPE_LABELS[typeKey] }}</span>
        <div class="combo-chips">
          <button
            v-for="tag in DISCOVER_DOUBAN_TAGS[typeKey]"
            :key="tag"
            type="button"
            class="combo-chip"
            :class="{ on: isOn(typeKey, tag) }"
            @click="toggle(typeKey, tag)"
          >{{ tag }}</button>
        </div>
      </div>
      <div class="set-hint">
        勾选的「类型 × 标签」组合进入轮播，按上列顺序循环，每组合取前 5 条；
        某组合拉取失败时跳过该组，全部失败整块隐藏（不重试风暴）。
        数据来自豆瓣分类接口（缓存 10 分钟）。
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; line-height: 1.7; }

.combo-group { display: flex; align-items: center; gap: 12px; padding: 6px 0; }
.combo-label { flex: 0 0 32px; font-size: 12px; color: var(--text-secondary); }
.combo-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.combo-chip {
  padding: 5px 14px;
  font-size: 12px;
  font-family: inherit;
  color: var(--text-secondary);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.15s;
}
.combo-chip:hover { color: var(--text-primary); border-color: var(--accent); }
.combo-chip.on {
  color: var(--on-primary, #fff);
  background: var(--accent-gradient, var(--accent));
  border-color: transparent;
  font-weight: 600;
}
</style>
