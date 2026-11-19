import { describe, expect, it } from 'vitest'
import { themeColorOptions } from '../stores/setting'

describe('themeColorOptions', () => {
  it('提供画板一致的蓝紫主题', () => {
    const option = themeColorOptions.find(item => item.value === 'blue-violet')
    expect(option).toMatchObject({
      name: '蓝紫',
      primary: '#4F7CFF',
      secondary: '#8A5CFF',
      onPrimary: '#ffffff',
    })
  })

  it('旧主题不配置第二色，由运行时回退为主色', () => {
    const legacy = themeColorOptions.filter(item => item.value !== 'blue-violet')
    expect(legacy).toHaveLength(8)
    expect(legacy.every(item => item.secondary === undefined)).toBe(true)
  })
})
