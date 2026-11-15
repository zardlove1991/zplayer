// packages/shared/src/torrent-search/__tests__/web-rule.test.ts
// 网页源规则引擎（web-rule.ts）单测：JSON 引擎（磁力口袋形态）与 HTML 引擎（U9A9 形态）
// 的解析契约 / expandSearchUrl 模板展开 / parseSizeText 体积解析 / 两跳懒解析 /
// POST payload 编码（form 编码一次 / json 原文 / headers 模板）/ 解析口径（listPointer
// 落空 / 空体 / 秒时间戳 / seeders=0）/ 两跳 POST 透传 /
// 纸鸢磁力 regulars.json 导入转换 / 每源截断 / 错误 kind 分型 / 相对链接自动拼 baseURL。
// 夹具按公开协议形态构造（站点为虚构域名），标题全部中性化。
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../core'
import { setPlatformHttp } from '../../core'
import { expandSearchUrl, parseRegularsJson, parseSizeText, resolveWebMagnet, searchWeb } from '../web-rule'
import type { TorrentEngineRule } from '../types'

// ─────────────────────────── 夹具 ───────────────────────────

const HEX_JSON = '0123456789abcdef0123456789abcdef01234567'
const HEX_MAGNET_RAW = '0123456789ABCDEF0123456789ABCDEF01234567' // magnet 里的大写形态
const HEX_LOWER = HEX_MAGNET_RAW.toLowerCase()
const HEX_DETAIL = 'ffffffffffffffffffffffffffffffffffffffff'

/** JSON 引擎（磁力口袋契约）：listPointer 点路径 + itemFields 点路径 + magnet template */
const JSON_RULE: TorrentEngineRule = {
  searchPath: '/clkd/api/search?keyword=%SearchKey%&page=%Page%&size=20',
  parser: {
    responseType: 'json',
    listPointer: 'data.list',
    itemFields: {
      title: { src: 'torrentName' },
      magnet: { src: 'hashInfo', template: 'magnet:?xt=urn:btih:%value%' },
      size: { src: 'torrentSize' },
      date: { src: 'createTime' },
    },
  },
}

/** HTML 引擎（U9A9 契约）：tr 列表；标题锚点内文即完整名（带高亮 span），体积在 title 属性里 */
const HTML_RULE: TorrentEngineRule = {
  searchPath: '/search?keyword=%SearchKey%',
  parser: {
    responseType: 'html',
    listPointer: 'tr',
    itemFields: {
      title: { src: 'a[title]', action: 'text' },
      magnet: { src: 'a[href^="magnet:"]', action: 'attr:href' },
      size: { src: 'a[title]', action: 'attr:title' },
    },
  },
}

const U9A9_HTML = [
  '<table>',
  '<tr><th>表头</th></tr>',
  '<tr>',
  `<td><a href="/view/2/${HEX_LOWER}" title="[MP4/663MB] 测试影片 第一季">[MP4/663MB] 测<span style="color:red;">试</span>影片 第一季</a></td>`,
  `<td><a href="magnet:?xt=urn:btih:${HEX_MAGNET_RAW}&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce">下载</a></td>`,
  '</tr>',
  '</table>',
].join('')

// ─────────────────────────── HTTP 桩 ───────────────────────────

class FakeHttpClient implements HttpClient {
  requestImpl: (options: HttpRequestOptions) => Promise<HttpResponse<any>> = async () => ({ data: {}, statusCode: 200 })
  lastUrl = ''

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    this.lastUrl = options.url
    return this.requestImpl(options)
  }

  async get<T = any>(url: string, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'GET', ...opts })).data
  }

  async post<T = any>(url: string, data?: any, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'POST', data, ...opts })).data
  }
}

const fake = new FakeHttpClient()

beforeEach(() => {
  setActivePinia(createPinia())
  setPlatformHttp({
    client: fake,
    proxyUrl: (u: string) => u,
    proxyResourceUrl: (u: string) => u,
  })
  fake.requestImpl = async () => ({ data: {}, statusCode: 200 })
  fake.lastUrl = ''
})

// ─────────────────────────── JSON 引擎 ───────────────────────────

describe('searchWeb JSON 引擎（磁力口袋契约）', () => {
  it('模板展开 + 点路径提取 + %value% template 拼磁力 + 去高亮标记', async () => {
    fake.requestImpl = async () => ({
      data: {
        code: 200,
        data: {
          list: [
            {
              torrentName: '测试剧集<em class=\'highlight\'>关</em>键词',
              hashInfo: HEX_JSON,
              torrentSize: 443482261,
              createTime: '2025-03-09T03:34:43.000+00:00',
            },
          ],
        },
      },
      statusCode: 200,
    })
    const results = await searchWeb(
      { rule: JSON_RULE, baseURL: 'https://magnet-json.test', sourceId: 'web-json', sourceName: '磁力口袋' },
      '测试关键词',
    )
    // 模板展开：关键词 encodeURIComponent + 页码 1
    expect(fake.lastUrl).toBe('https://magnet-json.test/clkd/api/search?keyword=%E6%B5%8B%E8%AF%95%E5%85%B3%E9%94%AE%E8%AF%8D&page=1&size=20')
    expect(results).toHaveLength(1)
    // 标题去 <em> 高亮标记
    expect(results[0].name).toBe('测试剧集关键词')
    expect(results[0].name).not.toContain('<em')
    // hashInfo 经 %value% template 拼装
    expect(results[0].magnetURI).toBe(`magnet:?xt=urn:btih:${HEX_JSON}`)
    expect(results[0].infoHash).toBe(HEX_JSON)
    expect(results[0].infoHash).toMatch(/^[0-9a-f]{40}$/)
    // 纯数字体积按 bytes
    expect(results[0].size).toBe(443482261)
    // RFC3339 → "YYYY-MM-DD HH:mm" 展示形态（时区相关，只锁形态）
    expect(results[0].publishedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(results[0].downloadable).toBe(true)
  })
})

// ─────────────────────────── HTML 引擎 ───────────────────────────

describe('searchWeb HTML 引擎（U9A9 契约）', () => {
  it('表头行丢弃 / attr 提取 / magnet tr= 原样 / infoHash 小写 / 高亮 span 扁平化', async () => {
    fake.requestImpl = async () => ({ data: U9A9_HTML, statusCode: 200 })
    const results = await searchWeb(
      { rule: HTML_RULE, baseURL: 'https://magnet-html.test', sourceId: 'web-html', sourceName: '网页源甲' },
      '测试影片',
    )
    // 表头行（<th> 无 a[title]）提取不出标题被丢
    expect(results).toHaveLength(1)
    // 标题锚点内文（含高亮 span）textContent 扁平化：span 剥除后文本连贯
    expect(results[0].name).toBe('[MP4/663MB] 测试影片 第一季')
    expect(results[0].name).not.toContain('<span')
    // magnet href 原样（scheme 链接不拼 baseURL，tr= 参数保留）
    expect(results[0].magnetURI)
      .toBe(`magnet:?xt=urn:btih:${HEX_MAGNET_RAW}&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce`)
    // magnet 里的大写 hash 归一为小写 40 hex
    expect(results[0].infoHash).toBe(HEX_LOWER)
    // size 从 title 属性解析：663MB → bytes
    expect(results[0].size).toBe(695205888)
    expect(results[0].downloadable).toBe(true)
  })
})

// ─────────────────────────── expandSearchUrl ───────────────────────────

describe('expandSearchUrl', () => {
  const RULE: TorrentEngineRule = {
    searchPath: '/s?q=%SearchKey%&p=%Page%',
    parser: { listPointer: '.r', itemFields: { title: { src: '.t' } } },
  }

  it('%SearchKey% encodeURIComponent 编码 + %Page% 钳位 ≥1', () => {
    expect(expandSearchUrl(RULE, 'https://base.test', '庆 余年'))
      .toBe('https://base.test/s?q=%E5%BA%86%20%E4%BD%99%E5%B9%B4&p=1')
    expect(expandSearchUrl(RULE, 'https://base.test', 'kw', 0))
      .toBe('https://base.test/s?q=kw&p=1')
    expect(expandSearchUrl(RULE, 'https://base.test', 'kw', -3))
      .toBe('https://base.test/s?q=kw&p=1')
    expect(expandSearchUrl(RULE, 'https://base.test', 'kw', 3))
      .toBe('https://base.test/s?q=kw&p=3')
  })

  it('相对路径拼 baseURL；绝对 URL 原样使用', () => {
    const absRule: TorrentEngineRule = {
      searchPath: 'https://other.test/search?q=%SearchKey%',
      parser: { listPointer: '.r', itemFields: { title: { src: '.t' } } },
    }
    expect(expandSearchUrl(RULE, 'https://base.test', 'kw')).toBe('https://base.test/s?q=kw&p=1')
    expect(expandSearchUrl(absRule, 'https://base.test', 'kw')).toBe('https://other.test/search?q=kw')
  })

  it('空关键词（含纯空白）抛 config kind', () => {
    expect(() => expandSearchUrl(RULE, 'https://base.test', '')).toThrow(expect.objectContaining({ kind: 'config' }))
    expect(() => expandSearchUrl(RULE, 'https://base.test', '   ')).toThrow(expect.objectContaining({ kind: 'config' }))
  })
})

// ─────────────────────────── parseSizeText ───────────────────────────

describe('parseSizeText', () => {
  it('单位文本 → bytes（MB/GB 大小写与空格容忍）', () => {
    expect(parseSizeText('663MB')).toBe(663 * 1024 * 1024)
    expect(parseSizeText('4.4 GB')).toBe(Math.round(4.4 * 1024 ** 3))
    expect(parseSizeText('512KB')).toBe(512 * 1024)
    expect(parseSizeText('1.5GB')).toBe(Math.round(1.5 * 1024 ** 3))
  })

  it('混合文本防误抓（MP4 不当单位）；纯数字按 bytes；垃圾输入 undefined', () => {
    // 「MP4」前无数字不被当单位，取到 663MB
    expect(parseSizeText('[MP4/663MB] 长标题')).toBe(663 * 1024 * 1024)
    // 纯数字（上游直接给 bytes）
    expect(parseSizeText('443482261')).toBe(443482261)
    expect(parseSizeText('abc')).toBeUndefined()
    expect(parseSizeText('0')).toBeUndefined()
  })
})

// ─────────────────────────── resolveWebMagnet 两跳 ───────────────────────────

describe('resolveWebMagnet 两跳懒解析', () => {
  const RULE_2HOP: TorrentEngineRule = {
    searchPath: '/s?q=%SearchKey%',
    parser: {
      responseType: 'html',
      listPointer: '.row',
      itemFields: {
        title: { src: '.t' },
        detailLink: { src: 'a.detail', action: 'attr:href' },
      },
      nextStep: {
        request: { url: '%detailLink%' },
        parser: { itemFields: { magnet: { src: '#m_link', action: 'attr:value' } } },
      },
    },
  }

  it('搜索 → 详情页第二响应提取 magnet（相对详情链接自动拼 baseURL）', async () => {
    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/detail/')) {
        return {
          data: `<html><body><input id="m_link" value="magnet:?xt=urn:btih:${HEX_DETAIL}"></body></html>`,
          statusCode: 200,
        }
      }
      return {
        data: '<div class="row"><div class="t">两跳测试条目</div><a class="detail" href="/detail/1">详情</a></div>',
        statusCode: 200,
      }
    }
    const results = await searchWeb(
      { rule: RULE_2HOP, baseURL: 'https://site.test', sourceId: 'web-2hop', sourceName: '两跳源' },
      'kw',
    )
    expect(results).toHaveLength(1)
    expect(results[0].pageUrl).toBe('https://site.test/detail/1')
    // 有 nextStep + pageUrl 即视为可下载（懒解析兜底）
    expect(results[0].downloadable).toBe(true)
    // 第二响应：详情页 input#m_link 的 value
    const magnet = await resolveWebMagnet(
      { rule: RULE_2HOP, baseURL: 'https://site.test' },
      { pageUrl: 'https://site.test/detail/1' },
    )
    expect(magnet).toBe(`magnet:?xt=urn:btih:${HEX_DETAIL}`)
  })

  it('无 pageUrl → null（不发请求）', async () => {
    const magnet = await resolveWebMagnet({ rule: RULE_2HOP, baseURL: 'https://site.test' }, {})
    expect(magnet).toBeNull()
    expect(fake.lastUrl).toBe('')
  })

  it('nextStep 抓取失败（network 抛错）→ 如实返回 null', async () => {
    fake.requestImpl = async () => {
      throw new Error('ECONNREFUSED')
    }
    const magnet = await resolveWebMagnet(
      { rule: RULE_2HOP, baseURL: 'https://site.test' },
      { pageUrl: 'https://site.test/detail/1' },
    )
    expect(magnet).toBeNull()
  })
})

// ─────────────────────────── parseRegularsJson ───────────────────────────

describe('parseRegularsJson（纸鸢磁力规则包导入）', () => {
  const REGULARS_ENTRY = {
    engineName: '规则源甲',
    engineUrl: 'https://regular-one.test',
    stepConfig: {
      request: { url: '/s?q=%SearchKey%', headers: { 'User-Agent': 'REG-UA', 'X-Custom': 'v1' } },
      parser: {
        responseType: 'html',
        listPointer: '.r',
        itemFields: {
          title: { src: '.t' },
          magnet: { src: 'a[href^=magnet]', action: 'attr:href' },
        },
        nextStep: {
          request: { url: '%detailLink%' },
          parser: { itemFields: { magnet: { src: '#m_link', action: 'attr:value' } } },
        },
      },
    },
  }

  it('configName/regulars 数组：合法与 disable 条目导入，isExternalEngine 跳过', () => {
    const parsed = parseRegularsJson(JSON.stringify({
      configName: '测试规则包',
      regulars: [
        REGULARS_ENTRY,
        {
          engineName: '外部跳转源',
          engineUrl: 'https://external.test',
          isExternalEngine: true,
          stepConfig: { request: { url: '/s' }, parser: { itemFields: { title: { src: '.t' } } } },
        },
        {
          engineName: '停用源',
          engineUrl: 'https://regular-two.test',
          engineStatus: 'disable',
          stepConfig: { request: { url: '/s?q=%SearchKey%' }, parser: { listPointer: '.r', itemFields: { title: { src: '.t' } } } },
        },
      ],
    }))
    expect(parsed).toHaveLength(2)
    // id 统一 pm- 前缀
    expect(parsed[0].id).toMatch(/^pm-/)
    expect(parsed[1].id).toMatch(/^pm-/)
    expect(parsed[0].name).toBe('规则源甲')
    expect(parsed[0].baseURL).toBe('https://regular-one.test')
    expect(parsed[0].enabled).toBe(true)
    // headers 键小写归一
    expect(parsed[0].rule.headers).toEqual({ 'user-agent': 'REG-UA', 'x-custom': 'v1' })
    // nextStep 原样保留（两跳配置不丢）
    expect(parsed[0].rule.parser.nextStep?.request?.url).toBe('%detailLink%')
    expect(parsed[0].rule.parser.nextStep?.parser?.itemFields.magnet).toMatchObject({ src: '#m_link', action: 'attr:value' })
    // engineStatus 'disable' → enabled: false（仍导入，交给用户开关）
    expect(parsed[1].name).toBe('停用源')
    expect(parsed[1].enabled).toBe(false)
  })

  it('非 JSON 抛 parse kind', () => {
    expect(() => parseRegularsJson('not-json{{{')).toThrow(expect.objectContaining({ kind: 'parse' }))
  })

  it('engineUrl 缺失条目跳过', () => {
    const parsed = parseRegularsJson(JSON.stringify({
      regulars: [{
        engineName: '无地址源',
        stepConfig: { request: { url: '/s' }, parser: { itemFields: { title: { src: '.t' } } } },
      }],
    }))
    expect(parsed).toEqual([])
  })
})

// ─────────────────────────── 截断与错误分型 ───────────────────────────

describe('searchWeb 每源截断', () => {
  it('35 条 item 只返回前 30 条（WEB_MAX_RESULTS）', async () => {
    fake.requestImpl = async () => ({
      data: {
        code: 200,
        data: {
          list: Array.from({ length: 35 }, (_, i) => ({ torrentName: `截断条目${i}` })),
        },
      },
      statusCode: 200,
    })
    const results = await searchWeb(
      { rule: JSON_RULE, baseURL: 'https://magnet-json.test', sourceId: 'web-truncate', sourceName: '截断源' },
      'kw',
    )
    expect(results).toHaveLength(30)
  })
})

describe('searchWeb 错误 kind 分型', () => {
  it('baseURL 空 → config；HTTP 403 → http；network 抛错 → network', async () => {
    await expect(searchWeb(
      { rule: JSON_RULE, baseURL: '  ', sourceId: 's', sourceName: 'S' },
      'kw',
    )).rejects.toThrow(expect.objectContaining({ kind: 'config' }))

    fake.requestImpl = async () => ({ data: 'forbidden', statusCode: 403 })
    await expect(searchWeb(
      { rule: JSON_RULE, baseURL: 'https://magnet-json.test', sourceId: 's', sourceName: 'S' },
      'kw',
    )).rejects.toThrow(expect.objectContaining({ kind: 'http' }))

    fake.requestImpl = async () => {
      throw new Error('dns fail')
    }
    await expect(searchWeb(
      { rule: JSON_RULE, baseURL: 'https://magnet-json.test', sourceId: 's', sourceName: 'S' },
      'kw',
    )).rejects.toThrow(expect.objectContaining({ kind: 'network' }))
  })

  it('json 引擎返回 HTML 错误页 → parse 错误（死源/劫持如实暴露，不静默 0 条）；html 引擎缺 listPointer → parse', async () => {
    // JSON 引擎收到非 JSON（错误页/空体）→ normalizeResponseBody 上抛 parse（回退可观察）
    fake.requestImpl = async () => ({ data: '<html><body>502 Bad Gateway</body></html>', statusCode: 200 })
    await expect(searchWeb(
      { rule: JSON_RULE, baseURL: 'https://magnet-json.test', sourceId: 's', sourceName: 'S' },
      'kw',
    )).rejects.toThrow(expect.objectContaining({ kind: 'parse' }))

    // parse 分型也覆盖规则结构错误：HTML 响应但没有 listPointer
    const noPointerRule: TorrentEngineRule = {
      searchPath: '/s?q=%SearchKey%',
      parser: { responseType: 'html', itemFields: { title: { src: '.t' } } },
    }
    await expect(searchWeb(
      { rule: noPointerRule, baseURL: 'https://magnet-html.test', sourceId: 's', sourceName: 'S' },
      'kw',
    )).rejects.toThrow(expect.objectContaining({ kind: 'parse' }))
  })
})

// ─────────────────────────── 相对链接拼 baseURL ───────────────────────────

describe('相对 href 自动拼 baseURL', () => {
  it("detailLink attr:href '/d/1' → pageUrl 'https://base.test/d/1'", async () => {
    const relRule: TorrentEngineRule = {
      searchPath: '/s?q=%SearchKey%',
      parser: {
        responseType: 'html',
        listPointer: '.row',
        itemFields: {
          title: { src: '.t' },
          detailLink: { src: 'a.detail', action: 'attr:href' },
        },
      },
    }
    fake.requestImpl = async () => ({
      data: '<div class="row"><div class="t">相对链接条目</div><a class="detail" href="/d/1">详情</a></div>',
      statusCode: 200,
    })
    const results = await searchWeb(
      { rule: relRule, baseURL: 'https://base.test', sourceId: 'web-rel', sourceName: '相对源' },
      'kw',
    )
    expect(results).toHaveLength(1)
    expect(results[0].pageUrl).toBe('https://base.test/d/1')
    // 无 magnet / 无 nextStep：如实不可下载
    expect(results[0].downloadable).toBe(false)
  })
})

// ─────────────────────────── POST payload 编码（P1-1） ───────────────────────────

describe('searchWeb POST payload 编码', () => {
  it('form 形态：关键词由 URLSearchParams 编码一次（非 %25 双编码）+ %Page% 展开 + content-type', async () => {
    const rule: TorrentEngineRule = {
      searchPath: '/s',
      method: 'POST',
      payloadType: 'form',
      payloadTemplate: '{"search":"%SearchKey%","page":%Page%}',
      parser: { responseType: 'json', listPointer: 'data.list', itemFields: { title: { src: 'name' } } },
    }
    let captured: HttpRequestOptions | undefined
    fake.requestImpl = async (opts) => {
      captured = opts
      return { data: { data: { list: [{ name: '表单条目' }] } }, statusCode: 200 }
    }
    const results = await searchWeb(
      { rule, baseURL: 'https://post-form.test', sourceId: 's', sourceName: 'S' },
      '庆余年',
    )
    expect(results).toHaveLength(1)
    expect(captured?.method).toBe('POST')
    // 旧实现先 encodeURIComponent 再进 URLSearchParams，会把 % 再编成 %25（中文必 0 结果）
    expect(captured?.data).toBe('search=%E5%BA%86%E4%BD%99%E5%B9%B4&page=1')
    expect(captured?.headers?.['content-type']).toBe('application/x-www-form-urlencoded')
  })

  it('json 形态（payloadType 缺省）：关键词原文写入 body（含引号经 JSON 转义不破坏结构）', async () => {
    const rule: TorrentEngineRule = {
      searchPath: '/s',
      method: 'POST',
      payloadTemplate: '{"search":"%SearchKey%","size":20}',
      parser: { responseType: 'json', listPointer: 'data.list', itemFields: { title: { src: 'name' } } },
    }
    let captured: HttpRequestOptions | undefined
    fake.requestImpl = async (opts) => {
      captured = opts
      return { data: { data: { list: [{ name: 'json 条目' }] } }, statusCode: 200 }
    }
    await searchWeb(
      { rule, baseURL: 'https://post-json.test', sourceId: 's', sourceName: 'S' },
      'a"b',
    )
    expect(captured?.method).toBe('POST')
    expect(captured?.headers?.['content-type']).toBe('application/json')
    const body = JSON.parse(String(captured?.data))
    // 关键词是「原文」而非 URL 编码形态（json 上游按原文匹配）
    expect(body.search).toBe('a"b')
    expect(body.size).toBe(20)
  })

  it('headers 模板：referer 里的 %SearchKey% 以 URL 编码形态展开', async () => {
    const rule: TorrentEngineRule = {
      searchPath: '/s?q=%SearchKey%',
      headers: { referer: 'https://x.test/search?word=%SearchKey%' },
      parser: { responseType: 'json', listPointer: 'data.list', itemFields: { title: { src: 'name' } } },
    }
    let captured: HttpRequestOptions | undefined
    fake.requestImpl = async (opts) => {
      captured = opts
      return { data: { data: { list: [] } }, statusCode: 200 }
    }
    await searchWeb(
      { rule, baseURL: 'https://header-tpl.test', sourceId: 's', sourceName: 'S' },
      '庆余年',
    )
    expect(captured?.headers?.referer).toBe('https://x.test/search?word=%E5%BA%86%E4%BD%99%E5%B9%B4')
  })
})

// ─────────────────────────── 解析口径修正 ───────────────────────────

describe('searchWeb 解析口径修正', () => {
  it('JSON listPointer 落空（嵌套路径写错）→ parse 错误（规则错误不静默 0 条）', async () => {
    const rule: TorrentEngineRule = {
      searchPath: '/s',
      parser: { responseType: 'json', listPointer: 'data.none', itemFields: { title: { src: 'name' } } },
    }
    fake.requestImpl = async () => ({ data: { data: { list: [] } }, statusCode: 200 })
    await expect(searchWeb(
      { rule, baseURL: 'https://json-miss.test', sourceId: 's', sourceName: 'S' },
      'kw',
    )).rejects.toThrow(expect.objectContaining({ kind: 'parse' }))
  })

  it('html 引擎返回空体 → parse 错误（站点失效/被拦截如实暴露）', async () => {
    const rule: TorrentEngineRule = {
      searchPath: '/s',
      parser: { responseType: 'html', listPointer: '.row', itemFields: { title: { src: '.t' } } },
    }
    fake.requestImpl = async () => ({ data: '', statusCode: 200 })
    await expect(searchWeb(
      { rule, baseURL: 'https://empty-html.test', sourceId: 's', sourceName: 'S' },
      'kw',
    )).rejects.toThrow(expect.objectContaining({ kind: 'parse' }))
  })

  it('date 纯数字秒时间戳（10 位）→ formatUnixDatetime 展示形态（非原始秒数）', async () => {
    const rule: TorrentEngineRule = {
      searchPath: '/s',
      parser: {
        responseType: 'json',
        listPointer: 'data.list',
        itemFields: { title: { src: 'name' }, date: { src: 'created' } },
      },
    }
    fake.requestImpl = async () => ({
      data: { data: { list: [{ name: '秒时间戳条目', created: '1777456789' }] } },
      statusCode: 200,
    })
    const results = await searchWeb(
      { rule, baseURL: 'https://unix-date.test', sourceId: 's', sourceName: 'S' },
      'kw',
    )
    expect(results).toHaveLength(1)
    expect(results[0].publishedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(results[0].publishedAt).not.toContain('1777456789')
  })

  it('seeders=0 如实保留 0（非 undefined；死种也是真实做种数）', async () => {
    const rule: TorrentEngineRule = {
      searchPath: '/s',
      parser: {
        responseType: 'json',
        listPointer: 'data.list',
        itemFields: { title: { src: 'name' }, seeders: { src: 'seeders' } },
      },
    }
    fake.requestImpl = async () => ({
      data: { data: { list: [{ name: '零做种条目', seeders: 0 }] } },
      statusCode: 200,
    })
    const results = await searchWeb(
      { rule, baseURL: 'https://seeders-zero.test', sourceId: 's', sourceName: 'S' },
      'kw',
    )
    expect(results).toHaveLength(1)
    expect(results[0].seeders).toBe(0)
  })
})

// ─────────────────────────── 两跳 POST 透传 ───────────────────────────

describe('resolveWebMagnet 两跳 POST 透传', () => {
  it('nextStep.request 的 method/payloadType/payloadTemplate 透传：body 里 %SearchKey% 空替换 + %Page% 缺省 1', async () => {
    const rule: TorrentEngineRule = {
      searchPath: '/s?q=%SearchKey%',
      parser: {
        responseType: 'html',
        listPointer: '.row',
        itemFields: {
          title: { src: '.t' },
          detailLink: { src: 'a.detail', action: 'attr:href' },
        },
        nextStep: {
          request: {
            method: 'POST',
            url: '%detailLink%',
            payloadType: 'form',
            payloadTemplate: '{"kw":"%SearchKey%","page":%Page%}',
          },
          parser: { itemFields: { magnet: { src: '#m_link', action: 'attr:value' } } },
        },
      },
    }
    const captured: HttpRequestOptions[] = []
    fake.requestImpl = async (opts) => {
      captured.push(opts)
      if (String(opts.url).includes('/detail/')) {
        return {
          data: `<html><body><input id="m_link" value="magnet:?xt=urn:btih:${HEX_DETAIL}"></body></html>`,
          statusCode: 200,
        }
      }
      return {
        data: '<div class="row"><div class="t">两跳 POST 条目</div><a class="detail" href="/detail/9">详情</a></div>',
        statusCode: 200,
      }
    }
    const results = await searchWeb(
      { rule, baseURL: 'https://post-2hop.test', sourceId: 's', sourceName: 'S' },
      'kw',
    )
    expect(results).toHaveLength(1)
    expect(results[0].pageUrl).toBe('https://post-2hop.test/detail/9')

    const magnet = await resolveWebMagnet(
      { rule, baseURL: 'https://post-2hop.test' },
      { pageUrl: 'https://post-2hop.test/detail/9' },
    )
    expect(magnet).toBe(`magnet:?xt=urn:btih:${HEX_DETAIL}`)
    // 两跳详情请求是 POST，payloadTemplate 已做占位符替换（两跳场景无关键词 → %SearchKey% 空替换）
    const detailReq = captured[captured.length - 1]
    expect(detailReq.method).toBe('POST')
    expect(detailReq.data).toBe('kw=&page=1')
    expect(detailReq.headers?.['content-type']).toBe('application/x-www-form-urlencoded')
  })
})
