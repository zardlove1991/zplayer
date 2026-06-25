import type { ContentSource, IContentAdapter } from '@/content/types'
import { ComicFallbackAdapter } from './comic-fallback'
import { PictureFallbackAdapter } from './picture-fallback'
import { ArticleFallbackAdapter } from './article-fallback'

export function createContentAdapter(source: ContentSource): IContentAdapter {
  switch (source.kind) {
    case 'comic':
      return new ComicFallbackAdapter(source)
    case 'picture':
      return new PictureFallbackAdapter(source)
    case 'article':
      return new ArticleFallbackAdapter(source)
    default:
      throw new Error(`Unsupported content kind: ${(source as ContentSource).kind}`)
  }
}
