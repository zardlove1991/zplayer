/**
 * 书海阁小说网 (www.shuhaige.net) 规则书源 — 移植自 so-novel (freeok/so-novel) main.json
 *
 * 搜索: POST https://www.shuhaige.net/search.html  {searchkey, searchtype} + Cookie
 * 书页即目录页（dl > dt:nth-of-type(2) ~ dd > a）。
 *
 * 注意：so-novel 标注搜索过快会限流丢包（Unexpected end of file from server），
 * 聚合搜索单个源 8s 超时可能命中；详情/阅读稳定。
 */
import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  "name": "书海阁小说网",
  "origin": "https://www.shuhaige.net",
  "search": {
    "pathname": "/search.html",
    "method": "post",
    "queryType": "FormData",
    "query": {
      "searchkey": {
        "type": "query"
      },
      "searchtype": "all"
    },
    "cookies": "waf_sc=''; HMACCOUNT=''",
    "rules": {
      "wrapContainer": {
        "selector": "#sitembox > dl"
      },
      "infomation": {
        "bookName": {
          "selector": "dd > h3 > a"
        },
        "author": {
          "selector": "dd:nth-child(3) > span:nth-child(1)"
        },
        "pathname": {
          "selector": "dd > h3 > a"
        },
        "categories": {
          "selector": "dd:nth-child(3) > span:nth-child(3)"
        },
        "latestChapter": {
          "selector": "dd:nth-child(5) > a"
        }
      }
    }
  },
  "catalogs": {
    "rules": {
      "wrapContainer": {
        "selector": "dl > dt:nth-of-type(2) ~ dd > a"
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
          "selector": "meta[property=\"og:novel:latest_chapter_name\"]"
        },
        "latestUpdateTime": {
          "selector": "meta[property=\"og:novel:update_time\"]"
        },
        "description": {
          "selector": "#intro > p:nth-child(1)"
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
        "selector": ".bookname > h1"
      },
      "paragraphTagClosed": true,
      "filterTxt": "本小章还未完，请点击下一页继续阅读后面精彩内容！|小主，这个章节后面还有哦，请点击下一页继续阅读，后面更精彩！|这章没有结束，请点击下一页继续阅读！|喜欢(.+?)请大家收藏：\\(([^)]+)\\)\\1书海阁小说网更新速度全网最快。|\\(本章完\\)",
      "filterTag": ".bottem2, hr, script, table",
      "pagination": {
        "selector": "#pager_next"
      }
    }
  }
}
export default rule
