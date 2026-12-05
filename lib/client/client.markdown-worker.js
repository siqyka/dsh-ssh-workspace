/**
 * Markdown parse worker.
 *
 * This file is fetched as a Worker, not through the module loader. It loads
 * the existing `client.markdown.js` chunk with a tiny loader shim, so the
 * parser has ONE implementation: the worker does not carry a second copy.
 *
 * React is not needed for parsing; the shim supplies inert jsx factories for
 * the renderer half the chunk also defines. If the chunk cannot be loaded the
 * worker reports an error and the page falls back to its bounded sync parser.
 */

/* global self, importScripts */

self.window = self

let parseMarkdown

try {
  let factory
  self.__ModuleLoader__ = {
    load: (definition) => { factory = definition.factory },
  }
  importScripts(new URL('./client.markdown.js', self.location.href).href)
  if (typeof factory !== 'function') throw new Error('client.markdown.js did not register a factory')
  const requireStub = (id) => {
    if (id === 'react') return { useMemo: (_factory, value) => value, useState: value => [value, () => {}], useEffect: () => {}, createElement: () => null }
    return { jsx: () => null, jsxs: () => null, Fragment: 'Fragment' }
  }
  parseMarkdown = factory(requireStub).parseMarkdown
  if (typeof parseMarkdown !== 'function') throw new Error('client.markdown.js exported no parseMarkdown')
} catch (error) {
  self.postMessage({ boot: false, error: error instanceof Error ? error.message : String(error) })
}

self.onmessage = (event) => {
  const { id, text } = event.data ?? {}
  if (typeof parseMarkdown !== 'function') {
    self.postMessage({ id, ok: false, error: 'markdown parser unavailable' })
    return
  }
  try {
    self.postMessage({ id, ok: true, parsed: parseMarkdown(String(text ?? '')) })
  } catch (error) {
    self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}
