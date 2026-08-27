/**
 * 片名归一化。
 * 把 CMS 常见噪声（季/集/画质/配音后缀）剥掉，折叠空白，转小写。
 * 行为学习缓存的 key 用它，确保「名侦探柯南国语」「名侦探柯南」命中同一条记录。
 */
export function normalizeTitle(raw: string): string {
  let s = (raw ?? '').trim()
  // 集数：第1集 / Episode 1 / S01E01 / 12话全 / 更新至10集
  s = s.replace(/第\s*\d+\s*集/g, '')
  s = s.replace(/\d+\s*话\s*全?/g, '')
  s = s.replace(/更新至\s*\d+\s*集/g, '')
  s = s.replace(/Episode\s*\d+/gi, '')
  s = s.replace(/S\d{1,2}E\d{1,2}/gi, '')
  s = s.replace(/第[一二三四五六七八九十]+季/g, '')
  s = s.replace(/Season\s*\d+/gi, '')
  // 画质/配音/介质后缀（方括号包裹的）
  s = s.replace(/[\[【](?:国语|粤语|日语|中英双字|中字|高清|标清|1080P|720P|蓝光|WEB-DL|HDRip)[\]】]/gi, '')
  // 画质/配音/介质后缀（独立词，前后为空格或字符串边界）。\b 对中文不生效，故用环视。
  s = s.replace(/(^|\s)(?:国语|粤语|日语|中英双字|中字|高清|标清|1080P|720P|蓝光|WEB-DL|HDRip)(?=\s|$)/gi, '$1')
  // 括号内容（保留最外层主标题）
  s = s.replace(/[（(][^）)]*[）)]/g, '')
  s = s.replace(/[\[【][^\]】]*[\]】]/g, '')
  // 折叠空白 + 小写
  s = s.replace(/\s+/g, ' ').trim().toLowerCase()
  return s
}
