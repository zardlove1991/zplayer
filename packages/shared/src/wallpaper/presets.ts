/** 精选壁纸预设（Picsum 风景图，按 ID 固定，加载稳定） */
export interface WallpaperPreset {
  key: string
  name: string
  thumb: string
  url: string
}

export const wallpaperPresets: WallpaperPreset[] = [
  { key: 'wp-mountain', name: '群山湖泊', thumb: 'https://picsum.photos/id/1018/280/170', url: 'https://picsum.photos/id/1018/1920/1080' },
  { key: 'wp-gorge', name: '峡谷河流', thumb: 'https://picsum.photos/id/1015/280/170', url: 'https://picsum.photos/id/1015/1920/1080' },
  { key: 'wp-stream', name: '溪流山林', thumb: 'https://picsum.photos/id/1036/280/170', url: 'https://picsum.photos/id/1036/1920/1080' },
  { key: 'wp-forest', name: '茂密森林', thumb: 'https://picsum.photos/id/1019/280/170', url: 'https://picsum.photos/id/1019/1920/1080' },
  { key: 'wp-falls', name: '壮丽瀑布', thumb: 'https://picsum.photos/id/1039/280/170', url: 'https://picsum.photos/id/1039/1920/1080' },
  { key: 'wp-mist', name: '云雾缭绕', thumb: 'https://picsum.photos/id/1041/280/170', url: 'https://picsum.photos/id/1041/1920/1080' },
  { key: 'wp-coast', name: '海岸线', thumb: 'https://picsum.photos/id/1044/280/170', url: 'https://picsum.photos/id/1044/1920/1080' },
  { key: 'wp-clouds', name: '云海群山', thumb: 'https://picsum.photos/id/1037/280/170', url: 'https://picsum.photos/id/1037/1920/1080' },
]