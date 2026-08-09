/**
 * 悠久小说网 (www.ujxsw.org) 规则书源 — 移植自 so-novel (freeok/so-novel) main.json
 *
 * 目录页: http://www.ujxsw.org/read/{id}/ ，详情页 #readerlist 取章节。
 *
 * ⚠️ 明文 HTTP 源：APP 端 iOS ATS / Android 9+ cleartext 会拦截（uni.request 报
 * "request:fail"），H5 走 vite /__proxy/ 代理可正常。so-novel 标注"下载速度快"，
 * 搜索可用性未验证；https 实测不可达。
 */
import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  "name": "悠久小说网",
  "origin": "http://www.ujxsw.org",
  "search": {
    "pathname": "/searchbooks.php",
    "method": "post",
    "queryType": "FormData",
    "query": {
      "searchkey": {
        "type": "query"
      }
    },
    "rules": {
      "wrapContainer": {
        "selector": "#main > div.shuku_list > div.shulist > ul"
      },
      "infomation": {
        "bookName": {
          "selector": "li.three > a"
        },
        "author": {
          "selector": "li.four > a"
        },
        "pathname": {
          "selector": "li.three > a"
        },
        "categories": {
          "selector": "li.two"
        },
        "latestChapter": {
          "selector": "li.three > span > a"
        }
      }
    }
  },
  "catalogs": {
    "urlTemplate": "http://www.ujxsw.org/read/%s/",
    "idRegex": "book/(.*?)/",
    "rules": {
      "wrapContainer": {
        "selector": "#readerlist > ul > li > a"
      },
      "infomation": {
        "bookName": {
          "selector": "#maininfo > div.coverecom.w_770.left > div.tabstit > a:nth-child(4)"
        },
        "author": {
          "selector": "#bookinfo > div.bookright > div.d_title > h1 > em > a"
        },
        "image": {
          "selector": "#bookimg > a > img",
          "type": "element",
          "attr": "src"
        },
        "categories": {
          "selector": "#count > span:nth-child(1)"
        },
        "latestChapter": {
          "selector": "#bookinfo > div.bookright > div.new > span.new_t > a"
        },
        "latestUpdateTime": {
          "selector": "#bookinfo > div.bookright > div.new > span.new_p"
        },
        "description": {
          "selector": "#bookintro"
        }
      }
    }
  },
  "content": {
    "rules": {
      "wrapContainer": {
        "selector": "#mlfy_main_text > div.read-content > p"
      },
      "titleContainer": {
        "selector": "#mlfy_main_text > h3"
      },
      "paragraphTag": "<br>+",
      "filterTxt": "【悠久小説網ωωω.ＵＪХＳw.ｎｅｔ】，免费小说无弹窗免费阅读！|佰度搜索 【悠久小說網 ＷＷＷ.ＵＪХＳw．ＮＥＴ】 全集TXT电子书免费下载！|《.*》悠久小说网全文字更新,牢记网址:www.ujxsw.org|1秒记住网："
    }
  }
}
export default rule
