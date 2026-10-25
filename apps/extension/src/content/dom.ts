// 覆盖层 DOM 微助手：三端（overlay/panel/player）共用的元素构造器。
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

/** 品牌波形标（header/空态/浮条共用的同一几何图形，单色描边无特效） */
export function waveSvg(width = 34, height = 10): string {
  return `<svg viewBox="0 0 44 12" width="${width}" height="${height}" aria-hidden="true"><polyline points="0,6 6,6 9,1 13,11 17,3 21,9 25,6 30,6 33,2 37,10 41,6 44,6"/></svg>`
}
