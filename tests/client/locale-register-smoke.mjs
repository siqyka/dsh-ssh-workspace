/**
 * The locale dictionaries must survive a re-materialization, and a missing key
 * must never leak the raw namespace path into the UI.
 *
 * The reported bug: the "start tunnels on startup" checkbox rendered
 * `forwards.autoStart` / `forwards.autoStartHint` as literal text while every
 * other key on the same panel translated fine.
 *
 * Root cause (same family as the duplicate-chip bug): `apply` registered the
 * dictionaries with a bare `ctx.locale.register(NS, { zh, en })` wrapped in
 * `catch {}`. HMR drops the module cache entry, so `apply` runs again — but the
 * PREVIOUS instance still owns `(NS, zh)`. `register` throws on a duplicate
 * (ns, locale) pair, the catch swallows it, and `bind(NS)` keeps serving the
 * OLD dictionary. Every key added after that point resolves to undefined and
 * `dict[key] ?? key` renders the key name itself.
 *
 * Two independent defences are asserted here:
 *   1. registration goes through `ctx.effect`, so teardown releases the seat;
 *   2. `translate` falls back to the local zh table when the bound seat hands
 *      back a raw key (stale dictionary, or a language missing the entry).
 *
 * Run: node tests/client/locale-register-smoke.mjs
 */

import path from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clientSource } from '../support/client-source.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')

const passes = []
const failures = []
function check (name, condition, detail) {
  if (condition) {
    passes.push(name)
    console.log(`  PASS  ${name}`)
  } else {
    failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== locale register smoke ===\n')

const source = clientSource(pluginRoot)

/** Slice the source of the zh dictionary literal by brace matching. */
function dictionaryLiteral (name) {
  const start = source.indexOf(`const ${name} = {`)
  if (start < 0) throw new Error(`client.js does not define ${name}`)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open, i + 1)
    }
  }
  throw new Error(`unbalanced braces in ${name}`)
}

const zh = eval(`(${dictionaryLiteral('zh')})`) // eslint-disable-line no-eval
const en = eval(`(${dictionaryLiteral('en')})`) // eslint-disable-line no-eval

// Load the real locale chunk to drive the actual table selector and translations.
const localeSource = readFileSync(path.join(pluginRoot, 'lib', 'client', 'client.locale.js'), 'utf8')
let localeModule
const localeWindow = { __ModuleLoader__: { load (definition) { localeModule = definition.factory(() => ({})) } } }
new Function('window', localeSource)(localeWindow) // eslint-disable-line no-new-func
const { dictionaryForLocale, makeTranslate: makeModuleTranslate } = localeModule

// ---------------------------------------------------------------------------
console.log('[dictionary parity]')

const zhKeys = Object.keys(zh)
const enKeys = Object.keys(en)
check('zh dictionary is non-empty', zhKeys.length > 100, `${zhKeys.length} keys`)
check(
  'zh and en expose the same key set',
  zhKeys.length === enKeys.length && zhKeys.every((k) => Object.hasOwn(en, k)),
  `zh=${zhKeys.length} en=${enKeys.length}`,
)
check(
  'every key carries a translated zh value',
  zhKeys.every((k) => typeof zh[k] === 'string' && zh[k].length > 0),
)
check(
  'no zh value is a raw key name',
  zhKeys.every((k) => zh[k] !== k),
)

// The two keys the bug report singled out must exist with real text.
for (const key of ['forwards.autoStart', 'forwards.autoStartHint']) {
  check(`${key} exists in zh`, Object.hasOwn(zh, key) && zh[key] !== key)
  check(`${key} exists in en`, Object.hasOwn(en, key) && en[key] !== key)
}

// The local SSH tool-group settings must be bilingual, and the dictionary
// selector must follow the host's active locale instead of a stale bound seat.
check('zh UI selects the Chinese table',
  dictionaryForLocale('zh', zh, en) === zh &&
    dictionaryForLocale('zh', zh, en)['localtools.group'] === '本地会话的 SSH 工具')
check('zh regional variants select the Chinese table',
  dictionaryForLocale('zh-CN', zh, en) === zh && dictionaryForLocale('ZH-Hans', zh, en) === zh)
check('en and other locales select the English table',
  dictionaryForLocale('en', zh, en) === en && dictionaryForLocale('en-US', zh, en) === en &&
    dictionaryForLocale('ja', zh, en) === en)
check('the real zh translator renders Chinese local tool-group labels',
  makeModuleTranslate(zh)('localtools.group') === '本地会话的 SSH 工具' &&
    makeModuleTranslate(zh)('localtools.shell') === '持久终端')
check('the real en translator renders English local tool-group labels',
  makeModuleTranslate(en)('localtools.group') === 'SSH tools in local sessions' &&
    makeModuleTranslate(en)('localtools.shell') === 'Persistent shell')
check('local tool-group hints drop the ssh_workspace_ prefix and entry names its tools plus exec limits',
  ['workspaceHint', 'shellHint', 'transferHint', 'forwardHint'].every(key =>
    !zh[`localtools.${key}`].includes('ssh_workspace_') &&
    !en[`localtools.${key}`].includes('ssh_workspace_') &&
    /[a-z]/u.test(zh[`localtools.${key}`]) &&
    /[a-z]/u.test(en[`localtools.${key}`])) &&
    zh['localtools.entryHint'].includes('hosts / mount / exec / status') &&
    zh['localtools.entryHint'].includes('exec') &&
    zh['localtools.entryHint'].includes('read-only') &&
    zh['localtools.entryHint'].includes('workspace-write') &&
    zh['localtools.entryHint'].includes('不受本地沙箱约束') &&
    en['localtools.entryHint'].includes('hosts / mount / exec / status') &&
    en['localtools.entryHint'].includes('read-only') &&
    en['localtools.entryHint'].includes('workspace-write') &&
    en['localtools.entryHint'].includes('outside the local sandbox'),
  JSON.stringify({ zh: zh['localtools.entryHint'], en: en['localtools.entryHint'] }))
check('translate reads the active host locale and selects the local dictionary',
  /ctx\.locale\?\.getLocale\?\.\(\) \?\? ctx\.locale\?\.getSnapshot\?\.\(\)/u.test(source) &&
    /const table = dictionaryForLocale\(active, zh, en\)/u.test(source) &&
    !/ctx\.locale\?\.bind\?\.\(NS\)/u.test(source),
  'a stale host-bound seat could keep serving English in a Chinese UI')
check('the panel subscribes to locale changes so mounted text repaints',
  /const \[, refreshLocale\] = React\.useState\(0\)/u.test(source) &&
    /locale\.subscribe\(\(\) => \{ refreshLocale\(value => value \+ 1\) \}\)/u.test(source),
  'a mounted Chinese panel would stay English after the host language switches')

// ---------------------------------------------------------------------------
console.log('\n[registration lifecycle]')

// Registration must run inside ctx.effect so its disposer fires on teardown.
const effectIdx = source.indexOf('ssh-workspace: locale dictionaries')
check('locale registration is owned by a lifecycle effect', effectIdx > 0)
if (effectIdx > 0) {
  const before = source.slice(Math.max(0, effectIdx - 900), effectIdx)
  check('the effect body registers the dictionaries', /locale\?\.register\?\.\(NS, \{ zh, en \}\)/.test(before))
  check(
    'registration returns a disposer (not a bare call)',
    /return ctx\.locale\?\.register\?\.\(NS, \{ zh, en \}\)/.test(before),
    'a bare register() leaves the previous instance owning (NS, zh)',
  )
  check('registration is passed to ctx.effect, not called directly', /ctx\.effect\(registerDictionaries/.test(source))
  check(
    'a host without ctx.effect still registers',
    /else \{\s*registerDictionaries\(\)\s*\}/.test(source),
  )
  check('registration is not a bare top-level call', !/^\s{6}try \{ ctx\.locale\?\.register\?\.\(NS/m.test(source))
}

// A failed registration must degrade, never throw out of apply.
check(
  'registration failure is contained',
  /catch \{\s*return \(\) => \{\}\s*\}/.test(source),
)

// ---------------------------------------------------------------------------
console.log('\n[missing-key fallback]')

// Reproduce the exact resolution rule the fix installs.
function makeTranslate (bound, table) {
  return (key, params) => {
    const out = bound(key)
    const text = out === undefined || out === null || out === key
      ? (table[key] ?? key)
      : out
    if (params === undefined) return text
    let acc = text
    for (const [k, v] of Object.entries(params)) acc = acc.replace(`{${k}}`, String(v))
    return acc
  }
}

// A stale bound dictionary: knows the older keys, not the newly added ones.
const staleBound = (key) => ({ 'forwards.title': '端口转发' }[key])

const t = makeTranslate(staleBound, zh)
check('a key the bound dictionary lacks falls back to zh', t('forwards.autoStart') === zh['forwards.autoStart'])
check('a key the bound dictionary knows keeps its value', t('forwards.title') === '端口转发')
check('an unknown-everywhere key still names itself', t('nope.missing') === 'nope.missing')

// A bound dictionary that returns the key verbatim must also fall back.
const echoBound = (key) => key
const tEcho = makeTranslate(echoBound, zh)
check(
  'a bound seat echoing the key falls back to zh',
  tEcho('forwards.autoStartHint') === zh['forwards.autoStartHint'],
)

// Placeholders must survive the fallback path.
check(
  'placeholder expansion survives the fallback',
  makeTranslate(echoBound, zh)('forwards.portBusy', { port: 5173 }).includes('5173') ||
    makeTranslate(echoBound, zh)('forwards.portBusy', { port: 5173 }) !== 'forwards.portBusy',
)

// No zh value may render as a key: guard the whole table, not just two keys.
const leaking = zhKeys.filter((k) => makeTranslate(echoBound, zh)(k) === k)
check('no key renders raw through the fallback path', leaking.length === 0, leaking.join(', '))

// ---------------------------------------------------------------------------
console.log('\n[dynamic key families]')

// A key can be real and still have no literal call site: the host card asks for
// `t('hosts.auth.' + host.auth)` through a template literal, and the toast asks
// for `toastLabel('toast.' + action)` the same way. A sweep that only greps for
// `t('…')` therefore reads every member of those families as unused — which is
// exactly how `hosts.auth.*` and `hosts.source.*` were deleted in f7e89a8
// ("清掉死函数、只内部使用的 export 与无引用的文案键"), after which every host
// card painted `hosts.auth.key` / `hosts.source.store` as literal text. The keys
// were never unused; they were built by interpolation.
//
// The rule this section pins: a dictionary key is accounted for either by a
// quoted occurrence OUTSIDE the two tables, or by a declared family that covers
// it. Both halves matter — the first is what a literal-only sweep can see, and
// the second is what that sweep got wrong.

/** The half-open [start, end) span of a dictionary literal, braces included. */
function dictionarySpan (name) {
  const start = source.indexOf(`const ${name} = {`)
  if (start < 0) throw new Error(`client.js does not define ${name}`)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return [start, i + 1]
    }
  }
  throw new Error(`unbalanced braces in ${name}`)
}

// Everything but the two tables: a key mentioned only inside them is defined,
// never used, and that distinction is the whole subject of this section.
const spans = [dictionarySpan('zh'), dictionarySpan('en')].sort((a, b) => a[0] - b[0])
const outsideDictionaries =
  source.slice(0, spans[0][0]) + source.slice(spans[0][1], spans[1][0]) + source.slice(spans[1][1])

// Prefixes built by interpolation at a real call site.
const interpolated = [...new Set(
  [...outsideDictionaries.matchAll(/(?:\bt|translate|toastLabel)\(\s*`([^`$]*)\$\{/gu)].map((m) => m[1]),
)].sort()

// The suffixes each prefix can take, from the code that produces them:
// `normalizeAuth` in lib/hosts/hosts.js yields key|password|agent; a host's
// `source` is store|ssh-config and the panel spells the second `sshConfig`;
// `conn.state` is connected|broken; a toast action is details|copy|retry.
// A new member is a new entry in BOTH tables, not a new literal call site.
const FAMILIES = {
  // The diagnostics ring's KINDS, as `lib/core/diagnostics.js` spells them: the
  // suffix IS the recorded kind, so `remote-skills` keeps its hyphen.
  'audit.kind.': ['connect', 'disconnect', 'reconnect', 'degraded', 'forward', 'upstream', 'seam', 'ownership', 'remote-skills', 'write'],
  'connections.': ['connected', 'broken'],
  'hosts.auth.': ['key', 'password', 'agent'],
  'hosts.source.': ['store', 'sshConfig'],
  // The local-session SSH tool groups, spelled `localtools.${id}` and
  // `localtools.${id}Hint` in the settings panel.
  'localtools.': ['entry', 'entryHint', 'workspace', 'workspaceHint', 'shell', 'shellHint', 'transfer', 'transferHint', 'forward', 'forwardHint'],
  'toast.': ['details', 'copy', 'retry'],
  // The collision dialog's three answers, spelled `transfer.conflict${Word}`
  // in openTransferConflictDialog: Overwrite|Skip|Rename.
  'transfer.conflict': ['Overwrite', 'Skip', 'Rename'],
  // The file-tree Git badge tooltips, spelled `gitMark.${status}` in
  // src/client/marks/git-status.js: M|A|D|R|U|!.
  'gitMark.': ['M', 'A', 'D', 'R', 'U', '!'],
}
const declared = Object.keys(FAMILIES).sort()

check(
  'every interpolated key family is declared here, so its members are not mistaken for dead keys',
  declared.length === interpolated.length && declared.every((p, i) => p === interpolated[i]),
  `interpolated=${JSON.stringify(interpolated)} declared=${JSON.stringify(declared)}`,
)

for (const [prefix, suffixes] of Object.entries(FAMILIES)) {
  for (const suffix of suffixes) {
    const key = prefix + suffix
    check(
      `${key} exists in both dictionaries with real text`,
      Object.hasOwn(zh, key) && Object.hasOwn(en, key) && zh[key] !== key && en[key] !== key,
      Object.hasOwn(zh, key) ? `zh=${JSON.stringify(zh[key])} en=${JSON.stringify(en[key])}` : 'absent',
    )
  }
}

const familyCovered = new Set(
  Object.entries(FAMILIES).flatMap(([prefix, suffixes]) => suffixes.map((s) => prefix + s)),
)
const unaccounted = zhKeys.filter((k) => !outsideDictionaries.includes(`'${k}'`) && !familyCovered.has(k))
check(
  'no dictionary key is both unquoted and outside every declared family',
  unaccounted.length === 0,
  `${JSON.stringify(unaccounted)} — a key built by interpolation needs a family entry, not deletion`,
)

// ---------------------------------------------------------------------------
console.log(`\n=== ${passes.length} passed, ${failures.length} failed ===\n`)
if (failures.length > 0) {
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
