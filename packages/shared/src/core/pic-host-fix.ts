// packages/shared/src/core/pic-host-fix.ts
// CMS 图床换域修复：非凡影视（ffzy）系图片 CDN 会整域轮换但文件路径不变
// （/upload/vod/<日期>-<序号>/<hash>.jpg 在新旧域名下等价，2026-09 实测：
// img.feifeiimg.vip 已死（连接失败），fffgood.com 同路径 200）。
//
// 收藏/历史 store 持久化的是加入时的完整图片 URL，图床换域后全部变死链。
// 处理方式是**渲染期改写**（各端 proxyResourceUrl 注入点统一调用本函数），
// 不迁移存储数据：不碰 WebDAV 同步、不产生一次性写放大，且对新旧数据一视同仁。
// 下次换域只需更新 FEIFEI_PIC_HOST 常量；家族正则靠域名里的品牌字样
// （feifeiimg / ffzyimg / ffgood）识别历史轮换过的旧域。

/** 非凡系当前可用的图片域（2026-09-12 验证）。图床再次换域时更新这里。 */
export const FEIFEI_PIC_HOST = 'fffgood.com'

/** 非凡系图片域家族：任一域名标签含品牌字样即命中（img.feifeiimg.vip / img.ffzyimg.com / fffgood.com …） */
const FEIFEI_PIC_LABEL = /feifeiimg|ffzyimg|fffgood/

/**
 * 把非凡系旧图床域名改写为当前域名，路径/query 原样保留。
 * 非非凡系 URL 原样返回。字符串解析而非 new URL()：APP 逻辑层（V8 isolate）无 URL 构造器。
 */
export function fixVodPicHost(url: string): string {
  if (!url) return url
  const m = url.match(/^https?:\/\/([^/?#]+)/i)
  if (!m) return url
  const host = m[1].replace(/:\d+$/, '').toLowerCase()
  if (host === FEIFEI_PIC_HOST || !host.split('.').some(l => FEIFEI_PIC_LABEL.test(l))) {
    return url
  }
  return url.replace(m[0], `https://${FEIFEI_PIC_HOST}`)
}
