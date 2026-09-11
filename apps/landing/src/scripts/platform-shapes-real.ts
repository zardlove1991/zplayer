/**
 * 真实感平台形态装配：设备渲染图（device-art.ts）→ GPU 引擎形态
 *
 * 与 platform-shapes.ts 的手绘矢量形态 key 一一对应（mobile/windows/mac/tv），
 * 组件先用矢量形态起播，本模块异步就绪后按 key 替换——替换走引擎的
 * setShapes（同 key 换素材会废弃旧采样缓存），chips 高亮逻辑不受影响。
 *
 * 全部形态走 fullFrame 全采样 + 顶点色（原色还原）+ 大点径满覆盖；
 * driftScale 压低：色面形态的怠速漂移必须小，否则整幅发虚。
 * 任一截图加载失败即返回 null，组件保留矢量形态（优雅降级）。
 */

import type { MorphShape, SampleOptions } from '@zplayer/shared/particle';
import { drawLaptopArt, drawPhoneArt, drawTvArt } from './device-art';

const SHARED: Omit<SampleOptions, 'count'> = {
  fullFrame: true,
  colorMode: 'vertex',
  dotScale: 2.6,
  driftScale: 0.15,
};

function loadImage(url: string): Promise<HTMLImageElement | null> {
  const image = new Image();
  image.decoding = 'async';
  image.src = url;
  return image.decode().then(
    () => (image.naturalWidth ? image : null),
    () => null,
  );
}

export async function loadRealisticPlatformShapes(base: string): Promise<MorphShape[] | null> {
  const [mobile, videoHome, videoPlayer, liveHome] = await Promise.all([
    loadImage(`${base}pic/mobile-home.png`),
    loadImage(`${base}pic/video-home.webp`),
    loadImage(`${base}pic/video-player.webp`),
    loadImage(`${base}pic/live-home.webp`),
  ]);
  if (!mobile || !videoHome || !videoPlayer || !liveHome) return null;

  const phone = drawPhoneArt({ screenshot: mobile });
  const windows = drawLaptopArt({ screenshot: videoHome, style: 'windows' });
  const mac = drawLaptopArt({ screenshot: videoPlayer, style: 'mac' });
  const tv = drawTvArt({ screenshot: liveHome });

  return [
    {
      key: 'mobile',
      label: '移动端',
      source: { kind: 'image', image: phone.canvas, width: phone.width, height: phone.height },
      sample: SHARED,
    },
    {
      key: 'windows',
      label: 'Windows 桌面端',
      source: { kind: 'image', image: windows.canvas, width: windows.width, height: windows.height },
      sample: SHARED,
    },
    {
      key: 'mac',
      label: 'macOS 桌面端',
      source: { kind: 'image', image: mac.canvas, width: mac.width, height: mac.height },
      sample: SHARED,
    },
    {
      key: 'tv',
      label: 'Android TV',
      source: { kind: 'image', image: tv.canvas, width: tv.width, height: tv.height },
      sample: SHARED,
    },
  ];
}
