/**
 * 笔尖中文 (www.xbiquwk.com) 规则书源 — 移植自 so-novel (freeok/so-novel) main.json
 *
 * 杰奇 CMS：书页 http://www.xbiquwk.com/{bookId}/ 即目录页（#list > dl > dd > a）。
 *
 * ⚠️ 明文 HTTP 源：APP 端 iOS ATS / Android 9+ cleartext 会拦截，H5 走 /__proxy/ 可正常。
 * so-novel 无标注，搜索可用性未验证；https 实测不可达。
 */
import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  "name": "笔尖中文",
  "origin": "http://www.xbiquwk.com",
  "search": {
    "pathname": "/modules/article/search.php",
    "method": "post",
    "queryType": "FormData",
    "query": {
      "searchkey": {
        "type": "query"
      }
    },
    "rules": {
      "wrapContainer": {
        "selector": "#wrapper > table > tr"
      },
      "infomation": {
        "bookName": {
          "selector": "td:nth-child(1) > a"
        },
        "author": {
          "selector": "td:nth-child(3)"
        },
        "pathname": {
          "selector": "td:nth-child(1) > a"
        },
        "latestChapter": {
          "selector": "td:nth-child(2)"
        }
      }
    }
  },
  "catalogs": {
    "urlTemplate": "http://www.xbiquwk.com/%s/",
    "idRegex": "xbiquwk\\.com/(.*?)/",
    "rules": {
      "wrapContainer": {
        "selector": "#list > dl > dd > a"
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
        "selector": ".bookname > h1"
      },
      "paragraphTag": "<br>+",
      "filterTxt": "<!--.*?-->|喜欢.+请大家收藏：.+|\\(本章完\\)"
    }
  }
}
export default rule
