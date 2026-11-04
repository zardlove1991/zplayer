<script setup lang="ts">
import { computed, h } from 'vue'
import { NIcon } from 'naive-ui'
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
  CompassOutline,
  TvOutline,
  ShareSocialOutline,
  ExtensionPuzzleOutline,
  BugOutline,
  GlobeOutline,
} from '@vicons/ionicons5'

defineProps<{ modelValue: string }>()
const emit = defineEmits(['update:modelValue'])

interface NavEntry { id: string; label: string; icon: any }
interface NavGroup { label: string; items: NavEntry[] }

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
      { id: 'appearance', label: '外观主题', icon: ColorPaletteOutline },
      { id: 'shortcuts', label: '全局快捷键', icon: SpeedometerOutline },
      { id: 'wallpaper', label: '壁纸', icon: ImagesOutline },
      { id: 'sync', label: '数据同步', icon: CloudUploadOutline },
      { id: 'config-qr', label: '配置二维码', icon: QrCodeOutline },
      { id: 'ai', label: 'AI 助手', icon: SparklesOutline },
      { id: 'pan', label: '网盘搜索', icon: CloudOutline },
      { id: 'discover', label: '首页发现', icon: CompassOutline },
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
</script>

<template>
  <nav class="settings-nav">
    <div v-for="group in navGroups" :key="group.label" class="nav-group">
      <p class="nav-group-label">{{ group.label }}</p>
      <div
        v-for="item in group.items"
        :key="item.id"
        class="nav-item"
        :class="{ active: modelValue === item.id }"
        @click="select(item.id)"
      >
        <n-icon size="17"><component :is="item.icon" /></n-icon>
        <span class="nav-label">{{ item.label }}</span>
      </div>
    </div>
  </nav>
</template>

<style scoped>
.settings-nav {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 8px 6px;
}
.nav-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.nav-group-label {
  margin: 0 0 4px 10px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: var(--radius-md);
  cursor: pointer;
  color: var(--text-secondary);
  transition: all 0.15s;
}
.nav-item:hover {
  background: var(--bg-elevated);
  color: var(--text-primary);
}
.nav-item.active {
  background: var(--accent);
  color: #fff;
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 22%, transparent),
    inset 0 0 0 1px color-mix(in oklab, var(--accent) 35%, transparent),
    0 2px 8px color-mix(in oklab, var(--accent) 20%, transparent);
}
.nav-label { font-size: 13px; font-weight: 500; }
</style>
