// packages/shared/src/weather/types.ts
// 天气模块统一类型：适配器输出归一化 WeatherData，页面层不感知具体数据源。

/** 城市（两级：省份 + 城市） */
export interface WeatherCity {
  province: string
  city: string
}

/** 实时天气 */
export interface WeatherNow {
  /** 温度 ℃ */
  temp: number
  /** 天气现象文本，如 多云 */
  weather: string
  /** 天气代码（源无关，仅透传） */
  weatherCode: string
  /** 风向 */
  windDir: string
  /** 风力 */
  windScale: string
  /** 相对湿度 % */
  humidity: number | null
  /** 气压 hPa */
  pressure: number | null
  /** 能见度 km */
  visibility: number | null
  /** AQI */
  aqi: number | null
  /** 空气质量等级 */
  aqiName: string
}

/** 单日预报 */
export interface WeatherDaily {
  /** YYYY-MM-DD */
  date: string
  /** 白天天气 */
  dayWeather: string
  dayCode: string
  /** 夜间天气 */
  nightWeather: string
  nightCode: string
  tempMax: number
  tempMin: number
  windDir: string
  windScale: string
  aqi: number | null
  aqiName: string
  sunrise: string
  sunset: string
}

/** 小时级预报 */
export interface WeatherHourly {
  /** HH:mm */
  time: string
  temp: number
  weather: string
  code: string
  windDir: string
  windScale: string
}

/** 生活指数 */
export interface WeatherIndex {
  key: string
  name: string
  /** 等级，如 炎热 / 中等 */
  level: string
  detail: string
}

/** 气象预警 */
export interface WeatherAlarm {
  title: string
  level: string
  type: string
  text: string
}

/** 归一化天气数据（一个城市一次快照） */
export interface WeatherData {
  city: WeatherCity
  now: WeatherNow
  daily: WeatherDaily[]
  hourly: WeatherHourly[]
  indices: WeatherIndex[]
  alarms: WeatherAlarm[]
  /** 尾号限行提示，如 单号限行 */
  tailNumber: string
  /** 拉取时间戳 ms */
  updatedAt: number
}

/** 天气适配器接口：后续可扩展和风 / Open-Meteo 等数据源 */
export interface IWeatherAdapter {
  readonly id: string
  readonly name: string
  fetchWeather(city: WeatherCity): Promise<WeatherData>
}
