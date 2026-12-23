/**
 * How one download/preview response may be delivered.
 *
 * The plugin's routes share an origin with its management API, so active content
 * must never be served inline. This suite drives the decision function directly:
 * active content is refused whichever side declares it, harmless files keep the
 * caller's disposition, and `parseByteRange` answers the correct window.
 *
 * Run: node tests/core/content-policy-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== content policy smoke ===\n')

const {
  MAX_RANGE_BYTES,
  SANDBOX_CSP,
  contentPolicyFor,
  isActiveContentType,
  mediaTypeOfPath,
  parseByteRange,
} = await import(pathToFileURL(path.join(pluginRoot, 'src/routes/byte-range.js')).href)

// ---------------------------------------------------------------------------
console.log('[1] the media type decided by the extension')
// ---------------------------------------------------------------------------
check('an image is typed as an image', mediaTypeOfPath('/a/b/photo.PNG') === 'image/png')
check('a text file carries its charset', mediaTypeOfPath('notes.md') === 'text/markdown; charset=utf-8')
check('an unknown extension is octet-stream',
  mediaTypeOfPath('blob.qqq') === 'application/octet-stream')
check('a name with no extension is octet-stream',
  mediaTypeOfPath('Makefile') === 'application/octet-stream')
check('a dotfile is not read as an extension',
  mediaTypeOfPath('/home/me/.bashrc') === 'application/octet-stream')
check('the lookup is case-insensitive', mediaTypeOfPath('MOVIE.MP4') === 'video/mp4')
check('a missing path does not throw', mediaTypeOfPath(undefined) === 'application/octet-stream')

// ---------------------------------------------------------------------------
console.log('[2] what counts as active content')
// ---------------------------------------------------------------------------
check('html is active', isActiveContentType('text/html') === true)
check('...with parameters stapled on', isActiveContentType('text/html; charset=utf-8') === true)
check('svg is active', isActiveContentType('image/svg+xml') === true)
check('any +xml subtype is active', isActiveContentType('application/rss+xml') === true)
check('javascript is active', isActiveContentType('text/javascript') === true)
check('an image is not', isActiveContentType('image/png') === false)
check('plain text is not', isActiveContentType('text/plain; charset=utf-8') === false)
check('an empty or missing type is not active', isActiveContentType('') === false &&
  isActiveContentType(undefined) === false)

// ---------------------------------------------------------------------------
console.log('[3] the disposition decision')
// ---------------------------------------------------------------------------
{
  const harmless = contentPolicyFor('/srv/pic.png', '', true)
  check('a plain image previews inline', harmless.disposition === 'inline')
  check('...and is not flagged active', harmless.active === false)
  check('...and keeps its real type', harmless.contentType === 'image/png')
}
{
  const html = contentPolicyFor('/srv/page.html', '', true)
  check('html is forced to attachment even when inline was asked for',
    html.disposition === 'attachment', html.disposition)
  check('...and is flagged active, so a CSP is attached', html.active === true)
}
{
  const svg = contentPolicyFor('/srv/logo.svg', '', true)
  check('svg is refused inline too', svg.disposition === 'attachment')
}
{
  // The caller declares a type. A handler that trusted it would be a way around
  // the whole policy: upload a PNG name with `type=text/html`.
  const lying = contentPolicyFor('/srv/innocent.png', 'text/html', true)
  check('a declared active type is refused inline', lying.disposition === 'attachment')
  check('...and the declared type is what gets sent, not the inferred one',
    lying.contentType === 'text/html')
}
{
  // ...and the other direction: a declared harmless type does not launder an
  // active extension.
  const disguised = contentPolicyFor('/srv/run.js', 'image/png', true)
  check('an active extension cannot be laundered by a declared type',
    disguised.active === true && disguised.disposition === 'attachment')
}
{
  const save = contentPolicyFor('/srv/pic.png', '', false)
  check('a save keeps the attachment disposition', save.disposition === 'attachment')
  check('...but is still not "active" (no CSP needed for a painted PNG)',
    save.active === false)
}
check('asking for inline without asking inline is still an attachment',
  contentPolicyFor('/srv/a.txt', '', undefined).disposition === 'attachment')
check('a text file previews inline', contentPolicyFor('/srv/a.txt', '', true).disposition === 'inline')

// ---------------------------------------------------------------------------
console.log('[4] the ranges a seek may ask for')
// ---------------------------------------------------------------------------
check('a closed window is answered exactly',
  JSON.stringify(parseByteRange('bytes=10-19', 100)) === '{"start":10,"end":19}')
check('an open-ended window runs to the last byte',
  parseByteRange('bytes=90-', 100)?.end === 99)
check('a suffix window counts back from the end',
  JSON.stringify(parseByteRange('bytes=-10', 100)) === '{"start":90,"end":99}')
check('a suffix longer than the file clamps to the whole file',
  JSON.stringify(parseByteRange('bytes=-500', 100)) === '{"start":0,"end":99}')
check('an end past the last byte clamps instead of failing',
  parseByteRange('bytes=90-9999', 100)?.end === 99)
check('a single-byte window works', JSON.stringify(parseByteRange('bytes=0-0', 100)) === '{"start":0,"end":0}')
check('no header means no range', parseByteRange(undefined, 100) === null)
check('an empty header means no range', parseByteRange('  ', 100) === null)
check('a start past the end is refused', parseByteRange('bytes=200-300', 100) === 'invalid')
check('a reversed window is refused', parseByteRange('bytes=20-10', 100) === 'invalid')
check('a zero-length suffix is refused', parseByteRange('bytes=-0', 100) === 'invalid')
check('a window on an empty file is refused', parseByteRange('bytes=0-1', 0) === 'invalid')
check('a non-numeric window is refused', parseByteRange('bytes=abc', 100) === 'invalid')
check('multi-range is refused rather than half-served',
  parseByteRange('bytes=0-1,5-6', 100) === 'invalid')
check('a non-bytes unit is refused', parseByteRange('items=0-1', 100) === 'invalid')

// ---------------------------------------------------------------------------
console.log('[5] the constants the routes rely on')
// ---------------------------------------------------------------------------
check('a single window is capped at 16 MiB', MAX_RANGE_BYTES === 16 * 1024 * 1024,
  String(MAX_RANGE_BYTES))
check('the sandbox CSP denies everything by default',
  SANDBOX_CSP.includes('default-src \'none\''), SANDBOX_CSP)
check('...starts with the sandbox directive', SANDBOX_CSP.startsWith('sandbox;'), SANDBOX_CSP)
check('...and grants neither same-origin nor script permission',
  !/allow-same-origin|allow-scripts/u.test(SANDBOX_CSP), SANDBOX_CSP)
check('...and still allows images and media to be painted',
  SANDBOX_CSP.includes('img-src * data: blob:') && SANDBOX_CSP.includes('media-src * data: blob:'))

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
