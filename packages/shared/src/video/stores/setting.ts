import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { DEFAULT_WEBDAV_CONFIG, type WebDAVConfig } from '../../core/webdav';

export interface ThemeColorOption {
  name: string;
  value: string;
  primary: string;
}

export const themeColorOptions: ThemeColorOption[] = [
  { name: '琥珀金', value: 'amber', primary: '#e8a838' },
  { name: '天空蓝', value: 'blue', primary: '#536dfe' },
  { name: '薄荷绿', value: 'green', primary: '#10b981' },
  { name: '活力橙', value: 'orange', primary: '#f97316' },
  { name: '樱花粉', value: 'pink', primary: '#ec4899' },
  { name: '紫罗兰', value: 'purple', primary: '#8b5cf6' },
  { name: '烈焰红', value: 'red', primary: '#ef4444' },
  { name: '青碧色', value: 'teal', primary: '#14b8a6' },
];

export interface WallpaperPreset {
  key: string;
  name: string;
  thumb: string;
  url: string;
}

/** 精选壁纸预设（Picsum 风景图，按 ID 固定，加载稳定） */
export const wallpaperPresets: WallpaperPreset[] = [
  { key: 'wp-mountain', name: '群山湖泊', thumb: 'https://picsum.photos/id/1018/280/170', url: 'https://picsum.photos/id/1018/1920/1080' },
  { key: 'wp-gorge', name: '峡谷河流', thumb: 'https://picsum.photos/id/1015/280/170', url: 'https://picsum.photos/id/1015/1920/1080' },
  { key: 'wp-stream', name: '溪流山林', thumb: 'https://picsum.photos/id/1036/280/170', url: 'https://picsum.photos/id/1036/1920/1080' },
  { key: 'wp-forest', name: '茂密森林', thumb: 'https://picsum.photos/id/1019/280/170', url: 'https://picsum.photos/id/1019/1920/1080' },
  { key: 'wp-falls', name: '壮丽瀑布', thumb: 'https://picsum.photos/id/1039/280/170', url: 'https://picsum.photos/id/1039/1920/1080' },
  { key: 'wp-mist', name: '云雾缭绕', thumb: 'https://picsum.photos/id/1041/280/170', url: 'https://picsum.photos/id/1041/1920/1080' },
  { key: 'wp-coast', name: '海岸线', thumb: 'https://picsum.photos/id/1044/280/170', url: 'https://picsum.photos/id/1044/1920/1080' },
  { key: 'wp-clouds', name: '云海群山', thumb: 'https://picsum.photos/id/1037/280/170', url: 'https://picsum.photos/id/1037/1920/1080' },
];

export const useSettingStore = defineStore(
  'setting',
  () => {
    const themeColorValue = ref('green');

    // === 壁纸 ===
    const wallpaperUrl = ref('');
    const wallpaperBlur = ref(0);
    const wallpaperMask = ref(0.55);

    /** 仅 WiFi 下载开关（默认 ON）。ON 时：非 WiFi 点下载弹窗确认；下载中 WiFi→移动切换自动暂停。 */
    const wifiOnlyDownload = ref(true);
    /** 视频播放优先本地缓存（默认 ON）。OFF 时始终走在线流。 */
    const preferCache = ref(true);

    /** WebDAV 配置（极空间 NAS 等）。用于跨端数据同步（store 快照上传/下载）。persist 自动跨会话保留。 */
    const webdavConfig = ref<WebDAVConfig>({ ...DEFAULT_WEBDAV_CONFIG });

    const currentThemeColor = computed(
      () => themeColorOptions.find((c) => c.value === themeColorValue.value) || themeColorOptions[0],
    );

    function setThemeColor(value: string) {
      themeColorValue.value = value;
    }

    function setWallpaper(url: string) {
      wallpaperUrl.value = url;
    }

    function clearWallpaper() {
      wallpaperUrl.value = '';
    }

    return {
      themeColorValue,
      wallpaperUrl,
      wallpaperBlur,
      wallpaperMask,
      wifiOnlyDownload,
      preferCache,
      webdavConfig,
      currentThemeColor,
      setThemeColor,
      setWallpaper,
      clearWallpaper,
    };
  },
  {
    persist: true,
  },
);
