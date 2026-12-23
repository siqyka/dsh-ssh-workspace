/**
 * CSS preprocessing for the browser styles chunk.
 *
 * The stylesheet sources stay ordinary template-literal modules so the
 * presentation suite can still read them, while the shipped chunk embeds
 * minified CSS. Both the builder and that suite call this helper, so the
 * expected runtime sheet and the built output cannot drift apart.
 */
import { transform } from 'esbuild'

/** Minify one CSS template string for embedding in the browser bundle. */
export async function minifyCss (css) {
  const result = await transform(css, {
    loader: 'css',
    minify: true,
    charset: 'utf8',
    legalComments: 'none',
  })
  return result.code
}
