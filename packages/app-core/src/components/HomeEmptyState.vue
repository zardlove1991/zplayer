<script setup lang="ts">
// 首页「未配置源」空态（OD home-empty-state.html 重设计核心块）：
// 轨道 mark（慢旋虚线环 + 三层卡片）+ 主 CTA + 备选路径卡（TVBox 订阅 /
// 聚合插件）+ 格式提示。desktop redesign 变体渲染本组件，TV classic 保留
// n-empty（Home.vue 分支）。平台差异（CTA 文案/目标、次级链接 capability）
// 经 props 注入，导航 emit 上行——zplayer-nav 派发留在 Home.vue。
// 「已有源但未选中」分支（unselected）只换引导文案，不出 CTA——不能对刚导入
// 的用户说「不内置任何内容源」（三轮审核修语义保留）。
import { NIcon } from 'naive-ui'
import {
  ChevronForwardOutline,
  ExtensionPuzzleOutline,
  LayersOutline,
  Play,
  TvOutline,
} from '@vicons/ionicons5'

defineOptions({ name: 'HomeEmptyState' })

defineProps<{
  siteCount: number
  /** 已有源但未选中：文案指向侧栏选择，隐藏添加引导 */
  unselected: boolean
  ctaLabel: string
  secondaryLinks: { label: string, description?: string, target: string, icon?: 'tvbox' | 'plugin' }[]
}>()

const emit = defineEmits<{
  cta: []
  navigate: [target: string]
}>()
</script>

<template>
  <section class="home-empty">
    <div class="mark" aria-hidden="true">
      <span class="ring"></span>
      <span class="tile a"></span>
      <span class="tile b"></span>
      <span class="tile front"><n-icon :size="18"><Play /></n-icon></span>
    </div>

    <template v-if="!unselected">
      <h2>添加第一个内容源，开始观影</h2>
      <p class="empty-lede">zplayer 不内置任何内容源。源由你添加，数据只存在你的设备上。</p>
      <div class="empty-cta">
        <button class="btn-primary empty-primary" data-tv-focus @click="emit('cta')">
          <n-icon :size="16"><LayersOutline /></n-icon>{{ ctaLabel }}
        </button>
      </div>
      <div v-if="secondaryLinks.length" class="alt">
        <p class="alt-label">或者，已有现成配置？</p>
        <div class="alt-cards">
          <button
            v-for="l in secondaryLinks"
            :key="l.target"
            class="alt-card"
            data-tv-focus
            @click="emit('navigate', l.target)"
          >
            <span class="alt-ic">
              <n-icon :size="18"><component :is="l.icon === 'plugin' ? ExtensionPuzzleOutline : TvOutline" /></n-icon>
            </span>
            <span class="alt-text"><b>{{ l.label }}</b><i>{{ l.description }}</i></span>
            <n-icon :size="16" class="alt-chev"><ChevronForwardOutline /></n-icon>
          </button>
        </div>
      </div>
      <p class="fmt-hint">支持 JSON CMS · XML 采集 · m3u / txt 清单 · drpy 脚本源</p>
    </template>

    <p v-else class="empty-lede">已有 {{ siteCount }} 个源，去左侧边栏选择一个开始浏览</p>
  </section>
</template>

<style scoped>
.home-empty { padding: 60px 24px 80px; text-align: center; }

/* === 轨道 mark：慢旋虚线环 + 三层错位卡片（前面一张承载播放符） === */
.mark { position: relative; width: 104px; height: 104px; margin: 0 auto 24px; }
.ring {
  position: absolute;
  inset: 0;
  border: 1.5px dashed var(--border-active);
  border-radius: 50%;
  animation: he-spin 30s linear infinite;
}
.tile {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 54px;
  height: 42px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-active);
  background: var(--bg-hover);
}
.tile.a { transform: translate(-50%, -50%) translate(-10px, -12px) rotate(-9deg); opacity: 0.5; }
.tile.b { transform: translate(-50%, -50%) translate(7px, -6px) rotate(7deg); opacity: 0.75; }
.tile.front {
  transform: translate(-50%, -50%);
  display: grid;
  place-items: center;
  color: var(--text-secondary);
  box-shadow: var(--shadow-md);
}
@keyframes he-spin { to { transform: rotate(360deg); } }

.home-empty h2 {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}
.empty-lede { margin: 10px auto 0; color: var(--text-secondary); font-size: 14px; max-width: 56ch; }

/* 主 CTA 复用全局 .btn-primary（实色 accent + on-primary 联动），此处只调尺寸 */
.empty-cta { margin-top: 24px; }
.empty-primary { height: 44px; padding: 0 24px; border-radius: var(--radius-md); font-size: 14px; font-weight: 600; gap: 8px; }

/* === 备选路径：分隔标签 + 双卡 === */
.alt { max-width: 640px; margin: 32px auto 0; }
.alt-label {
  display: flex;
  align-items: center;
  gap: 14px;
  color: var(--text-muted);
  font-size: 11.5px;
  margin: 0;
}
.alt-label::before,
.alt-label::after { content: ""; height: 1px; background: var(--border); flex: 1; }
.alt-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 16px; text-align: left; }
.alt-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
  cursor: pointer;
  text-align: left;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out), transform var(--duration-fast) var(--ease-out);
}
.alt-card:hover { border-color: var(--border-hover); background: var(--bg-elevated); transform: translateY(-1px); }
.alt-ic {
  width: 40px;
  height: 40px;
  border-radius: var(--radius-md);
  background: var(--bg-base);
  border: 1px solid var(--border);
  display: grid;
  place-items: center;
  color: var(--text-secondary);
  flex: none;
}
.alt-text { min-width: 0; }
.alt-text b { display: block; font-size: 13px; font-weight: 600; color: var(--text-primary); }
.alt-text i { display: block; font-style: normal; font-size: 12px; color: var(--text-muted); line-height: 1.5; margin-top: 4px; }
.alt-chev { margin-left: auto; color: var(--text-disabled); flex: none; transition: transform var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out); }
.alt-card:hover .alt-chev { transform: translateX(3px); color: var(--text-secondary); }

.fmt-hint {
  margin: 28px 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
  font-family: var(--font-mono, monospace);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 920px) {
  .alt-cards { grid-template-columns: 1fr; }
  .home-empty { padding: 44px 16px 56px; }
}
@media (prefers-reduced-motion: reduce) {
  .ring { animation: none; }
  .alt-card,
  .alt-chev { transition: none; }
  .alt-card:hover { transform: none; }
}
</style>