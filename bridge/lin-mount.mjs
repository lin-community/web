// Declarative entry for static pages. Module URLs follow the page's base URL.
import { loadLinWeb } from './lin-web.mjs'

for (const script of document.querySelectorAll('script[type="module"][data-lin-module]')) {
  if (script.src !== import.meta.url) continue
  const url = new URL(script.dataset.linModule, document.baseURI)
  await loadLinWeb(url, { entry: script.dataset.linEntry || 'Mount' })
}
