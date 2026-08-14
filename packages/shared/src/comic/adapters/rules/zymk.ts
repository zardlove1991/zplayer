/**
 * 知音漫客 (www.zymk.cn) 规则漫画源
 *
 * 能力：详情 + 目录（detail）+ 正文（read）+ 排行榜（rank）+ 首页（home）。
 * 不提供搜索（zymk 搜索是 JS 渲染，规则引擎无法抓取）。
 *
 * 首页（https://www.zymk.cn/）：
 *   - weeklyUpdates 更新记录：ul.comic-update li.item（30 条）
 *   - weeklyFree 排行榜（打赏/收藏/月票 三榜合并）：ul.rank-list li.item（27 条）
 *   - 两个区块同 URL，getHome 会各 fetch 一次（幂等，无副作用）
 *
 * 站点结构（2026-08-09 fixture 验证）：
 *   - 详情页即目录页：https://www.zymk.cn/{bookId}/ 上 #chapterList li a 一次性列出全部章节
 *     （本 fixture 有 121 章，无分页）；meta[property="og:novel:*"] 提供书名/作者/分类/状态等
 *   - 正文页：window.comicInfo={...} 内嵌裸 JS 对象，current_chapter.chapter_img_list
 *     是图片 URL 数组（带 auth_key 的绝对地址），prev_chapter/next_chapter 提供上下话
 *   - 排行榜：/top/comic_click.html 页面有 3 个 ul.rank-list（left/center/right 各 20 条），
 *     ul.rank-list.align-left li.item 精确匹配第一榜 20 条；无分页
 *
 * ⚠️ 章节 URL 重定向风险（重要）：
 *   zymk 的数字章节 URL（如 /1966/444164.html）会 301 → kanman（快漫画）的
 *   https://www.kanman.com/105855/<chapter_newid>.html（comic_id 为数字）。因此：
 *   - 目录里章节 id 存「完整解析后的 zymk URL」而非数字，getChapterContent 直接 fetch
 *     该 URL 跟随重定向，历史/书架按同一 URL 稳定 upsert
 *   - prev/next 用 scriptJson 的 prevUrlTemplate/nextUrlTemplate 直接拼 kanman URL，
 *     避免再走一次 301（已实测 zymk 数字 URL 的旧章节可能失效返回 404）
 *   - %c 必须用数字 comic_id（comic_newid 的 slug 路径已失效，会 302 回 kanman 首页，
 *     页面没有 window.comicInfo，导致「下一话」报「章节页未找到」）
 *   - 为什么目录不用 kanman：kanman 详情页目录是 JS 分页（20 条/页），规则引擎抓不全
 */
import type { ComicSourceRule } from '../rule-types'

const rule: ComicSourceRule = {
  name: '知音漫客',
  origin: 'https://www.zymk.cn',
  catalogs: {
    rules: {
      wrapContainer: {
        selector: '#chapterList li a',
      },
      infomation: {
        bookName: {
          selector: 'meta[property="og:novel:book_name"]',
        },
        author: {
          selector: 'meta[property="og:novel:author"]',
        },
        image: {
          selector: '.comic-cover img',
          attr: 'data-src',
        },
        categories: {
          selector: 'meta[property="og:novel:category"]',
        },
        latestChapter: {
          selector: 'meta[property="og:novel:latest_chapter_name"]',
        },
        latestUpdateTime: {
          selector: 'meta[property="og:novel:update_time"]',
        },
        description: {
          selector: '.desc-con',
        },
        status: {
          selector: 'meta[property="og:novel:status"]',
        },
      },
    },
  },
  content: {
    rules: {
      scriptJson: {
        varName: 'comicInfo',
        imagesPath: 'current_chapter.chapter_img_list',
        titlePath: 'current_chapter.chapter_name',
        comicIdPath: 'comic_id',
        prevPath: 'prev_chapter.chapter_newid',
        nextPath: 'next_chapter.chapter_newid',
        prevUrlTemplate: 'https://www.kanman.com/%c/%s.html',
        nextUrlTemplate: 'https://www.kanman.com/%c/%s.html',
      },
    },
  },
  rank: {
    pathname: '/top/comic_click.html',
    rules: {
      wrapContainer: {
        selector: 'ul.rank-list.align-left li.item',
      },
      infomation: {
        bookName: {
          selector: 'a',
        },
        pathname: {
          selector: 'a',
        },
        popular: {
          selector: '.count-num strong',
        },
      },
    },
  },
  home: {
    sections: [
      {
        key: 'weeklyUpdates',
        pathname: '/',
        rules: {
          wrapContainer: { selector: 'ul.comic-update li.item' },
          infomation: {
            bookName: { selector: 'h3.title a' },
            pathname: { selector: 'h3.title a' },
            latestChapter: { selector: 'a.chapter' },
          },
        },
      },
      {
        key: 'weeklyFree',
        pathname: '/',
        rules: {
          wrapContainer: { selector: 'ul.rank-list li.item' },
          infomation: {
            bookName: { selector: '.item-bd .info h3.title a' },
            pathname: { selector: '.item-bd .info h3.title a' },
            image: { selector: '.item-bd .thumbnail img', attr: 'data-src' },
            latestChapter: { selector: '.item-bd .info p.chapter a' },
            popular: { selector: '.item-bd .info p.reward-num strong' },
          },
        },
      },
    ],
  },
}

export default rule
