<script setup lang="ts">
// 全局海报弹层（2026-10-04 从 Player.vue 迁出）：useSharePoster 的模块级单例状态直接驱动，
// App.vue 挂载一次、全应用共享——播放页 / 首页卡片等任何入口 openShare 都弹这一份。
// 组件位于 n-message-provider 树内，顺手把 message API 注册给分享桥
// （useMessage 依赖 provider 组件上下文，composable 模块顶层拿不到）。
import { NModal, useMessage } from 'naive-ui'
import { registerSharePosterMessageApi, useSharePoster } from '@/composables/useSharePoster'

const {
  posterModal,
  posterAction,
  posterGenerating,
  posterQrMode,
  posterShareToWeixin,
  posterSave,
  posterCopy,
  switchPosterQrMode,
  refreshPosterQr,
  closePosterModal,
} = useSharePoster()

registerSharePosterMessageApi(useMessage())
</script>

<template>
  <!-- 海报分享：n-modal teleport 到 body 全窗口居中（不困在页面容器里） -->
  <n-modal
    :show="!!posterModal"
    preset="card"
    title="分享海报"
    style="width: auto; max-width: 94vw"
    @close="closePosterModal"
    @mask-click="closePosterModal"
  >
    <div v-if="posterModal" class="poster-body">
      <div class="poster-preview">
        <img :src="posterModal.dataUrl" alt="分享海报">
        <button
          class="qr-refresh"
          title="刷新二维码（分享被淘汰/失效后重新生成）"
          :disabled="posterGenerating"
          @click="refreshPosterQr"
        >
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.3 6.6A5.5 5.5 0 1 0 13.9 9M13.5 2.6v3.2h-3.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>
      <div class="poster-side">
        <p class="poster-side-desc">封面已装裱成海报墙，扫码直接跳到这一集继续看。</p>
        <div class="poster-actions">
          <button class="share-btn primary poster-btn" :disabled="!!posterAction" @click="posterShareToWeixin">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 2.5C4 2.5 2.7 3.4 2.1 4.7L8 7.9l5.9-3.2C13.3 3.4 12 2.5 10.5 2.5h-5zM2 5.7v5.3c0 1.4 1.1 2.5 2.5 2.5h7c1.4 0 2.5-1.1 2.5-2.5V5.7L8 9 2 5.7z" fill="currentColor"/></svg>
            {{ posterAction === 'weixin' ? '处理中…' : '分享到微信' }}
          </button>
          <button class="share-btn poster-btn" :disabled="!!posterAction" @click="posterSave">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5v8.6m0 0L4.7 6.8M8 10.1l3.3-3.3M2.5 12.5v1.5h11v-1.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            保存海报
          </button>
          <button class="share-btn poster-btn text-btn" :disabled="!!posterAction" @click="posterCopy">
            <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="9" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M11.5 4V2.8c0-.4-.3-.8-.8-.8H3.8c-.4 0-.8.3-.8.8v8.4c0 .4.3.8.8.8H4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
            复制图片
          </button>
          <button class="share-btn poster-btn text-btn" :disabled="posterGenerating" @click="switchPosterQrMode">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 5.5A5 5 0 0 1 12 3.6M13.5 10.5A5 5 0 0 1 4 12.4M12 1.2v2.6h-2.6M4 14.8v-2.6h2.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
            {{ posterQrMode === 'lan' ? '二维码改用播放地址' : '二维码改用局域网选集页' }}
          </button>
        </div>
        <p class="poster-side-foot">{{ posterQrMode === 'lan'
          ? '二维码指向局域网选集页：手机与电脑连同一 Wi-Fi，扫码即可整剧选集播放（电脑需保持 zplayer 开启）。'
          : '二维码指向当前剧集的播放地址；部分源的地址有时效，尽早扫码。' }}</p>
      </div>
    </div>
  </n-modal>
</template>

<style scoped>
/* 海报分享弹层（n-modal card 提供背景与边框）：海报本体是主角，预览给足尺寸，操作列靠右。
   img 必须用显式 max-height——n-modal 卡片高度随内容生长，父级没有可参照的 100% 高度 */
.poster-body {
  display: flex;
  align-items: stretch;
  gap: 18px;
}
.poster-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
}
.poster-preview img {
  display: block;
  width: auto;
  height: auto;
  max-width: min(52vw, 480px);
  max-height: min(68vh, 640px);
  object-fit: contain;
  border-radius: 12px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
}

/* 二维码刷新（悬浮海报右上角的小圆钮）：hover 浮现，生成中禁用 */
.poster-preview { position: relative; }
.qr-refresh {
  position: absolute;
  top: 10px;
  right: 10px;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(4px);
  color: rgba(255, 255, 255, 0.85);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transform: scale(0.85);
  transition: opacity 0.15s, transform 0.15s, background 0.15s, color 0.15s;
}
.poster-preview:hover .qr-refresh,
.qr-refresh:focus-visible {
  opacity: 1;
  transform: scale(1);
}
.qr-refresh svg { width: 15px; height: 15px; }
.qr-refresh:hover:not(:disabled) { background: var(--accent); color: #fff; }
.qr-refresh:disabled { opacity: 0.4; cursor: default; }
.poster-side {
  width: 220px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 10px;
}
.poster-side-desc {
  margin: 0 0 14px;
  font-size: 12.5px;
  line-height: 1.55;
  color: rgba(255, 255, 255, 0.55);
}
.poster-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.poster-side-foot {
  margin: 10px 0 0;
  font-size: 11px;
  line-height: 1.55;
  color: rgba(255, 255, 255, 0.4);
}

/* 通用胶囊按钮基座（与截图/GIF 分享面板的 .share-btn 同款，Player.vue 之外自持一份） */
.share-btn {
  padding: 9px 0;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.25);
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s, transform 0.1s;
}
.share-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.16); transform: scale(1.03); }
.share-btn:disabled { opacity: 0.55; cursor: default; }
.share-btn.primary { background: var(--accent); border-color: transparent; }
.share-btn.primary:hover:not(:disabled) { background: var(--accent); filter: brightness(1.1); }

/* 海报弹层按钮：覆盖通用 .share-btn 胶囊，统一圆角 12，三档清晰分层（主 / 次 / 文字），无外发光 */
.poster-side .share-btn.poster-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  padding: 9px 14px;
  border-radius: 12px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease,
    transform 0.1s ease, filter 0.18s ease;
}
.poster-side .share-btn.poster-btn svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}
.poster-side .share-btn.poster-btn:active:not(:disabled) { transform: translateY(0.5px); }
.poster-side .share-btn.poster-btn:disabled { opacity: 0.5; cursor: default; }

/* 主：accent 实色 + transparent border */
.poster-side .share-btn.primary.poster-btn {
  background: var(--accent);
  color: #fff;
  font-weight: 600;
  border: 1px solid transparent;
}
.poster-side .share-btn.primary.poster-btn:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--accent);
}

/* 次：透明背景 + 1px outline border（明显但低权重） */
.poster-side .share-btn.poster-btn:not(.primary):not(.text-btn) {
  background: transparent;
  color: rgba(255, 255, 255, 0.85);
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.poster-side .share-btn.poster-btn:not(.primary):not(.text-btn):hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.22);
  color: #fff;
}

/* 文字按钮：复制图片 / 切换形态，最弱权重 */
.poster-side .share-btn.text-btn.poster-btn {
  background: transparent;
  color: rgba(255, 255, 255, 0.55);
  border: 1px solid transparent;
  padding: 7px 14px;
  font-size: 12px;
}
.poster-side .share-btn.text-btn.poster-btn:hover:not(:disabled) {
  color: rgba(255, 255, 255, 0.85);
  background: rgba(255, 255, 255, 0.03);
}
</style>
