import { describe, expect, it } from 'vitest'
import { minimalRoutes } from './minimal-routes'

describe('minimalRoutes', () => {
  it('只暴露允许的路由名', () => {
    const names = minimalRoutes.filter(r => r.name).map(r => r.name).sort()
    expect(names).toEqual(['Detail', 'Favorites', 'Home', 'Player', 'Search', 'Settings'].sort())
  })

  it('/sources 重定向到设置源管理', () => {
    const sources = minimalRoutes.find(r => r.path === '/sources')!
    expect(sources.redirect).toEqual({ path: '/settings', query: { section: 'content-sources' } })
  })
})