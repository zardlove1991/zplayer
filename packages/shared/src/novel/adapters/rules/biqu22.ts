/**
 * 笔趣阁22 (www.22biqu.com) 规则书源 — 移植自 so-novel (freeok/so-novel) main.json
 *
 * 杰奇 CMS 皮肤站：
 *   搜索: POST https://www.22biqu.com/ss/  {searchkey, Submit}
 *   书页: https://www.22biqu.com/biquge/{bookId}/  （详情页即目录页，select 下拉分页）
 *   章节: https://www.22biqu.com/biquge/{bookId}/{ch}.html
 *
 * 注意：so-novel 标注搜索/详情/阅读均可用，但 2026-08 实测当前网络无法连通
 * （curl 000，疑似 GFW/ISP 封锁），不同网络下可自行验证。
 */
import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  "name": "笔趣阁22",
  "origin": "https://www.22biqu.com",
  "search": {
    "pathname": "/ss/",
    "method": "post",
    "queryType": "FormData",
    "query": {
      "searchkey": {
        "type": "query"
      },
      "Submit": "搜索"
    },
    "rules": {
      "wrapContainer": {
        "selector": "body > div.container > div > div > ul > li"
      },
      "infomation": {
        "bookName": {
          "selector": "span.s2 > a"
        },
        "author": {
          "selector": "span.s4"
        },
        "pathname": {
          "selector": "span.s2 > a"
        },
        "categories": {
          "selector": "span.s1"
        },
        "latestChapter": {
          "selector": "span.s3"
        }
      }
    }
  },
  "catalogs": {
    "rules": {
      "wrapContainer": {
        "selector": "div:nth-child(4) > ul > li > a"
      },
      "pagination": {
        "selector": "#indexselect > option"
      },
      "infomation": {
        "bookName": {
          "selector": "meta[property=\"og:novel:book_name\"]"
        },
        "author": {
          "selector": "meta[property=\"og:novel:author\"]"
        },
        "image": {
          "selector": "meta[property=\"og:image\"]"
        },
        "categories": {
          "selector": "meta[property=\"og:novel:category\"]"
        },
        "latestChapter": {
          "selector": "meta[property=\"og:novel:lastest_chapter_name\"]"
        },
        "latestUpdateTime": {
          "selector": "meta[property=\"og:novel:update_time\"]"
        },
        "description": {
          "selector": "meta[name=\"description\"]"
        }
      }
    }
  },
  "content": {
    "rules": {
      "wrapContainer": {
        "selector": "#content"
      },
      "titleContainer": {
        "selector": ".title"
      },
      "paragraphTagClosed": true,
      "filterTxt": "\\(本章完\\)",
      "pagination": {
        "selector": "#next_url"
      }
    }
  }
}
export default rule
