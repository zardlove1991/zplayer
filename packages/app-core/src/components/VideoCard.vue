<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, type CSSProperties } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon } from 'naive-ui'
import { FilmOutline } from '@vicons/ionicons5'
import type { CmsVideo } from '@zplayer/shared/video'
import { formatRemarks } from '@zplayer/shared/video'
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

// 悬浮分享入口（desktop 专属：platform.cardShare 注入才渲染；TV 缺省不注入自然隐藏，
// 也就没有 TV 焦点树里多一个候选的问题）。@click.stop 防误触 goDetail。
const cardShare = getAppPlatform().cardShare
function onCardShare() {
  if (!cardShare) return
  cardShare(props.film)
}

// tilt.style 是 ComputedRef<CSSProperties>（见 platform/context.ts CardTiltInstance）。
// 这里取 .value 转成普通对象给模板绑 :style；未注入 → 空对象,无 transform。
const tiltStyle = computed<CSSProperties>(() => tilt?.style?.value ?? {})

// 海报懒加载：首屏可达 ~100 张卡（NInfiniteScroll viewport-fill 补页上限 4 页），
// 立即设 background-image 会同时发起全部海报请求。进入视口前 200px 才下发真实
// URL，一次性（触发即断开）；无 pic / 无 IntersectionObserver（老 WebView）直接显示。
const posterRef = ref<HTMLElement | null>(null)
const posterVisible = ref(false)
let posterObserver: IntersectionObserver | null = null

function observePoster() {
  if (posterVisible.value || !props.film.pic || !posterRef.value) return
  if (typeof IntersectionObserver === 'undefined') {
    posterVisible.value = true
    return
  }
  posterObserver?.disconnect()
  posterObserver = new IntersectionObserver((entries) => {
    if (entries.some(e => e.isIntersecting)) {
      posterVisible.value = true
      posterObserver?.disconnect()
      posterObserver = null
    }
  }, { rootMargin: '200px' })
  posterObserver.observe(posterRef.value!)
}

onMounted(observePoster)
// 卡片复用（同组件实例换 film）时：可见态直接显示新 pic，不可见态重新观察
watch(() => props.film.pic, () => {
  if (posterVisible.value) return
  observePoster()
})
onUnmounted(() => {
  posterObserver?.disconnect()
  posterObserver = null
})
// 角标备注归一（批次 A3）：「全34集 / 34集全 / 第34集已完结」统一成同一种文案，
// 非集数备注（HD国语 / bilibili 日期 / alist 大小）原样保留。
const remarkText = computed(() => formatRemarks(props.film.last))

const posterStyle = computed<CSSProperties>(() =>
  props.film.pic && posterVisible.value
    ? { backgroundImage: `url(${getAppPlatform().imageUrl(props.film.pic)})` }
    : {},
)
</script>

<template>
  <div ref="tiltRef" class="tilt-host" :style="tiltStyle">
    <div class="poster-card card-pressable" data-tv-focus @click="goDetail(film.id)">
      <!-- 海报 -->
      <div class="poster-wrap">
        <div
          ref="posterRef"
          class="poster-img"
          :style="posterStyle"
        >
          <div v-if="!film.pic" class="poster-empty">
            <n-icon :size="30" class="empty-icon"><FilmOutline /></n-icon>
          </div>
          <!-- 焦点遮罩 + 播放按钮（.tv-focused / :hover 双态）；右上悬浮分享入口仅 desktop 注入时渲染 -->
          <div class="poster-overlay">
            <div class="play-btn">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg>
            </div>
            <button
              v-if="cardShare"
              class="share-entry"
              title="分享海报"
              aria-label="分享海报"
              @click.stop="onCardShare"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="#fff"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92 1.61 0 2.92-1.31 2.92-2.92s-1.31-2.92-2.92-2.92z"/></svg>
            </button>
          </div>
        </div>
        <span v-if="remarkText" class="poster-badge">{{ remarkText }}</span>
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

/* 悬浮分享入口（desktop 专属，platform.cardShare 注入才渲染）：与 .play-btn 同族——
   圆形按钮 + hover/.tv-focused 双态浮现 + 同款弹性 scale；遮罩层整体透明度随
   .poster-overlay 的 hover 过渡，这里只补按钮自身的浮起动画与 accent 悬停底色 */
.share-entry {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 34px;
  height: 34px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transform: scale(0.8);
  transition: transform 0.25s cubic-bezier(0.2, 0.8, 0.3, 1.4), background 0.15s;
}
.share-entry:hover {
  background: var(--accent);
}
.poster-card:hover .share-entry,
.poster-card.tv-focused .share-entry {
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
