<script setup lang="ts">
import { computed, h } from 'vue'
import { NIcon } from 'naive-ui'
import { getDesktopPlatform } from '../platform/current'
import { isSectionAvailable, type SettingsSection } from '../views/settings-sections'
import {
  ColorPaletteOutline, ImagesOutline, PlayCircleOutline,
  MusicalNotesOutline, BookOutline, InformationCircleOutline,
  FilmOutline, FolderOpenOutline, SettingsOutline,
  CloudUploadOutline,
  KeyOutline,
  SparklesOutline,
  DownloadOutline, CloudDownloadOutline,
  ServerOutline,
  QrCodeOutline,
  SpeedometerOutline,
  CloudOutline,
  SearchOutline,
  NewspaperOutline,
  TvOutline,
  ShareSocialOutline,
  ExtensionPuzzleOutline,
  BugOutline,
  GlobeOutline,
  HomeOutline,
} from '@vicons/ionicons5'

defineProps<{ modelValue: string }>()
const emit = defineEmits(['update:modelValue'])

interface NavEntry { id: string; label: string; icon: any }
interface NavGroup { label: string; items: NavEntry[] }

const capabilities = getDesktopPlatform().capabilities
// 「section → 依赖 capability」唯一事实源在 views/settings-sections.ts（SECTION_REQUIRES），
// 导航项标注与深链过滤共用同一张表，防止导航与深链两边漂移。
const navGroups: NavGroup[] = [
  {
    label: '资源',
    items: [
      { id: 'sources', label: '源管理', icon: ServerOutline },
      { id: 'rule-debug', label: '源诊断', icon: BugOutline },
    ],
  },

  {
    label: '通用',
    items: [
      { id: 'home', label: '首页', icon: HomeOutline },
      { id: 'appearance', label: '外观主题', icon: ColorPaletteOutline },
      { id: 'shortcuts', label: '全局快捷键', icon: SpeedometerOutline },
      { id: 'wallpaper', label: '壁纸', icon: ImagesOutline },
      { id: 'sync', label: '数据同步', icon: CloudUploadOutline },
      { id: 'config-qr', label: '配置二维码', icon: QrCodeOutline },
      { id: 'ai', label: 'AI 助手', icon: SparklesOutline },
      { id: 'pan', label: '网盘搜索', icon: CloudOutline },
      { id: 'news', label: '新闻', icon: NewspaperOutline },
      { id: 'emby', label: 'Emby', icon: ServerOutline },
      { id: 'share', label: '扫码分享', icon: ShareSocialOutline },
      { id: 'extension-bridge', label: '浏览器插件', icon: ExtensionPuzzleOutline },
      { id: 'network', label: '网络', icon: GlobeOutline },
    ],
  },
  {
    label: '视频',
    items: [
      { id: 'playback', label: '播放设置', icon: PlayCircleOutline },
      { id: 'tmdb', label: 'TMDB 配置', icon: KeyOutline },
      { id: 'video-data', label: '数据管理', icon: FilmOutline },
      { id: 'torrent', label: '磁力下载', icon: CloudDownloadOutline },
      { id: 'magnet-search', label: '磁力搜索', icon: SearchOutline },
      { id: 'tvbox', label: 'TVBox 导入', icon: TvOutline },
    ],
  },
  {
    label: '音乐',
    items: [
      { id: 'music', label: '播放与数据', icon: MusicalNotesOutline },
    ],
  },
  {
    label: '小说',
    items: [
      { id: 'novel', label: '阅读设置', icon: BookOutline },
      { id: 'novel-data', label: '数据管理', icon: FolderOpenOutline },
    ],
  },
  {
    label: '缓存',
    items: [
      { id: 'cache', label: '缓存管理', icon: DownloadOutline },
    ],
  },
  {
    label: '其他',
    items: [
      { id: 'about', label: '关于', icon: InformationCircleOutline },
    ],
  },
]

function select(id: string) {
  emit('update:modelValue', id)
}

// capability 过滤（P4 发布门槛 ADR 0004 第 9 条）：依赖平台桥的 section 在
// 对应 capability 关闭的壳里隐藏（Electron 全量 25 项不变）。依赖表在
// views/settings-sections.ts（SECTION_REQUIRES 唯一事实源）。
const visibleGroups = computed(() => navGroups
  .map(group => ({
    ...group,
    items: group.items.filter(item => isSectionAvailable(item.id as SettingsSection, capabilities)),
  }))
  .filter(group => group.items.length > 0),
)
</script>

<template>
  <nav class="settings-nav">
    <div v-for="group in visibleGroups" :key="group.label" class="nav-group">
      <p class="nav-group-label">{{ group.label }}</p>
      <div
        v-for="item in group.items"
        :key="item.id"
        class="nav-item"
        :class="{ active: modelValue === item.id }"
        @click="select(item.id)"
      >
        <n-icon size="15"><component :is="item.icon" /></n-icon>
        <span class="nav-label">{{ item.label }}</span>
      </div>
    </div>
  </nav>
</template>

<style scoped>
/* 设置 rail（zplayer.pen「ZPlayer 设置 Redesign」）：mono 小字距分组标签 +
   34px 导航项 + 渐变 active（同主侧栏 Nav 渐变选中态），与设计稿对齐 */
.settings-nav {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 4px 6px 4px 2px;
}
.nav-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.nav-group-label {
  margin: 0;
  padding: 10px 12px 4px;
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  font-weight: 400;
  letter-spacing: 1.5px;
  color: var(--text-muted);
  user-select: none;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 34px;
  padding: 0 12px;
  border-radius: 8px;
  cursor: pointer;
  color: var(--text-secondary);
  transition: background var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out),
    box-shadow var(--duration-fast) var(--ease-out);
}
.nav-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.nav-item.active {
  background: var(--accent-gradient);
  color: var(--on-primary, #fff);
  box-shadow: 0 6px 20px var(--accent-glow);
}
.nav-label { font-size: 13px; font-weight: 500; }
.nav-item.active .nav-label { font-weight: 600; }
</style>
