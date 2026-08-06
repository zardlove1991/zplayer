import { computed, watch } from 'vue';
import { useSettingStore } from '@zplayer/shared/video';

/**
 * 壁纸引擎：读取 setting store 的壁纸配置，计算壁纸层/遮罩层的 inline style，
 * 并在 <html> 上注入 data-wallpaper 属性供 CSS 切换半透明面板。
 */
export function useWallpaper() {
  const store = useSettingStore();

  const hasWallpaper = computed(() => !!store.wallpaperUrl);

  /** 壁纸图层 inline style */
  const layerStyle = computed(() => {
    if (!store.wallpaperUrl) return { display: 'none' as const };
    return {
      backgroundImage: `url("${store.wallpaperUrl}")`,
      filter: store.wallpaperBlur > 0 ? `blur(${store.wallpaperBlur}px)` : 'none',
    };
  });

  /** 暗色遮罩 inline style（保证内容可读性） */
  const maskStyle = computed(() => ({
    background: `rgba(0, 0, 0, ${store.wallpaperMask})`,
  }));

  // 开关 data 属性 → CSS 将 --bg-* 切为半透明
  watch(
    hasWallpaper,
    (on) => {
      document.documentElement.dataset.wallpaper = on ? 'on' : 'off';
    },
    { immediate: true },
  );

  return { hasWallpaper, layerStyle, maskStyle };
}
