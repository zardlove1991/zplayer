/**
 * 顶点小说 (www.wxsy.net) 规则书源 — 移植自 so-novel (freeok/so-novel) main.json
 *
 * 目录页: https://www.wxsy.net/novel/{id}/chapter_1.html （select 下拉分页）
 * 正文: .row-detail > div > div 为 qsbs base64 脚本，handler.decodeQsbsBase64 解码；
 *       filterTag 需删除 h3/div/广告 p[style=font-size:12px;]。
 * 注意：so-novel 标注搜索/详情/章节有限流；so-novel toc.list 的 @js 隐藏目录处理未移植
 * （目录可能含少量隐藏 li，引擎对分页失败宽容）。
 */
import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  "name": "顶点小说",
  "origin": "https://www.wxsy.net",
  "search": {
    "pathname": "/search.html",
    "method": "post",
    "queryType": "FormData",
    "query": {
      "s": {
        "type": "query"
      }
    },
    "rules": {
      "wrapContainer": {
        "selector": "body > div.container > div:nth-child(1) > div > ul > li"
      },
      "infomation": {
        "bookName": {
          "selector": "span.s2 > a"
        },
        "author": {
          "selector": "span.s3 > a"
        },
        "pathname": {
          "selector": "span.s2 > a"
        },
        "categories": {
          "selector": "span.s1"
        },
        "latestChapter": {
          "selector": "span.s4 > a"
        }
      }
    }
  },
  "catalogs": {
    "urlTemplate": "https://www.wxsy.net/novel/%s/chapter_1.html",
    "idRegex": "novel/(\\d+)",
    "rules": {
      "wrapContainer": {
        "selector": ".biqunaicc > div:nth-child(2) > div > ul > li > a"
      },
      "pagination": {
        "selector": ".biqunaicc > div:nth-child(2) > div > div:nth-child(2) > select > option"
      },
      "infomation": {
        "bookName": {
          "selector": "meta[property=\"og:novel:book_name\"]"
        },
        "author": {
          "selector": "meta[property=\"og:novel:author\"]"
        },
        "image": {
          "selector": ".imgbox > img",
          "type": "element",
          "attr": "src"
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
        "selector": ".row-detail > div > div"
      },
      "titleContainer": {
        "selector": "h3"
      },
      "paragraphTagClosed": true,
      "filterTxt": "请勿开启浏览器阅读模式，否则将导致章节内容缺失及无法阅读下一章。|\\(本章完\\)",
      "filterTag": "h3, div, p[style=font-size:12px;]",
      "pagination": {
        "selector": ".row.row-detail > div > div > div:nth-child(2) > a:nth-child(4)"
      }
    },
    "handler": {
      "decodeQsbsBase64": true
    }
  }
}
export default rule
