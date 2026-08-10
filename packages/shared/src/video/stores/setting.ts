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

export type ThemeMode = 'light' | 'dark' | 'system';

export interface ThemeModeOption {
  value: ThemeMode;
  name: string;
}

export const themeModeOptions: ThemeModeOption[] = [
  { value: 'system', name: '跟随系统' },
  { value: 'light', name: '浅色' },
  { value: 'dark', name: '深色' },
];

export { wallpaperPresets, type WallpaperPreset } from '../../wallpaper/presets';

export const useSettingStore = defineStore(
  'setting',
  () => {
    const themeColorValue = ref('green');
    /** 外观模式：浅色 / 深色 / 跟随系统（默认跟随系统）。 */
    const themeMode = ref<ThemeMode>('system');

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

    /** TMDB API Key（详情增强：演员照片/简介用）。留空则不启用。 */
    const tmdbApiKey = ref('')

    /** 桌面宠物（AI 助手悬浮窗）开关。默认开启。 */
    const petEnabled = ref(true)

    const currentThemeColor = computed(
     () => themeColorOptions.find((c) => c.value === themeColorValue.value) || themeColorOptions[0],
    );

    function setThemeColor(value: string) {
      themeColorValue.value = value;
    }

    function setThemeMode(value: ThemeMode) {
      themeMode.value = value;
    }

    function setWallpaper(url: string) {
      wallpaperUrl.value = url;
    }

    function clearWallpaper() {
      wallpaperUrl.value = '';
    }

    return {
      themeColorValue,
      themeMode,
      wallpaperUrl,
      wallpaperBlur,
      wallpaperMask,
      wifiOnlyDownload,
      preferCache,
      webdavConfig,
      tmdbApiKey,
      petEnabled,
      currentThemeColor,
      setThemeColor,
      setThemeMode,
      setWallpaper,
      clearWallpaper,
    };
  },
  {
    persist: true,
  },
);
