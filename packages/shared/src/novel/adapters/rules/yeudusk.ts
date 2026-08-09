/**
 * 阅读库 (www.yeudusk.com) 规则书源 — 移植自 so-novel (freeok/so-novel) main.json
 *
 * 搜索为 GET（q=%s 在 query）；目录页 http://www.yeudusk.com/html/0/{id}/ 。
 *
 * ⚠️ 明文 HTTP 源：APP 端 iOS ATS / Android 9+ cleartext 会拦截，H5 走 /__proxy/ 可正常。
 * so-novel 无标注，搜索可用性未验证；https 实测不可达。
 */
import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  "name": "阅读库",
  "origin": "http://www.yeudusk.com",
  "search": {
    "pathname": "/modules/article/search.php",
    "method": "get",
    "query": {
      "q": {
        "type": "query"
      }
    },
    "rules": {
      "wrapContainer": {
        "selector": "#jieqi_page_contents > div > div:nth-child(2)"
      },
      "infomation": {
        "bookName": {
          "selector": "div:nth-child(1) > span > a"
        },
        "author": {
          "selector": "div:nth-child(2) > span:nth-child(2)"
        },
        "pathname": {
          "selector": "div:nth-child(1) > span > a"
        },
        "categories": {
          "selector": "div:nth-child(2) > span:nth-child(4)"
        },
        "latestChapter": {
          "selector": "div:nth-child(4) > span:nth-child(2) > a"
        }
      }
    }
  },
  "catalogs": {
    "urlTemplate": "http://www.yeudusk.com/html/0/%s/",
    "idRegex": "book/(.*?)/",
    "rules": {
      "wrapContainer": {
        "selector": "ul > li > a"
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
          "selector": "#content > div:nth-child(4) > h3"
        },
        "latestUpdateTime": {
          "selector": "#content > div.divbox.cf > div:nth-child(2) > div:nth-child(3) > div.tabcontent > div:nth-child(2) > table > tbody > tr:nth-child(1) > td:nth-child(3)"
        },
        "description": {
          "selector": "#content > div.divbox.cf > div:nth-child(2) > div:nth-child(3) > div.tabcontent > div:nth-child(1) > div"
        }
      }
    }
  },
  "content": {
    "rules": {
      "wrapContainer": {
        "selector": "#clickeye_content"
      },
      "titleContainer": {
        "selector": "#cont > h1"
      },
      "paragraphTag": "<br>+",
      "filterTxt": "\\(阅读库\\s?www\\.yeudusk\\.com\\)|阅读库 www.yeudusk.comyeudusk www.yeudusk.com|《.+》阅读库全文字更新,牢记网址:www\\.yeudusk\\.com"
    }
  }
}
export default rule
