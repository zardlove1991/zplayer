import { describe, expect, it } from 'vitest'
import { variantAliases } from './alias'

const uiRoot = '/repo/packages/desktop-ui/src'

describe('variantAliases', () => {
  it('root alias 只匹配裸包名，不吞子路径', () => {
    const [root] = variantAliases(uiRoot, true)
    expect(root.find.test('@zplayer/desktop-ui')).toBe(true)
    expect(root.find.test('@zplayer/desktop-ui/entries/boot')).toBe(false)
  })

  it('minimal / full 指向不同入口', () => {
    expect(variantAliases(uiRoot, true)[0].replacement).toBe(`${uiRoot}/index.minimal.ts`)
    expect(variantAliases(uiRoot, false)[0].replacement).toBe(`${uiRoot}/index.ts`)
  })
})