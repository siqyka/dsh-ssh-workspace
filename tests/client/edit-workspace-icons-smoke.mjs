/**
 * Remote-folder icon rules for the edit-workspace dialog.
 *
 * The host's `EditProjectDialog` renders folder rows as
 * `li[data-project-folder]` (first direct span: icon, second direct span:
 * `<span title={path}>`). Remote rows are marked with the plugin's own
 * `RemoteMarkIcon` geometry through a CSS mask: an ordinary UI override, not
 * an upstream workaround — selector drift simply leaves the host folder glyph.
 *
 * `folderIconRules(supportsHas)` returns the CSS for either the `:has()` rule
 * (hide the host svg, draw the mark in the icon cell) or the degraded rule for
 * browsers without `:has` (mark as a path-span prefix, keep the host svg). The
 * degraded variant must not contain `:has(` at all: a browser that cannot
 * parse it drops the whole rule.
 *
 * Pure Node: no CSS engine is involved, only the generated rule text and the
 * decoded mask data URI.
 *
 * Run: node tests/client/edit-workspace-icons-smoke.mjs
 */

import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { clientPartSource } from '../support/client-source.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')
const stylesDir = path.join(pluginRoot, 'src', 'client', 'styles')

let passed = 0
let failures = 0
function check (name, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  PASS  ${name}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== edit-workspace folder icon rules smoke ===\n')

const stylesModule = await import(pathToFileURL(path.join(stylesDir, 'index.js')).href)
const dialogsModule = await import(pathToFileURL(path.join(stylesDir, 'dialogs.css.js')).href)

const stylesSource = readFileSync(path.join(stylesDir, 'index.js'), 'utf8')
const dialogsSource = readFileSync(path.join(stylesDir, 'dialogs.css.js'), 'utf8')

check('the styles module exports folderIconRules', typeof stylesModule.folderIconRules === 'function')
check('dialogs.css.js still default-exports a CSS string (existing import intact)',
  typeof dialogsModule.default === 'string' && dialogsModule.default.length > 0)
check('the stylesheet injection still uses the module', stylesSource.includes('folderIconRules(supportsHasSelector())'))

const has = stylesModule.folderIconRules(true)
const noHas = stylesModule.folderIconRules(false)

// ---------------------------------------------------------------------------
// supportsHas === true: the :has() rule
// ---------------------------------------------------------------------------
console.log('\n[the :has() rule]')
{
  const hit = 'li[data-project-folder]:not([data-unavailable]):has(> span:nth-child(2)[title^="ssh://"])'
  check('the :has rule matches only remote rows of available folders', has.includes(hit))
  check('...and hides the host folder svg in the icon cell',
    has.includes(`${hit} > span:first-child svg { display: none; }`))
  check('...drawing the mask on the same icon cell',
    has.includes(`${hit} > span:first-child::after {`))
  check('...with content, block layout, 16px box and currentColor fill',
    /content: ''; display: block; width: 16px; height: 16px; background-color: currentColor;/u.test(has))
  check('...with both the -webkit- and standard mask declarations',
    has.includes('-webkit-mask: url("data:image/svg+xml,') &&
      /; mask: url\("data:image\/svg\+xml,/u.test(has) &&
      has.includes('center / contain no-repeat'))

  const ruleLines = has.split('\n').filter(line => line.includes('li[data-project-folder]') && !line.trim().startsWith('/*'))
  check('two rules are emitted (svg hide + mask) and neither can hit an unavailable row',
    ruleLines.length === 2 && ruleLines.every(line => line.includes(':not([data-unavailable])')),
    ruleLines.join(' | '))

  const maskUri = /url\("data:image\/svg\+xml,([^"]+)"\)/u.exec(has)?.[1]
  check('the mask is a data URI', typeof maskUri === 'string' && maskUri.length > 0)
  if (typeof maskUri === 'string') {
    const decoded = decodeURIComponent(maskUri)
    check('the decoded mask is an SVG with the RemoteMarkIcon viewBox',
      decoded.includes('<svg') && decoded.includes("viewBox='10.5 6.25 11.5 15'"), decoded.slice(0, 120))
    check('...and both chevron paths',
      decoded.includes("d='M20 8 L16.5 11.5 L20 15'") &&
        decoded.includes("d='M12.5 11.5 L16.5 15.5 L12.5 19.5'"))
    check('...painted as a stroke-only round line',
      decoded.includes("fill='none'") &&
        decoded.includes("stroke='black'") &&
        decoded.includes("stroke-width='2'") &&
        decoded.includes("stroke-linecap='round'") &&
        decoded.includes("stroke-linejoin='round'"))
  }
}

// ---------------------------------------------------------------------------
// supportsHas === false: the degraded rule must not contain :has(
// ---------------------------------------------------------------------------
console.log('\n[the degraded rule]')
{
  check('the fallback does not hide the host folder svg', !noHas.includes('display: none'))
  check('...and contains no :has( selector at all (an unsupported browser drops the whole rule)',
    !noHas.includes(':has('), noHas)
  check('...drawing the mark as a prefix inside the path span',
    noHas.includes('li[data-project-folder]:not([data-unavailable]) > span:nth-child(2)[title^="ssh://"]::before'))
  check('...keeping the unavailable rows out', noHas.includes(':not([data-unavailable])'))
  check('...inline with margin and alignment so the path text still reads normally',
    noHas.includes("content: ''; display: inline-block; width: 16px; height: 16px; margin-right: 4px; vertical-align: -3px; background-color: currentColor;"))
  check('...with the same mask as the :has rule',
    /url\("data:image\/svg\+xml,([^"]+)"\)/u.exec(noHas)?.[1] === /url\("data:image\/svg\+xml,([^"]+)"\)/u.exec(has)?.[1])
  check('...and never targets the icon span', !noHas.includes('span:first-child'))
}

// ---------------------------------------------------------------------------
// Source-level discipline: ordinary UI override, no env switch, DOM dependency
// ---------------------------------------------------------------------------
console.log('\n[the source stays an ordinary UI override]')
{
  check('the styles source documents the host row DOM it depends on',
    stylesSource.includes('li[data-project-folder]') &&
      /nth-child\(2\)/u.test(stylesSource) &&
      stylesSource.includes('ssh://') &&
      /title/u.test(stylesSource))
  check('...and states that it is an ordinary override, not an upstream workaround',
    /ordinary UI override/iu.test(stylesSource) &&
      /harmless/iu.test(stylesSource) &&
      stylesSource.includes('row-level icon slot'))
  check('no UPSTREAM- id anywhere in the styles sources',
    !stylesSource.includes('UPSTREAM-') && !dialogsSource.includes('UPSTREAM-'))
  const styleFiles = readdirSync(stylesDir).filter(name => name.endsWith('.js'))
  const envUses = styleFiles.filter((name) => {
    const text = readFileSync(path.join(stylesDir, name), 'utf8')
    return text.includes('process.env')
  })
  check('no client-side env switch (the browser cannot read the server env)', envUses.length === 0, envUses.join(', '))
}

// ---------------------------------------------------------------------------
// The shipped styles chunk still carries the rules
// ---------------------------------------------------------------------------
console.log('\n[the shipped styles chunk]')
{
  const shipped = clientPartSource(pluginRoot, 'client.styles.js')
  check('the styles chunk contains the folder-icon rules',
    shipped.includes('data-project-folder') &&
      shipped.includes('title^="ssh://"') &&
      shipped.includes(':has(') &&
      shipped.includes('::before'))
  check('...and the capability probe selecting them',
    shipped.includes("CSS.supports('selector(:has(*))')") ||
      shipped.includes('selector(:has(*))'))
  check('...with the mask data URI', shipped.includes('data:image/svg+xml'))
  check('...and no UPSTREAM- id', !shipped.includes('UPSTREAM-'))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
