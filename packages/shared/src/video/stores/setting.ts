import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { DEFAULT_WEBDAV_CONFIG, type WebDAVConfig } from '../../core/webdav';
import { DEFAULT_GITHUB_CONFIG, type GitHubConfig, type SyncBackendId } from '../../core/github';

export interface ThemeColorOption {
  name: string;
  value: string;
  primary: string;
  /** 第二强调色；缺省由 useThemeColor 回退为 primary，旧主题保持单色。 */
  secondary?: string;
  /** primary 上的文字色：按与白/黑的 contrast 选，预设随 primary 一起下发，
   * 避免运行时再算一遍。浅主题色（amber/green/orange/pink/red/teal）配深字
   * 才对得起 WCAG AA，深主题色（blue/purple）配白字勉强达标。
   * 仅用于 n-button type="primary" 等 primary 底色的文字前景。 */
  onPrimary: string;
}

export const themeColorOptions: ThemeColorOption[] = [
  { name: '琥珀金', value: 'amber', primary: '#e8a838', onPrimary: '#1a1d23' },
  { name: '天空蓝', value: 'blue', primary: '#536dfe', onPrimary: '#ffffff' },
  { name: '薄荷绿', value: 'green', primary: '#10b981', onPrimary: '#1a1d23' },
  { name: '活力橙', value: 'orange', primary: '#f97316', onPrimary: '#1a1d23' },
  { name: '樱花粉', value: 'pink', primary: '#ec4899', onPrimary: '#1a1d23' },
  { name: '紫罗兰', value: 'purple', primary: '#8b5cf6', onPrimary: '#ffffff' },
  { name: '烈焰红', value: 'red', primary: '#ef4444', onPrimary: '#1a1d23' },
  { name: '青碧色', value: 'teal', primary: '#14b8a6', onPrimary: '#1a1d23' },
  { name: '蓝紫', value: 'blue-violet', primary: '#4F7CFF', secondary: '#8A5CFF', onPrimary: '#080B14' },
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

/** 聚合插件配置（M1）：App 启动自动拉取 WebDAV 上的聚合 JS（小说/漫画/视频/音乐）并分发资源。 */
export interface AggregatePluginConfig {
  /** 启动自动拉取开关 */
  enabled: boolean
  /** 远端文件名（放在 WebDAV remotePath 下） */
  filename: string
  /** 上次成功加载时间戳 */
  lastLoadedAt: number
  /** 上次加载结果摘要（如 "novel 13 / comic 1 / video 19 / music 0"） */
  lastStats: string
}

export const DEFAULT_AGGREGATE_PLUGIN_CONFIG: AggregatePluginConfig = {
  enabled: false,
  filename: 'zplayer-aggregate.js',
  lastLoadedAt: 0,
  lastStats: '',
}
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

    /**
     * GitHub Gist 同步配置。独立字段而非嵌进 webdavConfig：桌面端 userData 备份
     * 会整体覆盖 webdavConfig（App.vue 启动恢复），嵌进去会被旧备份剥离新字段。
     */
    const githubConfig = ref<GitHubConfig>({ ...DEFAULT_GITHUB_CONFIG });
    /** 当前同步后端。老持久化 JSON 无此键时 pinia-plugin 补默认 'webdav'，存量用户零感知。 */
    const syncBackend = ref<SyncBackendId>('webdav');

    /** 聚合插件设置（M1） */
    const aggregatePlugin = ref<AggregatePluginConfig>({ ...DEFAULT_AGGREGATE_PLUGIN_CONFIG });

    function updateAggregatePlugin(patch: Partial<AggregatePluginConfig>) {
      aggregatePlugin.value = { ...aggregatePlugin.value, ...patch };
    }

    /** TMDB API Key（详情增强：演员照片/简介用）。留空则不启用。 */
    const tmdbApiKey = ref('')

    /** 桌面宠物（AI 助手悬浮窗）开关。默认开启。 */
    const petEnabled = ref(true)
    /** 启动时自动检查更新。只提醒，不自动下载或安装。 */
    const autoCheckUpdates = ref(false)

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
      githubConfig,
      syncBackend,
      aggregatePlugin,
      updateAggregatePlugin,
      tmdbApiKey,
      petEnabled,
      autoCheckUpdates,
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
