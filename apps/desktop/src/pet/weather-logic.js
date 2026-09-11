// apps/desktop/src/pet/weather-logic.js
// Z宝 桌宠天气联动纯逻辑：零 DOM 依赖，可单测。
// main.js import 这些函数，配合 DOM 操作应用情绪/配饰/greeting。

/** 6 小时视为过期（ms）—— 主窗口 TopBar 30 分钟刷新，正常不会触发 */
const WEATHER_STALE_MS = 6 * 60 * 60 * 1000

/** 解析 localStorage.weather 原始字符串 → WeatherData 或 null（含过期检查）*/
export function parseWeatherRaw(raw) {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    const data = parsed?.data?.now ? parsed.data : parsed
    if (!data?.now) return null
    if (data.updatedAt && Date.now() - data.updatedAt > WEATHER_STALE_MS) return null
    return data
  } catch {
    return null
  }
}

/**
 * 天气分类 → { emotion, accessory, scene }
 * 优先级：预警 > 雾霾 > 雪 > 冷 > 雨 > 晴热 > 晴 > 默认
 */
export function classifyWeather(w) {
  if (!w?.now) return { emotion: 'idle', accessory: null, scene: 'unknown' }
  const { weather, temp, aqi } = w.now
  const alarms = w.alarms || []
  if (alarms.length)                        return { emotion: 'alert',  accessory: 'alert',    scene: 'alert' }
  if (/雾|霾/.test(weather) || (aqi != null && aqi > 150))
                                            return { emotion: 'mellow', accessory: 'mask',     scene: 'haze' }
  if (/雪/.test(weather))                    return { emotion: 'mellow', accessory: 'scarf',    scene: 'snow' }
  if (temp != null && temp < 5)             return { emotion: 'mellow', accessory: 'scarf',    scene: 'cold' }
  if (/雨/.test(weather))                    return { emotion: 'mellow', accessory: 'umbrella', scene: 'rain' }
  if (/晴/.test(weather) && temp != null && temp >= 30)
                                            return { emotion: 'mellow', accessory: 'shades',    scene: 'hot' }
  if (/晴/.test(weather))                    return { emotion: 'happy',  accessory: null,       scene: 'sunny' }
  return                                            { emotion: 'idle',   accessory: null,       scene: 'mild' }
}

/** 台词库（每种 scene 一个函数，输入 WeatherData 返回问候语）*/
export const GREETINGS = {
  alert:  (w) => `⚠️ ${w.alarms[0].title}，尽量别出门哦～`,
  haze:   (w) => `今天空气${w.now.aqiName || '不太好'}，出门记得戴口罩😷`,
  snow:   () => `下雪啦❄️ 路滑慢走，注意保暖～`,
  cold:   (w) => `才 ${Math.round(w.now.temp)}°，多穿点别着凉了`,
  rain:   () => `下雨啦☔ 记得带伞，慢点走～`,
  hot:    (w) => `${Math.round(w.now.temp)}° 好热🥵 多喝水，小心中暑`,
  sunny:  () => `今天阳光真好☀️ 想看点什么、聊点什么？`,
  mild:   (w) => `${w.now.weather}${w.now.temp != null ? ' ' + Math.round(w.now.temp) + '°' : ''}，想做点什么呢？`,
  unknown: () => '你好呀，我是 Z宝<br>有什么想聊的，点下面输入框问我～',
}

/** 根据 scene 取问候语 */
export function getGreeting(w, scene) {
  const fn = GREETINGS[scene] || GREETINGS.unknown
  return w ? fn(w) : GREETINGS.unknown()
}

/** 建议 prompt（按 scene + 时段）。固定 2 个 + 动态 2 个 */
export function suggestPrompts(scene) {
  const hour = new Date().getHours()
  const isNight = hour >= 22 || hour < 6
  const fixed = [
    { icon: 'film', text: '推荐一部电影' },
    { icon: 'book', text: '找本小说看' },
  ]
  const dynamicMap = {
    alert:    [{ icon: 'home', text: '宅家推荐' }, { icon: 'film', text: '来点轻松的' }],
    haze:     [{ icon: 'mask', text: '宅家推荐' }, { icon: 'film', text: '来点轻松的' }],
    snow:     [{ icon: 'flame', text: '找部暖的' }, { icon: 'book', text: '看点长的' }],
    cold:     [{ icon: 'flame', text: '找部暖的' }, { icon: 'book', text: '看点长的' }],
    rain:     [{ icon: 'umbrella', text: '雨天适合看啥' }, { icon: 'music', text: '来首歌' }],
    hot:      [{ icon: 'music', text: '来首歌' }, { icon: 'sun', text: '推荐清爽点的' }],
    sunny:    [{ icon: 'music', text: '来首歌' }, { icon: 'sun', text: '适合看啥' }],
    mild:     [{ icon: 'music', text: '来首歌' }, { icon: 'sun', text: '适合看啥' }],
    unknown:  [{ icon: 'music', text: '来首歌' }, { icon: 'sun', text: '适合看啥' }],
  }
  const dynamic = [...(dynamicMap[scene] || dynamicMap.unknown)]
  if (isNight) dynamic[1] = { icon: 'moon', text: '睡前故事' }
  return [...fixed, ...dynamic]
}

/** 构建 AI system hint（注入天气 + 正在播放上下文）*/
export function buildSystemHint(w, music) {
  const base = '你是 Z宝，ZPlayer 桌面播放器的 AI 助手。回答简洁友好；推荐电影 / 小说 / 漫画 / 音乐时，请每行一个，用「类型：《名称》」格式（音乐可附歌手），例如：\n电影：《流浪地球2》\n小说：《三体》\n漫画：《海贼王》\n音乐：《晴天》周杰伦\n这样 Z宝 就能搜索并展示可点击的卡片。'
  const parts = []
  if (w?.now) {
    const ctx = [
      `当前天气：${w.city?.city || ''}，${Math.round(w.now.temp)}°，${w.now.weather}`,
      w.now.aqiName ? `空气${w.now.aqiName}` : null,
      w.alarms?.length ? `气象预警：${w.alarms[0].title}` : null,
    ].filter(Boolean).join('，')
    parts.push(`${ctx}。回答可自然呼应天气（雨天推室内活动、冷天提醒保暖），但不要每句都提。`)
  }
  if (music?.playing && music.title) {
    const track = music.artist ? `${music.title} - ${music.artist}` : music.title
    parts.push(`用户正在听：${track}。话题相关时可自然提及，不要生硬重复。`)
  }
  return parts.length ? `${base}\n\n${parts.join('\n')}` : base
}
