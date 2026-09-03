<script setup lang="ts">
import { computed, onMounted, ref, type CSSProperties } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon } from 'naive-ui'
import { FilmOutline } from '@vicons/ionicons5'
import type { CmsVideo } from '@zplayer/shared/video'
import { getAppPlatform } from '@zplayer/app-core/platform/context'

// 影片海报卡片（desktop 与 tv 共用，期 2 下沉）。端差异经 AppPlatformConfig 注入：
// - imageUrl：海报 URL 端内解析（desktop proxyResourceUrl / tv resolveImageSrc）。
// - cardTilt：3D 鼠标跟随倾斜（desktop 专属交互，TV 无鼠标；不注入则 style 恒空、
//   bind 不调用，无副作用）。
// 跨源聚合搜索结果会带 siteId，详情页据此切到正确的 source（避免当前源是 A、
// 点的是源 B 的视频导致详情拉错）。焦点用 data-tv-focus 属性标记，
// .tv-focused 态与 :hover 并列。

const props = defineProps<{ film: CmsVideo, siteId?: string }>()
const router = useRouter()

function goDetail(id: string) {
  router.push({
    path: `/detail/${id}`,
    // 跨源聚合搜索结果带 sourceId,详情页据此切到正确的 source
    // 避免 currentSite 是源 A、点的是源 B 的视频,导致详情拉错
    query: props.siteId ? { site: props.siteId } : undefined,
  })
}

// 3D 鼠标跟随倾斜。host 外层做透视+旋转，card 内层做 translateY 抬升，
// 两个 transform 不冲突：host 的 transform 通过 :style 内联写在 root 元素上，
// card-pressable 的 translateY 由 CSS hover 写在 .poster-card 上，外层 transform
// 会作用于整个子树，所以 translateY 也是在 3D 空间里抬升。
const tiltFactory = getAppPlatform().cardTilt
const tilt = tiltFactory ? tiltFactory({ maxAngle: 9, scale: 1.03, perspective: 900 }) : null
const tiltRef = ref<HTMLElement | null>(null)
onMounted(() => { if (tilt && tiltRef.value) tilt.bind(tiltRef.value) })

// tilt.style 是 ComputedRef<CSSProperties>（见 platform/context.ts CardTiltInstance）。
// 这里取 .value 转成普通对象给模板绑 :style；未注入 → 空对象,无 transform。
const tiltStyle = computed<CSSProperties>(() => tilt?.style?.value ?? {})
</script>

<template>
  <div ref="tiltRef" class="tilt-host" :style="tiltStyle">
    <div class="poster-card card-pressable" data-tv-focus @click="goDetail(film.id)">
      <!-- 海报 -->
      <div class="poster-wrap">
        <div
          class="poster-img"
          :style="film.pic ? { backgroundImage: `url(${getAppPlatform().imageUrl(film.pic)})` } : {}"
        >
          <div v-if="!film.pic" class="poster-empty">
            <n-icon :size="30" class="empty-icon"><FilmOutline /></n-icon>
          </div>
          <!-- 焦点遮罩 + 播放按钮（.tv-focused / :hover 双态） -->
          <div class="poster-overlay">
            <div class="play-btn">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg>
            </div>
          </div>
        </div>
        <span v-if="film.last" class="poster-badge">{{ film.last }}</span>
      </div>
      <!-- 信息 -->
      <div class="meta">
        <div class="title font-display">{{ film.name }}</div>
        <div class="sub" v-if="film.year || film.area">{{ film.year }}<span v-if="film.year && film.area"> · </span>{{ film.area }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tilt-host {
  display: block;
  /* 透视由 useCardTilt 的 transform 提供；这里只保证容器参与布局 */
  border-radius: var(--radius-lg);
}

.poster-card {
  display: flex;
  flex-direction: column;
  cursor: pointer;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  transition: transform 0.2s, box-shadow 0.2s, border-color 0.2s;
  /* hover 时多一层柔和的彩色光晕（来自 accent），强化 3D 浮起感 */
  will-change: transform, box-shadow;
}
/* TV 焦点态：遥控器没有 hover，聚焦必须给足反馈（抬升 + 阴影 + 高亮边框）。
   只挂在 .tv-focused 上——desktop 永不产生该 class（焦点引擎仅 TV 运行），
   desktop 的 hover 抬升继续由全局 .card-pressable 提供，两端行为互不干扰。 */
.poster-card.tv-focused {
  transform: translateY(-4px);
  box-shadow: var(--shadow-lg);
  border-color: var(--border-hover);
}

.poster-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 2 / 3;
  overflow: hidden;
}
.poster-img {
  width: 100%;
  height: 100%;
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
  transition: transform 0.4s cubic-bezier(0.2, 0.7, 0.2, 1);
}
.poster-card:hover .poster-img,
.poster-card.tv-focused .poster-img {
  transform: scale(1.08);
}

.poster-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-elevated);
}
.empty-icon { opacity: 0.2; color: var(--text-secondary); }

.poster-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0,0,0,0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.2s;
}
.poster-card:hover .poster-overlay,
.poster-card.tv-focused .poster-overlay {
  opacity: 1;
}
.play-btn {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-md);
  transform: scale(0.8);
  transition: transform 0.25s cubic-bezier(0.2, 0.8, 0.3, 1.4);
}
.poster-card:hover .play-btn,
.poster-card.tv-focused .play-btn {
  transform: scale(1);
}

.poster-badge {
  position: absolute;
  right: 6px;
  bottom: 6px;
  font-size: 10px;
  font-weight: 600;
  color: var(--accent);
  background: rgba(0,0,0,0.6);
  backdrop-filter: blur(4px);
  padding: 2px 7px;
  border-radius: var(--radius-xs, 4px);
  max-width: 75%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.5;
}

.meta {
  padding: 10px 12px 12px;
}
.title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-bottom: 3px;
}
.sub {
  font-size: 10.5px;
  color: var(--text-muted);
}
</style>
