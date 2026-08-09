/**
 * opencc-js 1.4.1 vendored build（t2cn preset）类型声明。
 * 完整类型见 opencc-js/types/full.d.ts；这里只声明本项目用到的 API。
 */
export interface ConverterOptions {
  from: string
  to: string
}

export type ConverterFunction = (text: string) => string

export function Converter(options: ConverterOptions): ConverterFunction

export const Locale: {
  from: Record<string, unknown>
  to: Record<string, unknown>
  configs: Record<string, unknown>
}

declare const OpenCC: {
  Converter: typeof Converter
  Locale: typeof Locale
}

export default OpenCC