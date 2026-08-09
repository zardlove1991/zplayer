/**
 * 燃文小说网 (www.ranwen8.cc) 规则书源 — 移植自 so-novel (freeok/so-novel) main.json
 *
 * 目录页: https://www.ranwen8.cc/book/{id}/index_1.html （select 下拉分页）
 * 正文: #htmlContent 为 qsbs base64 脚本，handler.decodeQsbsBase64 解码。
 * 封面 meta[og:image] 为相对路径，subPath: true 拼接 origin。
 */
import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  "name": "燃文小说网",
  "origin": "https://www.ranwen8.cc",
  "search": {
    "pathname": "/search.html",
    "method": "post",
    "queryType": "FormData",
    "query": {
      "submit": "搜索",
      "s": {
        "type": "query"
      }
    },
    "rules": {
      "wrapContainer": {
        "selector": "body > div.padding > div > table > tr"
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
          "selector": "td:nth-child(2) > a"
        }
      }
    }
  },
  "catalogs": {
    "urlTemplate": "https://www.ranwen8.cc/book/%s/index_1.html",
    "idRegex": "book/(\\d+)",
    "rules": {
      "wrapContainer": {
        "selector": "body > div:nth-child(4) > div > ul > li > a"
      },
      "pagination": {
        "selector": "body > div:nth-child(4) > div > div > select > option"
      },
      "infomation": {
        "bookName": {
          "selector": "meta[property=\"og:title\"]"
        },
        "author": {
          "selector": "#info > h1 > small > a"
        },
        "image": {
          "selector": "meta[property=\"og:image\"]",
          "subPath": true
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
        "selector": "#htmlContent"
      },
      "titleContainer": {
        "selector": "#jsnc_l > div > h1"
      },
      "paragraphTag": "<br>+",
      "filterTxt": "首发：~小÷说◎网】，♂小÷说◎网】，",
      "pagination": {
        "selector": "#link-next"
      }
    },
    "handler": {
      "decodeQsbsBase64": true
    }
  }
}
export default rule
