/**
 * Structural checks on the package manifest and the browser half.
 *
 * DSH loads the client via window.__ModuleLoader__.load(...) (no bundler), and
 * discovery depends on package.json metadata: dsh.client, exports["./client"] and
 * dsh.bundle.patch. This suite pins that shape. Pure Node, CI-safe.
 *
 * Run: node tests/client/client-shape-smoke.mjs
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// DOM-level toasts are lifted from the shipped bundle and driven for real through
// the same harness as archive-smoke.
import { makeToastDom } from '../support/toast-dom.mjs'
import { routeSource } from '../support/route-source.mjs'
import { clientPartSource, clientSource } from '../support/client-source.mjs'
import { compareClientMap } from '../../scripts/check/client-map.mjs'
import { checkSourceOrders } from '../../scripts/build/client-src.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const packageRoot = path.resolve(here, '../..')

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

/**
 * Whether a regex matches live code rather than a comment. Static assertions
 * are greps; commented-out rendering would keep them green. Counting starts at
 * `RemoteWorkspacePanel` because injected CSS contains block-comment tokens.
 * @param {string} source - file text.
 * @param {RegExp} re - pattern; the first match decides.
 * @returns {boolean} true when a match exists and is not inside a comment.
 */
function isLive (source, re) {
  const anchor = source.indexOf('function RemoteWorkspacePanel')
  const match = re.exec(source)
  if (match === null) return false
  // Helpers in helpers.js sit ahead of RemoteWorkspacePanel in the chunk; only
  // scope block-comment balance to the component anchor when inside it.
  const scopeStart = anchor >= 0 && match.index >= anchor ? anchor : 0
  const before = source.slice(0, match.index)
  const lineStart = before.lastIndexOf('\n') + 1
  if (before.slice(lineStart).includes('//')) return false
  const region = source.slice(scopeStart, match.index)
  const opens = (region.match(/\/\*/gu) ?? []).length
  const closes = (region.match(/\*\//gu) ?? []).length
  return opens <= closes
}

console.log('\n=== client shape smoke ===\n')
console.log(`[package root: ${packageRoot}]`)

const pkg = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'))

check('package is ESM', pkg.type === 'module', String(pkg.type))
check('main points at lib/index.js', pkg.main === 'lib/index.js', String(pkg.main))

console.log('\n[dsh.client]')
check('dsh.client is declared', typeof pkg.dsh?.client === 'object' && pkg.dsh.client !== null)
check('platform is web', pkg.dsh?.client?.platform === 'web', String(pkg.dsh?.client?.platform))
check('inject lists the client-side peers',
  Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.length > 0
    && pkg.dsh.client.inject.every(entry => typeof entry === 'string' && entry.startsWith('@deepseek-ai/')),
  JSON.stringify(pkg.dsh?.client?.inject))

console.log('\n[dsh.bundle.patch]')
check('bundle patch is declared', typeof pkg.dsh?.bundle?.patch === 'string', String(pkg.dsh?.bundle?.patch))
const patchPath = path.join(packageRoot, String(pkg.dsh?.bundle?.patch ?? ''))
check('the patch file exists', existsSync(patchPath), patchPath)
if (existsSync(patchPath)) {
  const patch = readFileSync(patchPath, 'utf8')
  check('the patch inserts the plugin row by package name',
    patch.includes(pkg.name),
    patch.slice(0, 120))
}

console.log('\n[exports]')
const clientExport = pkg.exports?.['./client']
const clientRel = typeof clientExport === 'string' ? clientExport : clientExport?.default
check('exports["./client"] resolves to a string path', typeof clientRel === 'string', JSON.stringify(clientExport))
check('the client bundle exists', typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel)), String(clientRel))
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const clientPath = path.join(packageRoot, clientRel)
  check('the client bundle is non-empty', statSync(clientPath).size > 0, String(statSync(clientPath).size))
  const client = readFileSync(clientPath, 'utf8')
  check('the first line uses the __ModuleLoader__ convention', client.split('\n', 1)[0].includes('__ModuleLoader__'),
    client.split('\n', 1)[0].slice(0, 100))
  check('the bundle exports apply()', client.includes('exports.apply'), '(marker not found)')
  // The module id must equal the PACKAGE NAME: a rename leaves the plugin installing
  // and activating yet painting nothing, with the Host asking for an id never registered.
  check('the module id is the package name',
    client.includes(`id: '${pkg.name}'`), `expected id: '${pkg.name}'`)
} else {
  check('the client bundle is non-empty', false, 'bundle missing')
  check('the first line uses the __ModuleLoader__ convention', false, 'bundle missing')
  check('the bundle exports apply()', false, 'bundle missing')
}

console.log('\n[host half]')
check('lib/index.js exists', existsSync(path.join(packageRoot, 'lib/index.js')))
check('the browser bundle is excluded from the host entry points',
  pkg.exports?.['.']?.default !== pkg.exports?.['./client']?.default, JSON.stringify(pkg.exports?.['.']))

console.log('\n[five-row list cap]')
// Each long list scrolls in a viewport rather than truncating, so every row's controls
// remain reachable; these pin that each list-like section uses CappedList.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = clientSource(packageRoot)
  check('LIST_CAP is 5', /const LIST_CAP = 5\b/.test(client))
  check('CappedList is defined', /function CappedList \(/.test(client))
  const capped = (client.match(/jsx\(CappedList, \{/g) ?? []).length
  // Four original sections (hosts, forwards, mounted, detached) plus self-check and
  // command audit; a FLOOR, since adding a section is fine but dropping the cap is not.
  check('every list section is capped (hosts, forwards, mounted, detached, self-check, audit)', capped >= 6, `found ${capped} wrappers`)
  // Match a class PREFIX, not the whole attribute: sections may carry extra classes
  // (e.g. sshwsp-audit-full), and an exact match would report present sections missing.
  const cappedClasses = ['sshwsp-hosts', 'sshwsp-forwards', 'sshwsp-mounts', 'sshwsp-check', 'sshwsp-audit']
  check('the sections that must be capped still are',
    cappedClasses.every(className => client.includes(`className: '${className}`)),
    JSON.stringify(cappedClasses.filter(className => !client.includes(`className: '${className}`))))
  check('the cap is measured, not assumed from a fixed row height',
    /getBoundingClientRect\(\)\.height/.test(client) && !/LIST_CAP \* \d+px/.test(client))
  check('a short list renders without a reserved scrollbar slot',
    /\.sshwsp-cap \{[^}]*\}/.test(client) && !/\.sshwsp-cap \{[^}]*overflow-y/.test(client),
    'an unconditional overflow-y reserves a gutter on lists that never scroll')
  check('overflow scrolls only once capped', /\.sshwsp-cap-scroll \{[^}]*overflow-y: auto/.test(client))
  check('capped rows drop their own bottom margin (flex does not collapse it)',
    /\.sshwsp-cap > \.sshwsp-card, \.sshwsp-cap > \.sshwsp-mount \{ margin-bottom: 0; \}/.test(client))
}

console.log('\n[stylesheet covers the classes the bundle renders]')
// A class can render without being declared: the list-cap pass once deleted
// .sshwsp-empty, silently stripping padding from every placeholder. Each entry
// below is a class the panel depends on for MEANING, not decoration.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = clientSource(packageRoot)
  for (const className of ['sshwsp-empty', 'sshwsp-mount', 'sshwsp-mount-path', 'sshwsp-entry-meta', 'sshwsp-btn', 'sshwsp-input', 'sshwsp-mount-off', 'sshwsp-check']) {
    // Rendered as its own class token or inside a multi-class list; the CSS declaration is what this pins.
    check(`.${className} is rendered and declared`,
      client.includes(className) && new RegExp(`\\.${className}\\s*[,{]`).test(client),
      'used in the UI but missing from the injected stylesheet')
  }
} else {
  check('the client bundle is inspectable for declared classes', false, 'bundle missing')
}

console.log('\n[detached rows are dimmed, never disabled]')
// Detach is a STATE, not a lock: rows dim but every click still reaches DSH.
// An earlier version added pointer-events and inert, which made the sidebar
// swallow clicks; the assertions below pin their absence.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = clientSource(packageRoot)
  check('a detached row is dimmed',
    /\[data-sshwsp-disabled="1"\]\s*\{[^}]*opacity/.test(client),
    'without the dimming the state is invisible and the attribute is pointless')
  check('...but nothing under the mark takes the pointer away',
    !/\[data-sshwsp-disabled="1"\][^{]*\{[^}]*pointer-events/.test(client),
    'pointer-events: none is the exact rule that made the row unclickable')
  check('...including the session rows the mark reaches',
    !/\[data-row-key\^="session:"\]\[data-sshwsp-disabled="1"\]\s*\{[^}]*pointer-events/.test(client),
    'a session row is the control that opens the session; blocking it blocks the feature')
  // inert plus a forced tabindex once disabled keyboard access; either one alone
  // makes a focusable row unreachable, so both must stay gone.
  check('...and the mark script writes no inert/tabindex of its own',
    !/data-sshwsp-selfinert|data-sshwsp-inert|sshwspSelfInertPrior|sshwspInertPrior/.test(client),
    'an inert row cannot be focused or clicked, whatever the stylesheet says')
  check('the mark is still just one attribute, set and cleared',
    client.includes("setAttribute('data-sshwsp-disabled', '1')") && client.includes("removeAttribute('data-sshwsp-disabled')"),
    'the whole treatment rides on this one attribute; both directions must exist or a re-enable never clears')
}

console.log('\n[detached workspaces mark their sessions, not just their header]')
// A row keyed session:<id> carries no workspace, so membership must be resolved
// while the workspace is in hand; greying only the group header leaves sessions
// live under a shut fence. This runs the real collector because the bug was a
// missing assignment, not a missing name.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = clientSource(packageRoot)
  const start = client.indexOf('function collectRemoteWorkspaces')
  // Slice from the module-level map declaration so the lifted function closes over it.
  const sliceStart = client.lastIndexOf('const sessionAliases', start)
  const end = client.indexOf('/** Update the mark source', start)
  const from = sliceStart === -1 ? start : sliceStart
  check('the collector is extractable for a behaviour test', start !== -1 && end > start, 'collector not found')
  if (start !== -1 && end > start) {
    const sandbox = { remoteMarks: {}, knownDisabledPaths: new Set() }
    const factory = new Function('remoteMarks', 'knownDisabledPaths',
      `${client.slice(from, end)}; return collectRemoteWorkspaces;`)
    const collect = factory(sandbox.remoteMarks, sandbox.knownDisabledPaths, sandbox.knownDisabledPaths)
    collect([
      { id: 'ws-off', path: 'ssh://box/srv/off', title: 'off', sessionIds: ['s1', 's2'] },
      { id: 'ws-on', path: 'ssh://box/srv/on', title: 'on', sessionIds: ['s3'] },
      { id: 'ws-bare', path: 'ssh://box/srv/bare', title: 'bare' },
    ], ['ssh://box/srv/off'])
    check('a detached workspace\'s sessions are collected as disabled',
      JSON.stringify([...sandbox.remoteMarks.disabledSessionIds].sort()) === JSON.stringify(['s1', 's2']),
      JSON.stringify([...sandbox.remoteMarks.disabledSessionIds]))
    check('...a served workspace\'s sessions are not',
      !sandbox.remoteMarks.disabledSessionIds.has('s3'),
      'greyed a session whose workspace is still mounted')
    check('...and a workspace without a membership list does not throw',
      sandbox.remoteMarks.disabledSessionIds instanceof Set,
      'an older host may omit sessionIds entirely')
  }
}

console.log('\n[a local workspace that shares a remote title keeps its own icon]')
// Sidebar rows carry a workspace id, but the picker and hero chip match by title.
// Two workspaces can share a title (this checkout and a remote mount), so matching
// on title alone marked the local row remote — and a detached one inert.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = clientSource(packageRoot)
  const start = client.indexOf('function collectRemoteWorkspaces')
  const end = client.indexOf('/** Update the mark source', start)
  const rulesEnd = client.indexOf('/** Fetch /status once', end)
  const sliceStart = client.lastIndexOf('const sessionAliases', start)
  const from = sliceStart === -1 ? start : sliceStart
  check('the mark identity code is extractable', start !== -1 && end > start && rulesEnd > end, 'marks block not found')
  if (start !== -1 && end > start && rulesEnd > end) {
    const sandbox = {
      remoteMarks: { ids: new Set(), titles: new Set(), localTitles: new Set(), titlesSettled: false, disabledIds: new Set(), disabledTitles: new Set(), disabledSessionIds: new Set() },
      knownDisabledPaths: new Set(),
      knownDisabledHosts: new Set(),
    }
    const factory = new Function('remoteMarks', 'knownDisabledPaths',
      `${client.slice(from, rulesEnd)}; return { collectRemoteWorkspaces, remoteTitleMatch, detachedTitleMatch }`)
    const marks = factory(sandbox.remoteMarks, sandbox.knownDisabledPaths, sandbox.knownDisabledPaths)

    // A switched-off host is reported once with its sessions; the later live re-read
    // has no sessionIds and the panel never re-reports it, so dimming must survive.
    check('a switched-off host keeps its workspaces and sessions dimmed across the re-read', (() => {
      const own = { remoteMarks: { ids: new Set(), titles: new Set(), localTitles: new Set(), titlesSettled: false, disabledIds: new Set(), disabledTitles: new Set(), disabledSessionIds: new Set() }, knownDisabledPaths: new Set() }
      const collector = new Function('remoteMarks', 'knownDisabledPaths',
        `${client.slice(from, rulesEnd)}; return { collectRemoteWorkspaces }`)(own.remoteMarks, own.knownDisabledPaths)
      collector.collectRemoteWorkspaces([
        { workspaceId: 'w-box', path: 'ssh://box/srv/a', title: 'a', sessionIds: ['s-a', 's-b'] },
      ], [], true, ['box'])
      const reported = own.remoteMarks.hostOffIds.has('w-box') && own.remoteMarks.hostOffSessionIds.has('s-a')
      // The live store: same rows, no sessionIds, no host argument.
      collector.collectRemoteWorkspaces([{ workspaceId: 'w-box', path: 'ssh://box/srv/a', title: 'a' }], [], true)
      return reported &&
        own.remoteMarks.hostOffIds.has('w-box') &&
        own.remoteMarks.hostOffSessionIds.has('s-a') &&
        own.remoteMarks.hostOffSessionIds.has('s-b')
    })(), 'the live store re-read has no opinion about the switch')
    // Switching it back on means an empty report, and that must clear everything.
    check('an empty host report clears the dimming again', (() => {
      const own = { remoteMarks: { ids: new Set(), titles: new Set(), localTitles: new Set(), titlesSettled: false, disabledIds: new Set(), disabledTitles: new Set(), disabledSessionIds: new Set() }, knownDisabledPaths: new Set() }
      const collector = new Function('remoteMarks', 'knownDisabledPaths',
        `${client.slice(from, rulesEnd)}; return { collectRemoteWorkspaces }`)(own.remoteMarks, own.knownDisabledPaths)
      collector.collectRemoteWorkspaces([{ workspaceId: 'w-box', path: 'ssh://box/srv/a', title: 'a', sessionIds: ['s-a'] }], [], true, ['box'])
      collector.collectRemoteWorkspaces([{ workspaceId: 'w-box', path: 'ssh://box/srv/a', title: 'a', sessionIds: ['s-a'] }], [], true, [])
      return own.remoteMarks.hostOffIds.size === 0 && own.remoteMarks.hostOffSessionIds.size === 0
    })(), 'switching the host on is the one thing that may un-dim its rows')

    const registry = [
      { workspaceId: 'w-local', path: 'F:/GitHub/dsh-ssh-workspace', title: 'dsh-ssh-workspace' },
      { workspaceId: 'w-remote', path: 'ssh://dev/home/dev/test/dsh-ssh-workspace', title: 'dsh-ssh-workspace' },
      { workspaceId: 'w-only-remote', path: 'ssh://web/srv/site', title: 'blog' },
]
    // The remote-only reply lands first, exactly as the panel's /status fetch does.
    marks.collectRemoteWorkspaces(registry.filter(item => item.path.startsWith('ssh://')), [])
    check('a remote-only reply cannot mark a title yet: it cannot rule out a local twin',
      marks.remoteTitleMatch('dsh-ssh-workspace') === false,
      'titles are only provable from the complete list')
    marks.collectRemoteWorkspaces(registry, ['ssh://web/srv/site'], true)
    check('the complete list settles the title rule', sandbox.remoteMarks.titlesSettled === true)
    check('a title BOTH sides use identifies neither row',
      marks.remoteTitleMatch('dsh-ssh-workspace') === false,
      'the shared title still matched a remote claim')
    check('...the same title cannot grey a local row either',
      marks.detachedTitleMatch('dsh-ssh-workspace') === false)
    check('a title only a remote workspace uses still marks',
      marks.remoteTitleMatch('blog') === true,
      'a genuinely remote row lost its mark')
    check('...and greys when that workspace is detached',
      marks.detachedTitleMatch('blog') === true)
    check('a basename spelling counts as a claim on both sides',
      marks.remoteTitleMatch('site') === true && marks.remoteTitleMatch('dsh-ssh-workspace') === false)
    check('an unknown title never matches', marks.remoteTitleMatch('') === false && marks.remoteTitleMatch('nope') === false)
    // A detached local twin must not become inert either; both rules share the same local set.
    check('both title rules consult one local set, not two',
      sandbox.remoteMarks.localTitles.has('dsh-ssh-workspace'),
      'the local claim never reached the shared set')
    check('settling is monotonic: a second complete read keeps the rule on',
      (() => {
        marks.collectRemoteWorkspaces(registry, [], true)
        return marks.remoteTitleMatch('blog') === true &&
          marks.detachedTitleMatch('blog') === false &&
          marks.remoteTitleMatch('dsh-ssh-workspace') === false
      })(),
      'a later read with no detach dropped the remote-only title claim')

    // Fresh boot: /status carries only remote workspaces; drive the fallback on its own instance.
    const boot = { remoteMarks: { ids: new Set(), titles: new Set(), localTitles: new Set(), titlesSettled: false, disabledIds: new Set(), disabledTitles: new Set(), disabledSessionIds: new Set() }, knownDisabledPaths: new Set() }
    const bootMarks = new Function('remoteMarks', 'knownDisabledPaths',
      `${client.slice(from, rulesEnd)}; return { collectRemoteWorkspaces, remoteTitleMatch, detachedTitleMatch }`)(boot.remoteMarks, boot.knownDisabledPaths, boot.knownDisabledPaths)
    bootMarks.collectRemoteWorkspaces(registry.filter(item => item.path.startsWith('ssh://')), ['ssh://web/srv/site'])
    check('an unsettled rule stays silent even for a remote-only title',
      bootMarks.remoteTitleMatch('blog') === false && bootMarks.detachedTitleMatch('blog') === false,
      'the /status fallback marked a title it could not prove')
    check('...while the id rule still works, because a path is not a guess',
      boot.remoteMarks.ids.has('w-remote') && boot.remoteMarks.disabledIds.has('w-only-remote'))
    bootMarks.collectRemoteWorkspaces(registry, ['ssh://web/srv/site'], true)
    check('...and the very same titles mark once a complete read settles them',
      bootMarks.remoteTitleMatch('blog') === true && bootMarks.detachedTitleMatch('blog') === true)
    // The three mark sites are DOM decoration this suite cannot run, so pin that each
    // calls the rule; a row matching on title alone would re-open the collision.
    const rowSiteAt = client.indexOf(`for (const row of document.querySelectorAll('[data-row-key^="workspace:"]')`)
    const rowSite = rowSiteAt === -1 ? '' : client.slice(rowSiteAt, rowSiteAt + 900)
    check('the sidebar row still trusts its id before the title',
      /remoteMarks\.ids\.has\(id\) \|\| remoteTitleMatch\(title\)/u.test(rowSite),
      'the row decides on the title alone')
    check('...and its detach decision uses the guarded rule, not the raw title set',
      /remoteMarks\.disabledIds\.has\(id\) \|\| detachedTitleMatch\(title\)/u.test(rowSite),
      'the row greys on the raw disabled-title set')
    // A detached remote workspace can share its title with a local checkout (/status
    // can carry a remote path beside this repo); keeping only its remote half makes locals inert.
    const twin = { remoteMarks: { ids: new Set(), titles: new Set(), localTitles: new Set(), titlesSettled: false, disabledIds: new Set(), disabledTitles: new Set(), disabledSessionIds: new Set() }, knownDisabledPaths: new Set() }
    const twinMarks = new Function('remoteMarks', 'knownDisabledPaths',
      `${client.slice(from, rulesEnd)}; return { collectRemoteWorkspaces, remoteTitleMatch, detachedTitleMatch }`)(twin.remoteMarks, twin.knownDisabledPaths)
    const detachedPaths = ['ssh://dev/tmp/dsh-ssh-workspace', 'ssh://dev/tmp/blog-acceptance']
    twinMarks.collectRemoteWorkspaces([
      { workspaceId: 'w-local', path: 'F:/GitHub/dsh-ssh-workspace', title: 'dsh-ssh-workspace' },
      { workspaceId: 'w-twin', path: 'ssh://dev/tmp/dsh-ssh-workspace', title: 'dsh-ssh-workspace' },
      { workspaceId: 'w-detached', path: 'ssh://dev/tmp/blog-acceptance', title: 'blog-acceptance' },
    ], detachedPaths, true)
    check('a DETACHED remote row sharing a local title does not grey the local row',
      twinMarks.detachedTitleMatch('dsh-ssh-workspace') === false,
      'the detach rule kept only its remote half')
    check('...while a detached title no local workspace uses still greys',
      twinMarks.detachedTitleMatch('blog-acceptance') === true,
      'a genuinely detached row lost its grey')

    // The local branch must not fall through into remote identity when the list is partial.
    const mixed = { remoteMarks: { ids: new Set(), titles: new Set(), localTitles: new Set(), titlesSettled: false, disabledIds: new Set(), disabledTitles: new Set(), disabledSessionIds: new Set() }, knownDisabledPaths: new Set() }
    const mixedMarks = new Function('remoteMarks', 'knownDisabledPaths',
      `${client.slice(from, rulesEnd)}; return { collectRemoteWorkspaces, remoteTitleMatch, detachedTitleMatch }`)(mixed.remoteMarks, mixed.knownDisabledPaths)
    mixedMarks.collectRemoteWorkspaces([
      { workspaceId: 'w-local-only', path: 'F:/GitHub/other-project', title: 'other-project' },
      { workspaceId: 'w-remote', path: 'ssh://dev/home/dev/test/dsh-ssh-workspace', title: 'dsh-ssh-workspace' },
    ], [], false)
    check('a partial list never promotes a local workspace to remote identity',
      !mixed.remoteMarks.ids.has('w-local-only') && !mixed.remoteMarks.titles.has('other-project'),
      'a local workspace leaked into the remote sets')
    check('...and it still keeps the remote half it did see',
      mixed.remoteMarks.ids.has('w-remote') && mixed.remoteMarks.titles.has('dsh-ssh-workspace'))
    const idsStillAuthoritative = sandbox.remoteMarks.ids.has('w-remote')
    check('the id rule is untouched, so a shared title never hides a real remote row',
      idsStillAuthoritative && !sandbox.remoteMarks.ids.has('w-local'))
  }
}

console.log('\n[the unmount hint says what unmount does — and where deleting lives]')
// The unmount hint now has one job: say unmounting keeps everything and is reversible,
// and point at Delete. It must not mention archiving — that belonged to the old
// "unmount with a checkbox" flow.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = clientSource(packageRoot)
  const hints = [...client.matchAll(/'mounted\.detachHint': '([^']*)'/g)].map(match => match[1])
  const [zhHint = '', enHint = ''] = hints
  check('both locales define the unmount hint', hints.length === 2, `${hints.length} definition(s)`)
  check('the hint says the record and the sessions are both kept',
    /保留/.test(zhHint) && /工作区记录/.test(zhHint),
    zhHint)
  check('...that the row stays and can be re-enabled',
    /置灰/.test(zhHint) && /启用/.test(zhHint),
    zhHint)
  check('...and points at the row\'s delete for the destructive half',
    /删除/.test(zhHint),
    'a hint that only reassures leaves the user guessing where deletion went')
  // Assert the English hint on its own text; "archived" appears in unrelated keys,
  // so a bundle-wide regex would pass even if this hint still described the old branch.
  check('...in English too, so the two locales cannot diverge in meaning',
    /kept/i.test(enHint) && /re-enabled/i.test(enHint) && /Delete/.test(enHint),
    enHint)
  check('...and neither locale still promises an archive on unmount',
    !/归档/.test(zhHint) && !/archiv/i.test(enHint),
    'unmount never archives now, so describing it would be a leftover branch')
  check('the hint is carried by the unmount button',
    /title: t\('mounted\.detachHint'\),\s*\n\s*onClick: \(\) => \{ setUnmountConfirm\(wsPath\); setDiscardConfirm\(null\) \}/.test(client),
    'the button that starts the flow lost its explanation')
  check('...and by the confirm button, which replaces it once armed',
    /title: t\('mounted\.detachHint'\),\s*\n\s*onClick: \(\) => handleUnmount\(wsPath\)/.test(client),
    'the tooltip vanishes at the exact moment the click becomes irreversible')
  // Unmount has no options left: the mode is constant and the old unmountMode state
  // must be gone, not merely unused, or it would be a second way to decide.
  check('unmount always detaches, with no mode to choose',
    /body: JSON\.stringify\(\{ workspacePath, mode: 'detach' \}\)/.test(client),
    'unmount must be the reversible half every time')
  check('...and the mode state that used to vary it is gone',
    !/unmountMode/.test(client),
    'a leftover mode selector is a second, silent answer to the same question')
  check('the hint is not duplicated as a standing line in the row',
    !/sshwsp-entry-meta', children: t\('mounted\.detachHint'\)/.test(client),
    'a second copy of the same sentence drifts from the tooltip')
  // Unmount no longer deletes anything, so it must not wear the danger styling.
  check('the reversible half is not painted as the destructive one',
    /className: 'sshwsp-btn',\s*\n\s*disabled: busy,\s*\n\s*title: t\('mounted\.detachHint'\)/.test(client),
    'danger styling on a reversible action dilutes the action that is not')
  check('...while delete keeps it',
    /className: 'sshwsp-btn sshwsp-btn-danger',\s*\n\s*disabled: busy \|\| \(!discardRecord && !discardSessions\)/.test(client),
    'the destructive button must be the one that looks destructive')
}

console.log('\n[a workspace whose host is gone says so before it fails]')
// Deleting a host leaves its workspaces registered in both lists; they fail later
// with an unknown-alias error, so the red mark states the cause where the user looks.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = clientSource(packageRoot)
  const texts = [...client.matchAll(/'workspace\.hostMissing': '([^']*)'/g)].map(match => match[1])
  const [zhText = '', enText = ''] = texts
  check('both locales define the missing-host message', texts.length === 2, `${texts.length} definition(s)`)
  check('...and it names the host with a placeholder', /\{alias\}/.test(zhText) && /\{alias\}/.test(enText), zhText)
  check('...saying the workspace cannot connect, not merely that it is greyed',
    /连不上/.test(zhText) && /cannot connect/i.test(enText), zhText)
  // The alias must come from the path prefix, never a substring search (ssh://a/b/c vs host b).
  check('the alias is parsed out of the ssh:// prefix',
    /function workspaceAliasOf \(workspacePath\)/.test(client) && /\^ssh:\\\/\\\/\(\[\^\/\]\+\)\\\//.test(client),
    'guessing the alias by substring would mark the wrong rows')
  // Three ways of not knowing the host list must all suppress the mark, not read as "all gone".
  check('an unread listing never marks anything',
    /if \(!listingComplete\) return null/.test(client),
    'a red mark on every row after one failed fetch is worse than no mark')
  check('...and the listing counts as read only after a successful fetch',
    /setHostListingLoaded\(true\)/.test(client) && /const hostListingComplete = hostListingLoaded &&/.test(client),
    'an empty list is legitimate, so the difference is whether the fetch succeeded')
  check('...with an unreadable store or skipped entries also suppressing it',
    /listingGaps\.storeError === undefined && \(listingGaps\.skipped \?\? \[\]\)\.length === 0/.test(client),
    'a partial listing would turn "could not look" into "it is gone"')
  // Both lists, because a detached workspace of a deleted host is the one users re-enable.
  const marks = (client.match(/jsx\(MissingHostMark,/g) ?? []).length
  // A switched-off host dims rows in the panel's workspace tab too, where the switch was flipped.
  check('the panel dims the workspaces of a switched-off host', [
    /hosts\.filter\(host => host\.enabled === false\)\.map\(host => host\.alias\)/,
    /const wsAlias = workspaceAliasOf\(wsPath\) \?\? ''/,
    /const offHost = offHosts\.has\(wsAlias\)/,
    /const unusableHost = offHost \|\| keyUnconfirmed/,
    /'sshwsp-mount sshwsp-mount-hostoff' : 'sshwsp-mount'/,
    /data-sshwsp-hostoff/,
    /t\('hosts\.powerOffBadge'\)/,
  ].every(pattern => pattern.test(client)), 'the mounted row never learned about the switch')
  check('...and dims a host whose key is unconfirmed with the awaiting-trust badge', [
    /const unconfirmedHosts = new Set\(status\.unconfirmedHosts \?\? \[\]\)/,
    /const keyUnconfirmed = unconfirmedHosts\.has\(wsAlias\)/,
    /!offHost && keyUnconfirmed.*t\('connections\.awaitingTrust'\)/,
  ].every(pattern => pattern.test(client)), 'forgetting a host key must dim its workspaces too')
  check('the mark is rendered in the mounted list and the detached one', marks === 2, `${marks} use(s)`)
  check('the mark is an accessible image with a tooltip, not a bare glyph',
    /role: 'img'/.test(client) && /'aria-label': label/.test(client) && /title: label/.test(client),
    'a keyboard user gets nothing from a title attribute on a span')
  check('the badge is red and uses the danger tokens',
    /\.sshwsp-hostgone \{[^}]*var\(--sshwsp-danger\)/.test(client),
    'a warning that looks like every other dimmed row will not be seen')
}

console.log('\n[delete asks two questions, in both lists]')
// "Unmount" is the reversible half (record survives, row survives, Enable offered);
// "Delete" is the only place the two destructive questions are asked. Both lists offer
// it because a workspace may be in either; the record box selects mode and the sessions
// box selects archiveSessions, neither baked in.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = clientSource(packageRoot)
  const hints = [...client.matchAll(/'workspace\.deleteHint': '([^']*)'/g)].map(match => match[1])
  const [zhHint = '', enHint = ''] = hints
  check('both locales define the delete hint', hints.length === 2, `${hints.length} definition(s)`)
  check('the hint says the two boxes decide what happens',
    /勾选框/.test(zhHint) && /工作区/.test(zhHint) && /会话/.test(zhHint),
    zhHint)
  check('...in English too, so neither locale can quietly promise a deletion',
    /box/i.test(enHint) && /workspace/i.test(enHint) && /sessions/i.test(enHint),
    enHint)
  // "Delete the sessions" archives: the files stay on disk and DSH has no session-delete
  // API, so a word promising unlinking would be a lie.
  const sessionHints = [...client.matchAll(/'workspace\.deleteSessionsHint': '([^']*)'/g)].map(match => match[1])
  const [zhSessions = '', enSessions = ''] = sessionHints
  check('both locales define the sessions hint', sessionHints.length === 2, `${sessionHints.length} definition(s)`)
  check('the sessions box says ARCHIVE, not delete',
    /归档/.test(zhSessions) && /不是删文件/.test(zhSessions),
    zhSessions)
  check('...in English too',
    /archiv/i.test(enSessions) && /not deleted/i.test(enSessions),
    enSessions)
  // The record box is the irreversible one, so its hint must name Enable.
  const recordHints = [...client.matchAll(/'workspace\.deleteRecordHint': '([^']*)'/g)].map(match => match[1])
  const [zhRecord = '', enRecord = ''] = recordHints
  check('the record box says Enable cannot bring it back',
    /启用也救不回来/.test(zhRecord) && /Enable cannot bring it back/i.test(enRecord),
    zhRecord)
  // Both rows arm and can be backed out of; a single irreversible click is one click too few.
  const armCount = (client.match(/onClick: \(\) => \{\s*\n\s*setDiscardConfirm\(wsPath\)/g) ?? []).length
  check('both lists arm a confirmation instead of deleting on the first click',
    armCount === 2,
    `${armCount} arming button(s)`)
  const cancelCount = (client.match(/onClick: \(\) => setDiscardConfirm\(null\)/g) ?? []).length
  check('...and both armed rows can still be backed out of',
    cancelCount === 2,
    'an armed row with no cancel turns a misclick into a deletion')
  // Two boxes rendered by one component in two places, so the lists cannot ask different questions.
  const choiceUses = (client.match(/jsx\(DiscardChoices, \{/g) ?? []).length
  check('the same two-box component is used by both lists', choiceUses === 2, `${choiceUses} use(s)`)
  const boxes = (client.slice(
    client.indexOf('function DiscardChoices'),
    client.indexOf('How many rows a section shows', client.indexOf('function DiscardChoices')),
  ).match(/type: 'checkbox'/g) ?? []).length
  check('...and it renders exactly the two checkboxes', boxes === 2, `${boxes} checkbox(es)`)
  check('both boxes start ticked, because that is what "delete" means',
    (client.match(/setDiscardRecord\(true\)[;\s]+setDiscardSessions\(true\)/g) ?? []).length === 2,
    'one list arming with different defaults is a different action')
  check('with both cleared there is nothing to do, so confirm is disabled',
    (client.match(/disabled: busy \|\| \(!discardRecord && !discardSessions\)/g) ?? []).length === 2,
    'a confirm button that quietly does one of the two is the bug this prevents')
  // The record box picks the mode, the sessions box picks archiving; assert the pair.
  check('the record box picks deregister or detach',
    /mode: record === true \? 'deregister' : 'detach'/.test(client),
    'a fixed mode would make one of the two boxes a decoration')
  check('...and the sessions box picks archiving, independently',
    /archiveSessions: sessions === true/.test(client),
    'keeping a workspace but clearing its sessions is a real answer')
  check('deleting reuses the unmount endpoint, not a second route',
    /API\.unmount/.test(client) && !/API\.discard|API\.deleteWorkspace/.test(client),
    'a second endpoint would be a second set of semantics to keep in step')
  // The toast must not claim sessions were archived when the user cleared that box.
  check('the success toast reports how many sessions were archived',
    /t\('workspace\.deleteOk'\)\.replace\('\{n\}', archived\)/.test(client),
    'the user needs to know the action touched sessions at all')
  check('...and has a separate message when the sessions were kept',
    /t\('workspace\.deleteOkKeepSessions'\)/.test(client),
    'one message for both answers would report an archive that did not happen')
  check('a failed delete offers no retry, because it can partially succeed',
    /toastError\(t\('workspace\.deleteFail'\), result\.error, 'SSHWSP-E-DISCARD'\)/.test(client),
    'replaying a half-finished deregister is not a repeat of one action')
  check('the disabled row still offers Enable alongside Delete',
    /onClick: \(\) => handleEnable\(wsPath\)/.test(client) && /children: t\('workspace\.delete'\)/.test(client),
    'delete must not have replaced the reversible action')
  check('the mounted row offers both, so neither half is hidden',
    /children: t\('mounted\.unmount'\)/.test(client) && /children: t\('workspace\.delete'\)/.test(client),
    'a mounted workspace is exactly the one that may need deleting')
  // The row must wrap: two boxes and two buttons would otherwise squeeze Confirm out of view.
  check('...and the armed row wraps instead of pushing a button out of view',
    /\.sshwsp-mount \{[^}]*flex-wrap: wrap/.test(client),
    'a row that cannot wrap clips the confirm button in a narrow panel')
}

console.log('\n[a deliberate disconnect looks like closing the tunnel by hand]')
// Disconnecting an SSH host with an open tunnel must look and read like closing the
// tunnel from its row: the toast names the closed tunnels and no "connection lost" failure
// line remains (that line comes from the row's error, set only on unplanned drops).
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = clientSource(packageRoot)
  const toasts = [...client.matchAll(/'hosts\.disconnectOkForwards': '([^']*)'/g)].map(match => match[1])
  const [zhToast = '', enToast = ''] = toasts
  check('both locales define the disconnect-with-forwards toast', toasts.length === 2, `${toasts.length} definition(s)`)
  check('the toast states how many tunnels went down',
    /\{n\}/.test(zhToast) && /转发/.test(zhToast), zhToast)
  check('...in English too', /\{n\}/.test(enToast) && /forward/i.test(enToast), enToast)
  check('the disconnect toast is chosen by the count the host reported',
    /closedForwards > 0\s*\n\s*\? t\('hosts\.disconnectOkForwards'\)\.replace\('\{n\}', String\(closedForwards\)\)/
      .test(client),
    'the toast would say the same thing whether or not tunnels were shut down')
  check('a disconnect with no tunnels keeps the plain message',
    /: t\('hosts\.disconnectOk'\)/.test(client),
    'one tunnel-free disconnect would otherwise announce "0 port forwards"')
}

console.log('\n[the bundles parse]')
// Other checks grep the bundle as TEXT, so a file that fails to parse still passes them
// — a stray backtick once broke the whole bundle while this suite stayed green.
// node --check parses every entry package.json names, without dependencies.
{
  const { spawnSync } = await import('node:child_process')
  // Every entry must be checked: skipping an absent one would turn "the shipped files
  // parse" into a claim about whatever happens to be on disk.
  const targets = [pkg.main, clientRel, pkg.dsh?.bundle?.patch]
    .filter(entry => typeof entry === 'string' && entry.endsWith('.js'))
  check('package.json names at least one JavaScript entry', targets.length > 0, JSON.stringify(targets))
  for (const target of targets) {
    const file = path.join(packageRoot, target)
    if (!existsSync(file)) {
      check(`${target} exists`, false, `package.json names ${target} but it is not in the tree`)
      continue
    }
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    check(`${target} parses`, result.status === 0,
      (result.stderr ?? '').split('\n').find(line => line.trim() !== '') ?? `exit ${result.status}`)
  }
}

console.log('\n[publish whitelist]')
const files = pkg.files ?? []
check('lib/ ships in the tarball', files.includes('lib/'), JSON.stringify(files))
check('cordis.patch.yml ships in the tarball', files.includes('cordis.patch.yml'), JSON.stringify(files))
check('tests are not shipped in the tarball', !files.some(entry => String(entry).startsWith('tests')), JSON.stringify(files))

// Plugin Manager reads meta.title from exported locale JSON without activating
// the plugin; without it the package name (scope included) is the visible title.
console.log('\n[publish whitelist: plugin display metadata]')
check('the locale export is declared', pkg.exports?.['./locale/*.json'] === './locale/*.json', JSON.stringify(pkg.exports))
check('locale files ship in the tarball', files.includes('locale/*.json'), JSON.stringify(files))
for (const language of ['zh', 'en']) {
  const file = path.join(packageRoot, 'locale', `${language}.json`)
  check(`${language} locale exists`, existsSync(file), file)
  if (!existsSync(file)) continue
  const locale = JSON.parse(readFileSync(file, 'utf8'))
  const title = locale?.meta?.title
  check(`${language} locale has a title without the npm scope`,
    typeof title === 'string' && title !== '' && !title.includes('@shiqyka/'), String(title))
  check(`${language} locale has a description`,
    typeof locale?.meta?.description === 'string' && locale.meta.description !== '', String(locale?.meta?.description))
}

// The icon is metadata read without activating the plugin; a missing or malformed one
// is silently replaced by default artwork, so it is checked here.
console.log('\n[publish whitelist: the plugin icon]')
const iconField = pkg.icon
check('package.json names an icon', typeof iconField === 'string' && iconField !== '', String(iconField))
if (typeof iconField === 'string' && iconField !== '') {
  const iconFile = path.join(packageRoot, iconField)
  check('the icon file exists', existsSync(iconFile), iconFile)
  check('the icon ships in the tarball', files.includes(iconField), JSON.stringify(files))
  // files does not filter a linked checkout, so this size check guards against a 300 KiB icon.
  if (existsSync(iconFile)) {
    const iconBytes = statSync(iconFile).size
    check('the icon is within the 256 KiB the Host accepts', iconBytes <= 256 * 1024, `${iconBytes} bytes`)
    const icon = readFileSync(iconFile, 'utf8')
    // The Host renders the icon as a data URL; a script or external reference breaks self-containment.
    check('the icon is self-contained SVG geometry',
      !/<script|<foreignObject|<style|<image|externalResourcesRequired|\son[a-z]+=/iu.test(icon),
      (icon.match(/<script|<foreignObject|<style|<image|\son[a-z]+=/iu) ?? ['clean'])[0])
    check('the icon declares the 36-unit frame the artwork rules ask for',
      /viewBox="0 0 36 36"/u.test(icon), (icon.match(/viewBox="[^"]*"/u) ?? ['none'])[0])
  }
}

console.log('\n[a11y: the dialog contract]')

// The dialogs already had Esc, aria-labels and focus rings. These pin the remaining
// keyboard contract: dialog semantics, focus in on open, focus returned on close, and
// a trap so Tab cannot walk behind the backdrop.
{
  const source = clientSource(packageRoot)
  const count = (re) => (source.match(re) ?? []).length
  check('the shared hook exists once, not per dialog',
    count(/function useDialogA11y /gu) === 1, `${count(/function useDialogA11y /gu)} definition(s)`)
  check('the dialog role and modal flag are set',
    /role: 'dialog'/u.test(source) && /'aria-modal': 'true'/u.test(source), 'missing role or aria-modal')
  check('the dialog is labelled by its own title element',
    /'aria-labelledby': titleId/u.test(source) && /id: dialog\.titleId/u.test(source), 'title not wired')
  check('focus moves INTO the dialog on open',
    /focusables\[0\]\.focus\(\)/u.test(source), 'no initial focus')
  check('focus returns to the opener on close',
    /opener\.focus\(\)/u.test(source) && /document\.contains\(opener\)/u.test(source), 'no focus return')
  check('Tab wraps from the last control to the first',
    /document\.activeElement === last/u.test(source) && /first\.focus\(\)/u.test(source), 'no forward wrap')
  check('Shift+Tab wraps from the first control to the last',
    /document\.activeElement === first/u.test(source) && /last\.focus\(\)/u.test(source), 'no backward wrap')
  check('the trap is a capture-phase listener, so it wins over inner handlers',
    /addEventListener\('keydown', onKeyDown, true\)/u.test(source), 'not capture phase')
  check('Esc is ignored while a request is in flight',
    /if \(busyRef\.current\) return/u.test(source), 'Esc not gated on busy')
  // Counting dialogs (=== 3) let the fourth, DirectoryBrowser, stay unwired for two
  // releases. Now every dialog component is checked for the hook, so a fifth fails here.
  const dialogComponents = count(/function [A-Z][A-Za-z]* \(\{[^)]*onClose/u)
  const hookCallSites = count(/useDialogA11y\(\{/gu)
  check('every dialog component calls the hook',
    dialogComponents > 0 && hookCallSites >= dialogComponents,
    `${hookCallSites} call site(s) for ${dialogComponents} dialog component(s)`)
  // Pinned by name because a count cannot say WHICH dialog is unwired. The next sibling
  // declaration is a literal so no escape processing can turn it into a newline.
  const NEXT_COMPONENT = 'function '
  for (const name of ['HostEditor', 'LocalKeyBrowser', 'DirectoryBrowser', 'ReportDialog', 'RemoteWorkspaceDialog']) {
    // Search FORWARD from the declaration: the hook call comes after local state.
    const start = source.indexOf('function ' + name + ' (')
    const next = start < 0 ? -1 : source.indexOf(NEXT_COMPONENT, start + 1)
    const body = start < 0 ? '' : source.slice(start, next < 0 ? start + 8000 : next)
    check(name + ' is wired to the dialog contract',
      start >= 0 && body.includes('useDialogA11y({'),
      start < 0 ? 'component not found' : 'no useDialogA11y call in the component body')
  }
}

console.log('\n[a11y: the menu contract]')

// The menu had role="menu"/menuitem and Esc but no keyboard half: focus stayed on the
// trigger. The index arithmetic is extracted and EXECUTED, because grepping for
// ArrowDown would pass with wrong modulo or wrapping arithmetic.
{
  const source = clientSource(packageRoot)
  const count = (re) => (source.match(re) ?? []).length

  // The client is a Host factory, not importable; the pure function is sliced out and
  // evaluated so the real code runs instead of a drifting copy.
  const match = source.match(/function nextMenuIndex \(key, current, count\) \{([\s\S]*?)\n {4}\}/u)
  check('the menu index helper is a pure, extractable function', match !== null, 'nextMenuIndex not found')

  if (match !== null) {
    // eslint-disable-next-line no-new-func
    const nextMenuIndex = new Function('key', 'current', 'count', match[1])
    const cases = [
      // [key, current, count, expected]
      ['ArrowDown', 0, 2, 1],
      ['ArrowDown', 1, 2, 0], // wraps past the last item
      ['ArrowUp', 0, 2, 1], // wraps before the first item
      ['ArrowUp', 1, 2, 0],
      ['ArrowDown', -1, 2, 0], // focus still on the trigger
      ['ArrowUp', -1, 2, 1],
      ['Home', 1, 3, 0],
      ['End', 0, 3, 2],
      ['Enter', 0, 2, null], // not a navigation key
      ['Escape', 0, 2, null],
      ['ArrowDown', 0, 0, null], // no items: nothing to focus
      ['ArrowUp', 0, 0, null],
    ]
    for (const [key, current, itemCount, expected] of cases) {
      const actual = nextMenuIndex(key, current, itemCount)
      check(`${key} from ${current} of ${itemCount} goes to ${expected}`,
        actual === expected, `got ${actual}`)
    }
  }

  check('the menu takes focus when it opens',
    /enabledItems\(\)\[0\]\?\.focus\?\.\(\)/u.test(source), 'no initial focus')
  check('focus-on-open is gated on the popover actually being open',
    /if \(!options\.open\) return/u.test(source), 'not gated on open')
  check('disabled items are skipped by the arrow walk',
    /menuitem"\]:not\(\[disabled\]\)/u.test(source), 'disabled items not excluded')
  check('the menu handler is a capture-phase listener',
    /addEventListener\('keydown', onKeyDown, true\)/u.test(source), 'not capture phase')
  check('the menu claims a key only when it owns focus',
    /document\.activeElement !== menuRef\.current/u.test(source), 'claims keys globally')
  check('Tab closes the menu instead of walking into the page behind it',
    /if \(event\.key === 'Tab'\)/u.test(source) && /closeRef\.current\(\)/u.test(source), 'Tab not handled')
  check('the hook is defined once',
    count(/function useMenuKeyboard /gu) === 1, `${count(/function useMenuKeyboard /gu)} definition(s)`)
  check('the menu is wired to the hook',
    count(/useMenuKeyboard\(\{/gu) === 1, `${count(/useMenuKeyboard\(\{/gu)} call site(s)`)
  // A screen reader announces "item N of M" only with both attributes; position must
  // be derived from the row index or it drifts when a row is added.
  check('each menu item states the set size',
    /'aria-setsize': rows\.length/u.test(source), 'aria-setsize not derived from the row list')
  check('each menu item states its own 1-based position',
    /'aria-posinset': index \+ 1/u.test(source), 'aria-posinset not derived from the row index')
  check('the position is taken from the map callback',
    /rows\.map\(\(row, index\)/u.test(source), 'index not available to the item')
}

// ---------------------------------------------------------------------------
// The panel's empty state: "nothing configured" vs "could not read it"
//
// The route shipped skipped and storeError but the panel did not render them, so an
// unreadable store looked like an empty one — a sentence the user cannot act on.
// ---------------------------------------------------------------------------
{
  const source = clientSource(packageRoot)
  check('the panel keeps the listing gaps from the hosts response',
    /setListingGaps\(\{ skipped: hostsData\.skipped \?\? \[\], storeError: hostsData\.storeError \}\)/u.test(source),
    'the response gaps are dropped')
  check('an unreadable store gets its own sentence, not the empty-state one',
    /listingGaps\.storeError !== undefined \? t\('panel\.storeError'\) : t\('panel\.empty'\)/u.test(source),
    'store failure rendered as "empty"')
  check('the store error itself is shown, not just announced',
    /children: String\(listingGaps\.storeError\)/u.test(source), 'the reason is not displayed')
  check('skipped entries are counted in the panel',
    /t\('panel\.skipped'\)\.replace\('\{n\}', String\(listingGaps\.skipped\.length\)\)/u.test(source),
    'skipped entries invisible')
  // Gaps must survive a partial listing; otherwise the unusable host the user seeks disappears.
  check('gaps are shown alongside rows, not only when the list is empty',
    (source.match(/listingGaps\.skipped\.length > 0 &&/gu) ?? []).length === 2,
    `${(source.match(/listingGaps\.skipped\.length > 0 &&/gu) ?? []).length} render site(s)`)
  check('the empty-state detail has its own style',
    /\.sshwsp-empty-detail \{/u.test(source), 'no style for the detail line')
}

// ---------------------------------------------------------------------------
// The panel renders the self-check as ADVISORY, not as findings
//
// A missing optional tool is a property of the host, not a session malfunction;
// listing it as a finding turned healthy machines red and devalued the dot.
// ---------------------------------------------------------------------------
{
  const source = clientSource(packageRoot)
  check('the panel renders the advisory rows', /\(notes \?\? \[\]\)\.length > 0/u.test(source) && /jsx\(DiagnosisNotesBlock, \{ notes, t \}\)/u.test(source),
    'notes are not rendered at all')
  check('...under their own heading', /t\('diagnosis\.notes', \{ n: /u.test(source),
    'no label separating notes from findings')
  check('...collapsed behind a disclosure, not competing with the findings',
    /jsxs\('details', \{ className: 'sshwsp-diagnosis-notes'/u.test(source), 'notes rendered as a plain block')
  check('...and the two lists are read from different fields',
    /findings: diagnosis\.findings \?\? \[\]/u.test(source) && /notes: diagnosis\.notes \?\? \[\]/u.test(source),
    'one of the two lists is missing')
  check('the advisory rows carry no severity badge',
    // Findings render a badge; notes deliberately do not, because badges read as verdicts.
    !/sshwsp-diagnosis-notes[\s\S]{0,600}?diagnosis\.warnLabel/u.test(source),
    'notes wear a severity badge')
  check('the advisory block has its own style',
    /\.sshwsp-diagnosis-notes \{/u.test(source), 'no style for the advisory block')
  check('finding severity comes from finding.state, with no client id-guessing helper',
    /function findingSeverityOf \(finding\) \{/u.test(source) &&
      /state === 'error' \|\| state === 'warn' \|\| state === 'unknown' \? state : 'warn'/u.test(source) &&
      !/function findingLevelOf \(/u.test(source),
    'severity must be read from the server state, never guessed from an id')
  const severityStart = source.indexOf('function findingSeverity (')
  const severityOrderStart = source.indexOf('function orderDiagnosisFindings (', severityStart)
  const orderStart = source.indexOf('function orderDiagnosisFindings (')
  const orderEnd = source.indexOf('function DiagnosisTabsBar (', orderStart)
  const findingSeverity = new Function(source.slice(severityStart, severityOrderStart) + '\nreturn findingSeverity')()
  const orderDiagnosisFindings = new Function(source.slice(severityStart, orderEnd) + '\nreturn orderDiagnosisFindings')()
  const sample = [
    { id: 'forward', state: 'unknown', detail: 'u1' },
    { id: 'host-key', state: 'warn', alias: 'a', detail: 'w1' },
    { id: 'connection', state: 'error', alias: 'b', detail: 'e1' },
    { id: 'reconnect', state: 'warn', detail: 'w2' },
  ]
  const counted = orderStart >= 0 && orderEnd > orderStart
    ? orderDiagnosisFindings(sample, 'all')
    : null
  check('the issue list sorts ERROR → WARN → UNKNOWN and counts all three',
    findingSeverity({}) === 'warn' && findingSeverity({ state: 'error' }) === 'error' &&
      counted !== null && counted.errorCount === 1 && counted.warnCount === 2 && counted.unknownCount === 1 &&
      counted.sorted[0].id === 'connection' && counted.sorted[3].id === 'forward' &&
      orderDiagnosisFindings(sample, 'error').visible.length === 1 &&
      orderDiagnosisFindings(sample, 'warn').visible.length === 2 &&
      orderDiagnosisFindings(sample, 'unknown').visible.length === 1 &&
      findingSeverity(sample.find(item => item.id === 'host-key')) === 'warn',
    'counting, ordering or severity filtering is wrong')
}

// ---------------------------------------------------------------------------
// The self-check card survives a page switch, and its header expands
//
// The card once used rows from React state, which died with the panel while
// the count survived in /status. The section is now gated off by
// SHOW_SELF_CHECK_SECTION instead of commented out, so greps cannot stay green
// while nothing renders. Flipping the flag must restore the 0.2.8 behaviour.
// ---------------------------------------------------------------------------
{
  const source = clientSource(packageRoot)
  const flag = source.match(/const SHOW_SELF_CHECK_SECTION = (true|false)/u)
  check('the self-check section has one named switch', flag !== null, 'SHOW_SELF_CHECK_SECTION not found')
  check('...and it is currently OFF', flag !== null && flag[1] === 'false',
    `SHOW_SELF_CHECK_SECTION is ${flag?.[1] ?? 'missing'} — the section is not meant to render`)
  // Both elements carry the guard: a heading with no list, or a list with no heading, is worse.
  check('both elements of the section are guarded',
    (source.match(/SHOW_SELF_CHECK_SECTION && /gu) ?? []).length === 2,
    `${(source.match(/SHOW_SELF_CHECK_SECTION && /gu) ?? []).length} guard site(s)`)
  // The tree must stay LIVE, not commented out (greps would otherwise pass on dead code).
  // Two guarded sites, so a failure names WHICH site went dead.
  check('the section heading is live code, not commented-out text',
    isLive(source, /jsx\('h3', \{ children: t\('check\.title'\) \}/u),
    'either the heading is gone or it sits in a comment: nothing renders')
  check('the card disclosure is live code, not commented-out text',
    isLive(source, /className: 'sshwsp-check-head'/u),
    'the expandable card is in a comment: the greps would keep praising a shape that never renders')
  check('the derivation is gated too, so a hidden section does no per-poll merge',
    /const selfCheckRows = !SHOW_SELF_CHECK_SECTION \? \[\]/u.test(source),
    'the list is still built on every poll while nothing renders it')
  // Hiding the section must not hide the facts: these three paths must still reach the rows.
  check('the advisory notes still reach the panel',
    /\(notes \?\? \[\]\)\.length > 0 && jsxs\('details'/u.test(source) && /jsx\(DiagnosisNotesBlock, \{ notes, t \}\)/u.test(source),
    'the section was the only place these rows were visible')
  check('the on-demand route is still served',
    /path: ROUTES\.selfCheck/u.test(routeSource(packageRoot)),
    'the route behind the button was removed along with the button')
  check('the status tool still reports self-check rows',
    /selfCheck: probedAliases\(engine\)/u.test(readFileSync(path.join(packageRoot, 'src', 'surface', 'tools.js'), 'utf8')),
    'an agent can no longer ask what a host is missing')
}

{
  const source = clientSource(packageRoot)
  const count = (re) => (source.match(re) ?? []).length

  // Rows must come from /status first, not checkReports (the cache that dies with the panel).
  check('the self-check rows fall back to the status payload',
    /rows: checkReports\[check\.alias\]\?\.rows \?\? check\.rows \?\? \[\]/u.test(source),
    'rows still come only from the transient report cache')
  // Scope to the /status route: rows: report.rows also appears in /self-check.
  {
    const routesSource = routeSource(packageRoot)
    const statusStart = routesSource.indexOf('path: ROUTES.status')
    const statusEnd = routesSource.indexOf('path: ROUTES.selfCheck', statusStart)
    const statusRoute = statusStart >= 0 && statusEnd > statusStart
      ? routesSource.slice(statusStart, statusEnd)
      : ''
    check('the /status route is locatable', statusRoute.length > 0, 'could not slice the status handler')
    check('/status ships the self-check rows, not just the count',
      /selfCheck: \[\.\.\.\(engine\.capabilities\?\.keys\?\.\(\) \?\? \[\]\)\]/u.test(statusRoute)
      && /rows: report\.rows/u.test(statusRoute),
      'the durable source does not ship the rows')
  }

  const match = source.match(/function selfCheckSummary \(rows, missing\) \{([\s\S]*?)\n {4}\}/u)
  check('the self-check summary is a pure, extractable function', match !== null, 'selfCheckSummary not found')
  if (match !== null) {
    // eslint-disable-next-line no-new-func
    const selfCheckSummary = new Function('rows', 'missing', match[1])
    const cases = [
      // [label, rows, missing, expected]
      ['all present', [{ tool: 'rg', state: 'present' }, { tool: 'git', state: 'present' }], [], { present: 2, total: 2, absentCount: 0 }],
      ['two absent', [{ tool: 'rg', state: 'present' }, { tool: 'git', state: 'absent' }, { tool: 'rsync', state: 'absent' }], [], { present: 1, total: 3, absentCount: 2 }],
      // Count arrived but rows did not: still report the count and name nothing rather than invent names.
      ['rows lost, count kept', [], ['git', 'rsync'], { present: 0, total: 0, absentCount: 2 }],
      ['nothing probed at all', [], [], { present: 0, total: 0, absentCount: 0 }],
      ['unknown is not absent', [{ tool: 'rg', state: 'unknown' }], [], { present: 0, total: 1, absentCount: 0 }],
      ['rows win over a stale missing list', [{ tool: 'rg', state: 'absent' }], ['git', 'rsync'], { present: 0, total: 1, absentCount: 1 }],
    ]
    for (const [label, rows, missing, expected] of cases) {
      const actual = selfCheckSummary(rows, missing)
      check(`selfCheckSummary: ${label}`,
        actual.present === expected.present && actual.total === expected.total && actual.absentCount === expected.absentCount,
        JSON.stringify(actual))
    }
    check('selfCheckSummary names the absent tools',
      JSON.stringify(selfCheckSummary([{ tool: 'git', state: 'absent' }], []).absent) === JSON.stringify(['git']),
      JSON.stringify(selfCheckSummary([{ tool: 'git', state: 'absent' }], []).absent))
    check('selfCheckSummary keeps unknown apart from absent',
      JSON.stringify(selfCheckSummary([{ tool: 'rg', state: 'unknown' }], []).unknown) === JSON.stringify(['rg']),
      JSON.stringify(selfCheckSummary([{ tool: 'rg', state: 'unknown' }], []).unknown))
  }

  // The disclosure is a keyboard-reachable button announcing its state, closed by default.
  check('the self-check header is a button, not a div with onClick',
    /className: 'sshwsp-check-head',\s*\n?\s*'aria-expanded':/u.test(source),
    'header is not a disclosure button')
  check('the header announces whether it is open', /'aria-expanded': canExpand \? open : undefined/u.test(source),
    'aria-expanded not tied to the per-host state')
  check('clicking the header toggles that host only', /setExpandedChecks\(\(prev\) => \(\{ \.\.\.prev, \[check\.alias\]: !open \}\)\)/u.test(source),
    'toggle is not per-alias')
  check('the expanded state lives above the row, so a poll does not collapse it',
    /const \[expandedChecks, setExpandedChecks\] = React\.useState\(\{\}\)/u.test(source),
    'expansion state would reset on every refresh')
  check('the detail list renders only when expanded',
    /open && jsx\(SelfCheckList, \{ rows: check\.rows, t \}\)/u.test(source),
    'rows render regardless of the disclosure')
  check('the card is closed until the user opens it', count(/const open = expandedChecks\[check\.alias\] === true/gu) === 1,
    'default state is not "closed"')

  // If rows never arrived, show the names inline rather than a dead count.
  check('an unexpandable card still names what it can',
    /!canExpand && \(check\.missing \?\? \[\]\)\.length > 0/u.test(source),
    'a count with no way to see what it counts')
  check('the disclosure has its own styles',
    /\.sshwsp-check-head \{/u.test(source) && /\.sshwsp-check-caret \{/u.test(source),
    'no style for the header or the caret')
}
//
// This pins the SHAPE of the fix, not "a button exists": the bug is the new-window
// path, which works in a browser but does nothing in the Desktop shell.
// ---------------------------------------------------------------------------
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = clientSource(packageRoot)
  // The dialogs moved into their own chunk; these assertions are about them.
  const dialogs = clientPartSource(packageRoot, 'client.dialogs.js')

  // Slice the report section so an unrelated window.open elsewhere cannot satisfy
  // these assertions; omit the trailing line ending so CRLF checkouts do not break it.
  const start = client.indexOf('// ---- Diagnostic report')
  // The pane arrays end before the return; the audit pane now sits between diagnostics
  // and const panes, so slicing there would swallow its two buttons.
  const auditStart = client.indexOf('// ---- The command audit', start)
  const end = auditStart > start ? auditStart : client.indexOf('const panes = {', start)
  const section = start >= 0 && end > start ? client.slice(start, end) : ''
  const countIn = (re) => (section.match(re) ?? []).length
  check('the report section is locatable', section.length > 0, 'section markers missing')

  // The settings view ends with the About strip, whose links legitimately open a tab;
  // report checks use the slice up to that marker.
  const aboutStart = client.indexOf('// ---- About: the ask and the three exits', start)
  const reportSection = aboutStart > start ? section.slice(0, aboutStart - start) : section

  check('the "open" control is not an anchor with a target window',
    !/jsx\('a', \{[\s\S]{0,200}?href: API\.supportBundle/u.test(reportSection),
    'a relative href resolves against dsh-app:// and is denied by the window-open policy')
  check('nothing in the report section opens a window',
    !/window\.open\(/u.test(reportSection) && !/target: '_blank'/u.test(reportSection),
    'a new window cannot carry the Host session and cannot be admitted by the Desktop shell')
  check('...and the only place the settings view opens a tab is the About links',
    (section.match(/target: '_blank'/gu) ?? []).length === (aboutStart > start ? 2 : 0),
    'a stray target=_blank sits outside the About strip')
  check('the report card opens the dialog only from the report button, with a non-clickable summary',
    /jsx\(DiagnosisSummary, \{/u.test(reportSection) &&
      /onOpenReport: openSupportBundle/u.test(reportSection) &&
      !/onOpenList/u.test(client),
    'the issue summary must not be a second clickable opener')
  check('the report button opens the shared dialog on the report tab and tab switching stays live',
    /const openSupportBundle = \(\) => \{\s*setReportTab\('text'\)\s*setReportOpen\(true\)/u.test(client) &&
      /onTabChange: setReportTab/u.test(client),
    'the report dialog loses its tab state wiring')
  check('go-confirm routes back to the host card that asks for the fingerprint',
    /onConfirmKey: confirmFindingKey/u.test(client) &&
      /selectPanelTab\('hosts'\); showTrustDialog\(alias\)/u.test(client),
    'go-confirm is not wired to the hosts tab trust dialog')

  // The dialog replaces the window; it must exist, be mounted by the panel, and be dismissible.
  check('a report dialog component exists',
    /function ReportDialog \(\{ text, onClose, onCopy, t,/u.test(dialogs), 'ReportDialog not defined')
  check('the report dialog has issue-list and report-text tabs plus a severity filter',
    /t\('diagnosis\.tabList', \{ n: total \}\)/u.test(dialogs) &&
      /t\('diagnosis\.tabText'\)/u.test(dialogs) &&
      /function DiagnosisFilterBar \(/u.test(dialogs) &&
      /jsx\(DiagnosisIssueRow, \{/u.test(dialogs) &&
      /jsx\(ReportTextPane, \{ text, loading, error, onReload, t \}\)/u.test(dialogs),
    'the two-tab / filter structure is incomplete')
  check('the panel mounts it while open, before report text has finished loading',
    /reportOpen && jsx\(DialogSlot, \{\s*component: ReportDialog,/u.test(client) &&
      /text: reportText,/u.test(client) &&
      /titleOf: findingTitleOf/u.test(client) &&
      !/levelOf:/u.test(client) &&
      !/reportText !== null && jsx\(DialogSlot/u.test(client), 'dialog not mounted on reportOpen')
  check('the report text comes from a fetch of the route',
    /await fetch\(API\.supportBundle\)/u.test(client), 'no fetch of the report route')
  check('the dialog renders the report as one selectable element per line',
    /className: 'sshwsp-report-body'/u.test(client) &&
      /role: 'document'/u.test(client) &&
      /lines\.map\(\(line, index\) =>/u.test(client),
    'a single text field cannot carry a tone per line')

  // Wrapping replaced sideways scrolling: horizontal scrolling to finish a sentence is unreadable.
  check('the dialog wraps long lines instead of scrolling sideways',
    /\.sshwsp-report-body \{[^}]*white-space: pre-wrap/u.test(client) &&
      /\.sshwsp-report-body \{[^}]*overflow-x: hidden/u.test(client),
    'sideways scrolling makes the reader drag to finish a sentence')

  // Tones derive from the leading word the report prints, so the assertion is on the
  // derivation, not a hand-maintained list of lines.
  check('a line is toned by its own first word',
    /function reportLineTone \(line\) \{/u.test(client) &&
      /\^ERROR\\b/u.test(client) && /\^WARN\\b/u.test(client) && /\^UNKNOWN\\b/u.test(client) && /\^NOTE\\b/u.test(client) &&
      /\^verdict: broken\\b/u.test(client),
    'the tone must come from the text, never from a second source of truth')
  check('an error is red and a warning is yellow',
    /\^ERROR\\b[\s\S]{0,160}?return 'bad'/u.test(client) &&
      /\^verdict: broken\\b[\s\S]{0,160}?return 'bad'/u.test(client) &&
      /\^WARN\\b[\s\S]{0,120}?return 'warn'/u.test(client) &&
      /if \(\/\\bNOT PINNED\\b\/u\.test\(line\)\) return 'warn'/u.test(client) &&
      /\.sshwsp-report-line-warn \{ color: var\(--sshwsp-warn\)/u.test(client) &&
      /\.sshwsp-report-line-bad \{ color: var\(--sshwsp-danger\)/u.test(client),
    'ERROR / verdict broken lines must be red and warnings must be yellow, never both red')

  // Copying moved from the section's toolbar into the report window itself.
  check('the dialog carries its own copy control',
    /onClick: handleCopy/u.test(client) && /children: t\('support\.copy'\)/u.test(client),
    'copy must be reachable from the open report window')
  check('the dialog copies the text already on screen, not a fresh fetch',
    /const copyOpenReport = async \(\) => \{[\s\S]{0,400}?writeText\(reportText\)/u.test(client),
    'a re-fetch could return a different report than the one displayed')
  check('the copy label is the short form, since it sits inside the report',
    /'support\.copy': '复制'/u.test(client) && /'support\.copy': 'Copy'/u.test(client),
    'the dialog button needs no noun — the dialog already says what it is')

  // Opening must NOT select all (it flashes the report and a keystroke replaces it).
  // Sliced to ReportDialog and COUNTED: grepping for "no area.select()" would pass
  // with areaRef.current?.select(). ReportDialog is the last component in the chunk.
  const dlgStart = dialogs.indexOf('function ReportDialog (')
  const dlgEnd = dialogs.indexOf('\n    export {', dlgStart)
  const dlg = dlgStart >= 0 && dlgEnd > dlgStart ? dialogs.slice(dlgStart, dlgEnd) : ''
  const selectSites = (dlg.match(/addRange\(/gu) ?? []).length
  const handleCopyAt = dlg.indexOf('const handleCopy = async () => {')
  const selectAt = dlg.indexOf('addRange(')
  check('the report dialog is locatable', dlg.length > 0, 'component not found')
  check('the text is not auto-selected when the dialog opens',
    selectSites === 1 && handleCopyAt >= 0 && selectAt > handleCopyAt,
    `${selectSites} addRange() call(s) — the only one may be the copy fallback`)
  // A FAILED copy does select the text, so the user can finish copying by hand.
  check('a failed clipboard write selects the text for a manual copy',
    /if \(\(await onCopy\(\)\) === true\) return[\s\S]{0,400}?addRange\(range\)/u.test(dlg) &&
      /range\.selectNodeContents\(body\)/u.test(dlg),
    'the copy button would silently do nothing without clipboard permission')

  // One fetch spelling: counting calls would restate handlers; this pins that each route is fetched once.
  const fetchSites = (client.match(/fetch\(API\.supportBundle\)/gu) ?? []).length
  check('the report route is fetched in exactly one place',
    /function fetchReportText \(\)/u.test(client) && fetchSites === 1,
    `${fetchSites} fetch site(s) — a second fetch spelling drifts`)

  // ---- the host form's 「测试」 button
  //
  // Test posts the UNSAVED form (save and test share one body builder), and a stale
  // answer is dropped when the form changes so it cannot outlive the address that produced it.
  const editorStart = dialogs.indexOf('function HostEditor (')
  const editorEnd = dialogs.indexOf('\n    function ', editorStart + 1)
  const editorSource = editorStart >= 0 && editorEnd > editorStart ? dialogs.slice(editorStart, editorEnd) : ''
  check('the host editor is locatable', editorSource.length > 0, 'component not found')
  const footerAt = editorSource.indexOf("className: 'sshwsp-dialog-footer'")
  const testAt = editorSource.indexOf('onClick: test,')
  check('a 测试 button sits in the footer',
    footerAt >= 0 && testAt > footerAt, `footer=${footerAt} test=${testAt}`)
  check('...between 取消 and 保存, where the question it answers belongs',
    testAt > editorSource.indexOf('onClick: onClose') &&
    testAt < editorSource.indexOf('onClick: submit'),
    'the probe must sit between the two verbs it bridges')
  check('...and it posts the form rather than an alias',
    /fetchJson\(API\.test, \{\s*method: 'POST'[\s\S]{0,200}?JSON\.stringify\(\{ form: payload \}\)/u.test(editorSource),
    'testing by alias would answer about the saved host')
  check('...and it never saves',
    !/API\.hostSave[\s\S]{0,80}test/u.test(editorSource) &&
    /const test = async \(\) => \{[\s\S]*?\n      \}/u.test(editorSource) &&
    !/const test = async \(\) => \{[\s\S]{0,600}?onSaved/u.test(editorSource),
    'a probe that saves is a destructive "test"')
  check('save and test share one payload builder',
    /const buildPayload = \(\) => \(\{/u.test(editorSource) &&
    (editorSource.match(/buildPayload\(\)/gu) ?? []).length >= 3,
    `${(editorSource.match(/buildPayload\(\)/gu) ?? []).length} use(s)`)
  check('the validation is shared too, so both verbs refuse the same forms',
    /const validate = \(\) => \{/u.test(editorSource) &&
    (editorSource.match(/= validate\(\)/gu) ?? []).length >= 2,
    `${(editorSource.match(/= validate\(\)/gu) ?? []).length} caller(s)`)
  check('the answer is dropped once the form changes',
    /probeLive = probe !== null && probe\.for === JSON\.stringify\(buildPayload\(\)\)/u.test(editorSource),
    'a green tick would survive the edit that invalidated it')
  check('the test outcome is surfaced inline at the left of the dialog footer instead of a toast',
    /setTestLine\(\{ kind: 'ok', text: t\('editor\.testOk'/u.test(editorSource) &&
    /setTestLine\(\{ kind: 'err', text: t\('editor\.testFail'/u.test(editorSource) &&
    /className: 'sshwsp-dialog-footer', children: \[\s*testLine !== null/u.test(editorSource) &&
    !/onTestResult/u.test(editorSource) && !/onTestResult: reportToast/u.test(client) &&
    !/sshwsp-probe-ok/u.test(editorSource) && !/sshwsp-probe-err/u.test(editorSource))

  // ---- panel tabs
  // Sections are counted per pane: one landing in two panes renders duplicate ids,
  // and one landing in none vanishes while the panel looks complete.
  const PANE_NAMES = ['Hosts', 'Workspaces', 'Audit', 'Settings']
  // Located by name and sliced in FILE order because the audit pane is declared next
  // to settings while the tab list puts it third.
  const paneStarts = PANE_NAMES
    .map(name => ({ name, at: client.indexOf(`const pane${name} = [`) }))
    .filter(pane => pane.at >= 0)
    .sort((left, right) => left.at - right.at)
  const paneBodyOf = {}
  for (let index = 0; index < paneStarts.length; index += 1) {
    const next = index + 1 < paneStarts.length
      ? paneStarts[index + 1].at
      : client.indexOf('const panes = {', paneStarts[index].at)
    paneBodyOf[paneStarts[index].name] = next > paneStarts[index].at ? client.slice(paneStarts[index].at, next) : ''
  }
  const paneBodies = PANE_NAMES.map(name => paneBodyOf[name] ?? '')
  check('the panel declares its four panes in tab order',
    paneBodies.every(body => body.length > 0) &&
      client.includes("const PANEL_TABS = ['hosts', 'workspaces', 'audit', 'settings']") &&
      /const panes = \{\s*hosts: paneHosts,\s*workspaces: paneWorkspaces,\s*audit: paneAudit,\s*settings: paneSettings,/u.test(client),
    paneBodies.map(body => (body.length > 0 ? 'ok' : 'missing')).join(' '))
  const PANEL_SECTIONS = [
    '// ---- Hosts',
    '// ---- Port forwards',
    '// ---- Mounted workspaces',
    '// ---- Detached workspaces',
    '// ---- Persistent remote shells',
    '// ---- File references',
    '// ---- Remote environment self-check',
    '// ---- Diagnostic report',
    '// ---- The command audit',
  ]
  const doubleParked = PANEL_SECTIONS.filter(marker =>
    paneBodies.filter(body => body.includes(marker)).length !== 1)
  check('every section lives in exactly one pane',
    doubleParked.length === 0,
    doubleParked.join(' | '))
  // Grouping: hosts owns host cards and port forwards; settings merges file
  // references, preferences, the vault and the report in its four-card grid.
  check('the panes group the sections the way the tabs promise',
    paneBodyOf.Workspaces.includes('// ---- Mounted workspaces') && paneBodyOf.Workspaces.includes('// ---- Detached workspaces') &&
      paneBodyOf.Audit.includes("className: 'sshwsp-audit sshwsp-audit-full'") &&
      !paneBodyOf.Audit.includes('// ---- Diagnostic report') &&
      paneBodyOf.Hosts.includes('// ---- Port forwards') &&
      paneBodyOf.Hosts.indexOf('// ---- Port forwards') > paneBodyOf.Hosts.indexOf('sshwsp-hosts') &&
      !paneBodyOf.Settings.includes('// ---- Port forwards') &&
      !paneBodyOf.Settings.includes('forwardUnpinned') &&
      paneBodyOf.Settings.includes('// ---- Persistent remote shells') &&
      paneBodyOf.Settings.includes('// ---- File references') &&
      paneBodyOf.Settings.includes('// ---- Per-user preferences') &&
      /jsx\(PreferenceControls, \{/u.test(paneBodyOf.Settings) &&
      // The settings pane no longer repeats the command log: one ring, one table; the old marker must be GONE.
      !paneBodyOf.Settings.includes('// ---- Recent remote commands') &&
      !paneBodyOf.Settings.includes('sshwsp-cmdrow') &&
      paneBodyOf.Settings.includes('// ---- Diagnostic report'),
    'a tab shows a section another tab already owns')
  check('the settings preferences render as left file card, right vault and tools cards, and a full-width report card',
    paneBodyOf.Settings.includes('supportCard:') &&
      /className: 'sshwsp-settings-cards'/u.test(client) &&
      (client.match(/className: 'sshwsp-card sshwsp-pref-card(?: [^']*)?'/gu) ?? []).length === 4 &&
      /\.sshwsp-pref-file \{ grid-column: 1; grid-row: 1 \/ span 2; \}/u.test(client) &&
      /\.sshwsp-pref-diag \{ grid-column: 1 \/ -1; grid-row: 3; \}/u.test(client))
  check('transfer policy lives inside the file reference card, not the local tools card',
    /label: t\('transfer\.policy'\)/u.test(client.slice(client.indexOf('function FileReferenceCard (props) {'), client.indexOf('function PassthroughFields'))) &&
      !/label: t\('transfer\.policy'\)/u.test(client.slice(client.indexOf('function LocalToolsCard ('), client.indexOf('function osVaultName ('))),
    'transfer policy was not moved into the file reference card')
  // Only the selected pane renders; display: none would keep all sections' effects alive.
  check('only the selected pane is rendered',
    /const visiblePane = panes\[panelTab\] \?\? paneHosts/u.test(client) &&
      /children: visiblePane/u.test(client),
    'all panes mounted at once')
  check('the tab row is a real tablist',
    /className: 'sshwsp-tabs',\s*\n?\s*role: 'tablist'/u.test(client) &&
      /role: 'tab',/u.test(client) &&
      /'aria-selected': id === panelTab \? 'true' : 'false'/u.test(client) &&
      /'aria-controls': PANEL_TABPANEL_ID/u.test(client) &&
      /tabIndex: id === panelTab \? 0 : -1/u.test(client) &&
      /role: 'tabpanel'/u.test(client) &&
      /'aria-labelledby': panelTabIdOf\(panelTab\)/u.test(client),
    'missing roving tabindex, selection state, or the panel association')
  check('arrow keys move between tabs and the move takes focus with it',
    /event\.key === 'ArrowRight'/u.test(client) && /event\.key === 'Home'/u.test(client) &&
      /selectPanelTab\(PANEL_TABS\[next\]\)/u.test(client) &&
      /if \(button instanceof HTMLElement\) button\.focus\(\)/u.test(client),
    'a keyboard user could select a tab they cannot see the focus on')
  // The host unmounts the panel on return to the conversation, so the tab choice lives in module state.
  check('the selected tab survives the panel remounting',
    /let panelTabChoice = 'hosts'/u.test(client) &&
      /React\.useState\(panelTabChoice\)/u.test(client) &&
      /panelTabChoice = id/u.test(client),
    'a per-mount tab resets on every re-entry')
  check('switching tabs puts the new pane back at the top',
    /scroller\.scrollTop = 0/u.test(client) && /closest\('\.sshwsp'\)/u.test(client),
    'switching halfway down a section lands halfway down the next one')
  // Centred content with side whitespace, matching the Host page, rather than edge-to-edge.
  const stylesText = clientPartSource(packageRoot, 'client.styles.js')
  check('the panel content sits in a centred, width-capped column',
    /\.sshwsp \{[^}]*padding: 0;/u.test(stylesText) &&
      /\.sshwsp-panel-inner \{[^}]*max-width: 980px/u.test(stylesText) &&
      /\.sshwsp-panel-inner \{[^}]*margin: 0 auto/u.test(stylesText) &&
      /\.sshwsp-panel-inner \{[^}]*padding: 72px 24px 40px/u.test(stylesText),
    'the column either lost its cap or its side padding')
  // Percentage padding resolves against the container; calc(50% - 360px) eats the column. Centre with margins.
  check('the centred column is sized by its cap, never by percentage padding',
    !/\.sshwsp-panel-inner \{[^}]*padding:[^;}]*%/u.test(stylesText) &&
      !/\.sshwsp-panel-inner \{[^}]*padding:[^;}]*calc\(50%/u.test(stylesText),
    'a percentage padding resolves against the container, not the capped box')
  check('the tab labels exist in both dictionaries',
    ['panel.tabHosts', 'panel.tabWorkspaces', 'panel.tabAudit', 'panel.tabSettings', 'panel.tabsLabel']
      .every(key => (client.match(new RegExp(`'${key.replace(/\./gu, '\\.')}':`, 'gu')) ?? []).length === 2),
    'a tab without a label renders as its key in one language')
  // The list is ids, not records: dereferencing a string yields undefined, labels fold
  // to empty, ids become sshwsp-tab-undefined, and nothing throws.
  check('the tab row iterates the id list rather than record fields',
    /const PANEL_TABS = \['hosts', 'workspaces', 'audit', 'settings'\]/u.test(client) &&
      /PANEL_TABS\.map\(id => jsx\('button'/u.test(client) &&
      /children: t\(PANEL_TAB_KEYS\[id\]\)/u.test(client),
    'an id list read as records renders empty labels and one shared pane')

  // ---- the status dot
  // This pins the SHAPE of the verdict's rendering, not "a dot exists": an always-green
  // dot asserts health it never checked.
  const cardAt = client.indexOf('function DiagnosisSummary (')
  const cardEnd = cardAt >= 0 ? client.indexOf('\nfunction ', cardAt + 10) : -1
  const diagCard = cardAt >= 0 ? client.slice(cardAt, cardEnd > cardAt ? cardEnd : undefined) : ''
  check('the report title carries a status dot',
    /className: 'sshwsp-report-title'/u.test(diagCard) && /sshwsp-dot sshwsp-dot-\$\{dotTone\}/u.test(diagCard),
    'the verdict needs a mark beside the title, not another sentence')
  check('the dot distinguishes all four states from the server verdict',
    /const dotTone = diagnosis\?\.state === 'error' \? 'err' : diagnosis\?\.state === 'warn' \? 'warn' : diagnosis\?\.state === 'ok' \? 'ok' : 'off'/u.test(diagCard) &&
      !/const dotTone = [^\n]*errorCount/u.test(diagCard),
    'error / warn / ok / unknown must follow the server verdict so the dot agrees with the pasted report')
  check('...with red for error, amber for warn, green for ok and a neutral grey for unknown',
    /\.sshwsp-dot-err \{ background: var\(--sshwsp-danger\)/u.test(stylesText) &&
      /\.sshwsp-dot-warn \{ background: var\(--sshwsp-warn\)/u.test(stylesText) &&
      /\.sshwsp-dot-ok \{ background: var\(--sshwsp-success\)/u.test(stylesText) &&
      /\.sshwsp-dot-off \{ background: var\(--sshwsp-muted\)/u.test(stylesText),
    'error must be red, warning amber, ok green and unknown neutral')
  check('the dot is not hardcoded to a single state',
    !/className: 'sshwsp-dot sshwsp-dot-ok'/u.test(diagCard),
    'a literal green dot asserts health nothing checked')
  check('the dot has a role and a label for screen readers',
    /role: 'img'/u.test(diagCard) && /'aria-label': dotLabel/u.test(diagCard) && /title: dotLabel/u.test(diagCard),
    'colour alone carries no information for a reader who cannot see it')
  check('the issue list renders in the dialog while the card summary is plain text',
    /jsxs\('div', \{ className: 'sshwsp-diag-summary'/u.test(diagCard) &&
      !/onClick:/u.test(diagCard.slice(diagCard.indexOf("className: 'sshwsp-diag-summary'"), diagCard.indexOf('slotMissing &&'))) &&
      /jsx\(DiagnosisIssueRow, \{/u.test(dialogs) &&
      /children: finding\.detail/u.test(dialogs) &&
      /findingTitleOf\(first, t\)/u.test(client),
    'the card summary should be non-interactive and the dialog keeps the issue rows')
  check('...and the card shows error and warning counts with a healthy fallback',
    /sshwsp-diag-pill-err/u.test(diagCard) && /sshwsp-diag-pill-warn/u.test(diagCard) &&
      /sshwsp-diag-pill-unknown/u.test(diagCard) && /sshwsp-diag-pill-ok/u.test(diagCard) &&
      /diagnosis\.unknownBadge/u.test(diagCard) &&
      /diagnosisSummaryTitle.*unknownCount|diagnosis\.summaryTitle', \{ err: errorCount, warn: warnCount, unknown: unknownCount \}/u.test(diagCard) &&
      !/\.slice\(0, 0\)/u.test(diagCard),
    'three counts or healthy state are missing')
  check('...and a host-key finding offers the go-confirm action',
    /finding\.id === 'host-key' && typeof finding\.alias === 'string' && jsx\('button'/u.test(dialogs) &&
      /onConfirmKey\(finding\.alias\)/u.test(dialogs) &&
      /selectPanelTab\('hosts'\); showTrustDialog\(alias\)/u.test(client) &&
      /t\('diagnosis\.confirmKey'\)/u.test(dialogs),
    'the warning must lead to the card that asks for the fingerprint confirmation')
  // The verdict is computed on the server from the same fields the report prints.
  check('the dot reads the server verdict rather than deriving its own',
    /const diagnosis = status\.diagnosis/u.test(client),
    'a client-side re-derivation is a second implementation of the same judgement')

  // The hint states what the text contains; the no-upload stance lives in the report's closing note.
  check('the panel hint describes the contents only',
    /'support\.hint': '版本、补丁状态/u.test(client) &&
      !/support\.hint': '[^']*不会上传/u.test(client),
    'the hint still carries the upload promise')
}

// ---------------------------------------------------------------------------
console.log('\n[a11y: the fourth dialog, the rows, and the row menu]')
//
// The panel had four dialogs and wired three: DirectoryBrowser looked covered but
// focus walked through it. Browser rows were clickable divs with a focus ring, and
// the row menu — the only route to download/upload/add — had menu roles but no focus
// management, arrow keys or non-mouse opening. These pin the shapes that enable it.
{
  const source = clientSource(packageRoot)

  /**
   * The body of one top-level module function, with its comments removed.
   *
   * isLive anchors on function RemoteWorkspacePanel and takes the first match, which
   * resolves top-level helpers to nothing; slicing and stripping answers the same
   * "is this live code" question for the region that matters.
   */
  const bodyOf = (name) => {
    // Three declaration shapes, each recording where its body ends. Without that a
    // const name = async () => helper sliced to '' and !liveIn passed on nothing.
    const forms = [
      { prefix: 'async function ' + name + ' (', ends: ['\n    function ', '\n    async function ', '\n    const '] },
      { prefix: 'function ' + name + ' (', ends: ['\n    function ', '\n    async function ', '\n    const '] },
      { prefix: 'const ' + name + ' = ', ends: ['\n    const ', '\n    function ', '\n    async function '] },
    ]
    for (const form of forms) {
      const start = source.indexOf(form.prefix)
      if (start < 0) continue
      const nexts = form.ends.map(end => source.indexOf(end, start + 1)).filter(index => index >= 0)
      const end = nexts.length === 0 ? start + 12000 : Math.min(...nexts)
      return source.slice(start, end)
        .replace(/\/\*[\s\S]*?\*\//gu, ' ')
        .replace(/\/\/[^\n]*/gu, ' ')
    }
    return ''
  }
  const liveIn = (name, re) => re.test(bodyOf(name))

  // The slicer is what every assertion trusts: a missing name must never read as "absent".
  check('the body slicer finds arrow-function helpers too',
    bodyOf('handleEntry').includes('const handleEntry = ') && bodyOf('runUploadJob').includes('async function runUploadJob'),
    'an arrow helper slices to nothing, so every assertion about it is vacuous')

  {
    const placeMenuAt = new Function(`${bodyOf('placeMenuAt')}; return placeMenuAt`)()
    const cases = [
      ['room below and right', placeMenuAt(300, 600, 160, 100, 1280, 800), { left: 300, top: 600 }],
      ['near bottom flips above the pointer', placeMenuAt(300, 740, 160, 180, 1280, 800), { left: 300, top: 560 }],
      ['near the bottom with no room above is clamped inside', placeMenuAt(300, 150, 160, 250, 1280, 300), { left: 300, top: 42 }],
      ['near right edge flips left of the pointer', placeMenuAt(1150, 400, 200, 100, 1280, 800), { left: 950, top: 400 }],
      ['wider than the room on either side is clamped left', placeMenuAt(50, 400, 260, 100, 300, 800), { left: 32, top: 400 }],
    ]
    for (const [name, got, want] of cases) {
      check(`menu placement: ${name}`, got.left === want.left && got.top === want.top, JSON.stringify(got))
    }
  }

  check('the menu is measured in both directions before placing',
    liveIn('openMenuAt', /const box = el\.getBoundingClientRect\(\)/u) &&
      liveIn('openMenuAt', /const sheetHeight = box\.height > 0 \? box\.height/u) &&
      liveIn('openMenuAt', /placeMenuAt\(x, y, sheetWidth, sheetHeight, window\.innerWidth, window\.innerHeight\)/u) &&
      !liveIn('openMenuAt', /window\.innerHeight - 120/u),
    'a hard-coded reserve clips menus taller than it when opened near the bottom')
  check('scrolling a menu\'s own list keeps it open',
    liveIn('openMenuAt', /if \(target instanceof Node && el\.contains\(target\)\) return/u),
    'the capture scroll listener would dismiss a tall menu on wheel or keyboard focus scroll')

  check('the browser dialog claims the dialog role',
    liveIn('DirectoryBrowser', /useDialogA11y\(\{/u) &&
      liveIn('DirectoryBrowser', /className: 'sshwsp-dialog sshwsp-dialog-fill', \.\.\.dialog\.props/u),
    'the fourth dialog renders without role="dialog" / aria-modal / focus trap')
  check('...and its title is the label the dialog announces',
    liveIn('DirectoryBrowser', /id: dialog\.titleId, children: t\('browser\.title'/u),
    'aria-labelledby points at nothing')

  // A directory row is a button; a file row (only when "show files" is on) stays inert,
  // since the picker can only mount a directory.
  check('a directory row is a real button control',
    liveIn('DirectoryBrowser', /return jsx\('button', \{[\s\S]{0,600}?className: isPicked[\s\S]{0,160}?'sshwsp-entry sshwsp-entry-dir'/u) &&
      !/rowcheck|type: 'checkbox'/u.test(bodyOf('DirectoryBrowser')),
    'a directory row is no longer a button, or a checkbox column came back')
  check('...and a file row is rendered, but is not a control',
    liveIn('DirectoryBrowser', /if \(entry\.type !== 'directory'\) \{[\s\S]{0,400}?jsx\('div', \{[\s\S]{0,200}?sshwsp-entry-file/u) &&
      !/entry\.type !== 'directory'[\s\S]{0,600}?onClick/u.test(bodyOf('DirectoryBrowser')),
    'a file row is missing, or it grew a click handler')
  // One picked row, not a selection set: the picker has exactly one verb.
  check('...and the picker holds one picked row, not a selection set',
    liveIn('DirectoryBrowser', /const \[picked, setPicked\] = React\.useState\(null\)/u) &&
      liveIn('DirectoryBrowser', /setPicked\(full\)/u) &&
      !/rowClassName|rowChildren|selectReduce/u.test(bodyOf('DirectoryBrowser')) &&
      !/new Set\(|new Map\(/u.test(bodyOf('DirectoryBrowser')),
    'a batch selection set came back to a picker with one verb')
  check('...and both pickers ask for the listing the preference names',
    (source.match(/const listingQuery = pickerShowsFiles\(\) \? '' : '&dirs=1'/gu) ?? []).length === 2 &&
      (source.match(/\$\{listingQuery\}/gu) ?? []).length === 2 &&
      !/BROWSE_LIST_LIMIT\}&all=1/u.test(source),
    'a picker no longer derives its listing from the show-files preference')

  // Single click PICKS, double click ENTERS: single-click-to-enter made listings
  // unreadable. Keyboard activation arrives as a click with detail === 0: it picks,
  // and pressing it again on the picked row enters.
  check('a single click picks a row and a double click enters it',
    liveIn('DirectoryBrowser', /onDoubleClick: \(\) => handleEntry\(entry\)/u) &&
      liveIn('DirectoryBrowser', /if \(event\.detail === 0 && isPicked\) \{ handleEntry\(entry\); return \}/u) &&
      liveIn('DirectoryBrowser', /setPicked\(full\)/u),
    'a single click navigates again, or a keyboard user cannot pick and then enter')
  check('...and the remote workspace picker uses the same gesture',
    liveIn('RemoteWorkspaceDialog', /onDoubleClick: \(\) => handleEntry\(entry\)/u) &&
      liveIn('RemoteWorkspaceDialog', /if \(event\.detail === 0 && isPicked\) \{ handleEntry\(entry\); return \}/u) &&
      liveIn('RemoteWorkspaceDialog', /setPicked\(full\)/u),
    'the two directory pickers disagree about how a row is picked and entered')
  // The pick has to be the thing the verb acts on, or it is decoration.
  check('the mount target is the picked row, else the listed directory',
    liveIn('DirectoryBrowser', /const target = picked \?\? path/u) &&
      liveIn('DirectoryBrowser', /remotePath: target,/u),
    'the pick is decoration: the request still mounts the listed directory')
  check('...and creating a workspace uses the same rule',
    liveIn('RemoteWorkspaceDialog', /const target = picked \?\? path/u) &&
      liveIn('RemoteWorkspaceDialog', /remotePath: target,/u),
    'a workspace would be created at the listed directory no matter which row was picked')
  // A refresh can remove the picked row; the pick must clear too or the verb acts on nothing.
  check('...and a new listing drops the pick',
    liveIn('DirectoryBrowser', /setPicked\(null\)/u) &&
      liveIn('RemoteWorkspaceDialog', /setPicked\(null\)/u),
    'an invisible target survives a refresh')
  check('the picked row is painted and announced',
    /\.sshwsp-entry-picked \{[^}]*box-shadow/u.test(source) &&
      (source.match(/'aria-current': isPicked \? 'true' : undefined/gu) ?? []).length === 2,
    'a pick with no visible state is a pick the user cannot verify')
  // Buttons name their target and the dialog states it, because the path bar keeps showing the listed directory.
  check('the target is stated in words, not only in a tooltip',
    /t\('browser\.picked', \{ path: target \}\)/u.test(source) &&
      /t\('remote\.picked', \{ path: target \}\)/u.test(source) &&
      /title: target \?\? undefined/u.test(source) &&
      (source.match(/'browser\.picked': '[^']*'|'remote\.picked': '[^']*'/gu) ?? []).length === 4,
    'the visible path and the acted-on path can disagree without a word about it')

  // Writability is a second, guarded pass: the browse request never waits for a
  // probe, an unjudged directory still blocks creation, and a failed probe says
  // why next to a retry instead of leaving a dead button.
  check('the remote workspace dialog asks for writability in a second request',
    liveIn('RemoteWorkspaceDialog', /const requestUrl = `\$\{API\.ls\}/u) &&
      liveIn('RemoteWorkspaceDialog', /await fetchJson\(requestUrl\)/u) &&
      liveIn('RemoteWorkspaceDialog', /withWritable=1/u) &&
      liveIn('RemoteWorkspaceDialog', /if \(verdict === null\) probeWritable\(/u),
    'the verdict is not fetched after the listing, or the browse request includes the probe')
  check('...with the loadSeq guard discarding answers for a directory already left',
    liveIn('RemoteWorkspaceDialog', /const probeWritable = React\.useCallback\(\(url, seq\) => \{/u) &&
      (bodyOf('RemoteWorkspaceDialog').match(/seq !== loadSeq\.current/gu) ?? []).length >= 2,
    'a stale verdict can overwrite the directory now on screen')
  check('...and creation waits for an explicit true, not "not false"',
    liveIn('RemoteWorkspaceDialog', /const \[writable, setWritable\] = React\.useState\(null\)/u) &&
      liveIn('RemoteWorkspaceDialog', /writable !== true/u) &&
      !liveIn('RemoteWorkspaceDialog', /!writable/u),
    'an unjudged directory can create a workspace, or the tri-state regressed to a boolean')
  check('...and a failed probe names its reason and offers a retry',
    liveIn('RemoteWorkspaceDialog', /setWritableError\(/u) &&
      liveIn('RemoteWorkspaceDialog', /recheckWritability/u) &&
      /t\('remote\.writableChecking'\)/u.test(bodyOf('RemoteWorkspaceDialog')) &&
      /t\('remote\.writableUnknown', \{ msg: writableError \}\)/u.test(bodyOf('RemoteWorkspaceDialog')) &&
      /t\('remote\.retry'\)/u.test(bodyOf('RemoteWorkspaceDialog')),
    'the checking state or the failed-verdict explanation is missing')
  for (const key of ['remote.writableChecking', 'remote.writableUnknown', 'remote.retry']) {
    const definitions = source.split(`'${key}':`).length - 1
    check(`${key} is defined in both locales`, definitions === 2, `found ${definitions} definition(s)`)
  }

  // ONE scrollport per dialog, and it is the LIST: nested max-heights clipped rows
  // unreachably, while scrolling the body slid the form and path bar away. The body is
  // a non-scrolling flex column; the list takes the remaining height.
  check('the directory list is the dialog\'s one scrollport',
    /\.sshwsp-browser-list \{[^}]*overflow-y: auto/u.test(source) &&
      /\.sshwsp-dirlist \{[^}]*overflow-y: auto/u.test(source) &&
      !/\.sshwsp-browser-list \{[^}]*max-height/u.test(source) &&
      !/\.sshwsp-dirlist \{[^}]*max-height/u.test(source),
    'a list caps its own height or stopped scrolling, so the dialog has two scrollers or none')
  check('...and the dialog body is a flex column, never a second scroller',
    /\.sshwsp-dialog-body \{[^}]*overflow: hidden/u.test(source) &&
      /\.sshwsp-dialog-body \{[^}]*display: flex/u.test(source) &&
      !/\.sshwsp-dialog-body \{[^}]*overflow-y: auto/u.test(source),
    'the body scrolls too, so the form slides out of view while the list is being read')
  check('...and the fixed head of each list dialog does not shrink away',
    /\.sshwsp-form \{[^}]*flex: 0 0 auto/u.test(source) &&
      /\.sshwsp-browser-header \{[^}]*flex: 0 0 auto/u.test(source) &&
      !/\.sshwsp-browser-header \{[^}]*position: sticky/u.test(source),
    'the form or the path bar is still a flex-shrinking or sticky element of a list that no longer scrolls under it')
  // The fill dialog needs a bounded box for flex: 1, but a fixed height left blank
  // space under three rows. The floor gives flex a height and the cap limits grown
  // lists — and the cap must not be tighter than the base dialog's.
  const fillRule = source.match(/\.sshwsp-dialog-fill \{[^}]*\}/u)?.[0] ?? ''
  const baseDialogRule = source.match(/\.sshwsp-dialog \{[^}]*\}/u)?.[0] ?? ''
  const baseCap = baseDialogRule.match(/max-height: ([^;]+);/u)?.[1] ?? ''
  check('...which needs a floor, not a fixed height, for flex to divide',
    /height: auto;/u.test(fillRule) &&
      /min-height: min\(360px, 60vh\)/u.test(fillRule) &&
      baseCap !== '' &&
      fillRule.includes(`max-height: ${baseCap}`) &&
      (source.match(/className: 'sshwsp-dialog sshwsp-dialog-fill'/gu) ?? []).length === 2,
    'a max-height-only dialog shrinks to its content, so the list never scrolls; a fixed height leaves blank space under a short list; a cap tighter than the base dialog is silently overridden by it')
  check('...and the form above the list never becomes a scroller of its own',
    /\.sshwsp-form \{[^}]*box-sizing: border-box/u.test(source) &&
      !/\.sshwsp-form \{[^}]*overflow-y: auto/u.test(source),
    'a scrolling form hides the field the user is typing into, right next to a scrolling list')
  check('...and a short window tightens the chrome instead of squeezing the list',
    /@media \(max-height: 620px\) \{\s*\.sshwsp-form \{ padding: 10px 20px/u.test(source) &&
      /@media \(max-height: 500px\) \{[^}]*\.sshwsp-dialog-fill \{ height: calc\(100vh - 12px\)/u.test(source) &&
      /@media \(max-height: 500px\) \{[\s\S]{0,400}?\.sshwsp-dirlist-hint \{ display: none/u.test(source),
    'the dialog keeps its 88vh height and full padding at 380px, so the title bar and form leave the listing 23 pixels')
  check('...and the browser frame is not a scroll container either',
    /\.sshwsp-browser \{[^}]*overflow: clip/u.test(source),
    "overflow: hidden makes the frame a scroll container whose sticky child never sticks")
  // The frame belongs to the dialog, not a second bordered box inside it; rows,
  // toolbar and target line share the dialog's inset.
  check('...and the picker IS the dialog body, not a box inside it',
    !/\.sshwsp-browser \{[^}]*border:/u.test(source) &&
      /\.sshwsp-browser-header \{[^}]*padding: 10px 20px/u.test(source) &&
      /\.sshwsp-entry \{[^}]*padding: 8px 20px/u.test(source),
    'an inner frame told the eye this listing was a different surface than the dialog it fills')
  check('...and the target line is a status under the list, at the dialog inset',
    /\.sshwsp-picked \{[^}]*padding: 10px 20px/u.test(source) &&
      /\.sshwsp-picked \{[^}]*font-size: var\(--sshwsp-font-xs\)/u.test(source) &&
      /\.sshwsp-picked \{[^}]*border-top/u.test(source),
    'the line that names where the workspace lands sat 2px from the edge, in mono, above the rows it describes')
  check('...and every dialog opens with a title AND a close button',
    !/sshwsp-dialog-title/u.test(clientPartSource(packageRoot, 'client.dialogs.js')) &&
      !/title\.className = 'sshwsp-dialog-title'/u.test(source) &&
      // Seven in the dialog chunk (host editor, directory browser, local key browser,
      // report, power-off, host-key trust, connection failure detail), plus the
      // new-workspace wizard chunk.
      (source.match(/className: 'sshwsp-dlg-head'/gu) ?? []).length === 8,
    'a plain title bar left the picker and the host editor with the footer button as their only exit')

  // The menu: focus moves in, arrows navigate, Escape/Tab close, and it opens without a mouse.
  check('the menu lifecycle takes focus when a menu opens',
    liveIn('openMenuAt', /firstEnabled\(\)\[0\]\?\.focus\?\.\(\)/u),
    'focus stays on the trigger, so ArrowDown does nothing')
  check('...and reuses the shared index arithmetic',
    liveIn('openMenuAt', /nextMenuIndex\(event\.key, current, items\.length\)/u),
    'a second copy of the wrap arithmetic is how one menu wraps and another does not')
  check('...returns focus to the element that opened it',
    liveIn('openMenuAt', /taskMenuOpener = document\.activeElement/u) &&
      liveIn('closeTaskMenu', /document\.contains\(opener\)\) opener\.focus\(\)/u),
    'closing leaves focus on a removed node')
  check('...can be opened from the keyboard',
    liveIn('installTreeMenuBridge', /event\.key !== 'ContextMenu'/u) &&
      liveIn('installTreeMenuBridge', /event\.shiftKey && event\.key === 'F10'/u),
    'the menu is reachable only by right-click')
  check('...and both openers share one anchor computation',
    liveIn('installTreeMenuBridge', /const openForRow = \(row, event\) =>/u) &&
      (bodyOf('installTreeMenuBridge').match(/openForRow\(row, /gu) ?? []).length === 2,
    'the keyboard path would place the menu at a different spot than the pointer path')

  // Below the rows, the gesture's default is "nothing happens": the alias button lives
  // in the panel header, a sibling of the scrolled list, so the search widens to the
  // PAGE the pointer is in — and stops there. Widening to document let a conversation
  // right-click borrow the first rendered file panel's menu, even a local panel's.
  check('the blank-area menu widens to the Files page, not the document',
    liveIn('installTreeMenuBridge', /const scope = blankMenuScopeOf\(target\)/u) &&
      liveIn('blankMenuScopeOf', /const page = target\.closest\(OS_PAGE_SELECTOR\)/u) &&
      liveIn('blankMenuScopeOf', /page\.querySelector\('\[data-sshwsp-dir\]'\)/u),
    'a single-container lookup answers nothing whenever the header is a sibling of the list')
  check('...and never reaches past that page for a button',
    // openForBlank is an inner arrow, sliced by its own declaration (not bodyOf):
    // no document may appear in it, or a conversation click could borrow another panel.
    (() => {
      const body = bodyOf('installTreeMenuBridge')
      const start = body.indexOf('const openForBlank = (event, target) => {')
      if (start < 0) return false
      const end = body.indexOf('\n      }', start)
      const slice = end < 0 ? body.slice(start) : body.slice(start, end)
      return !/document/u.test(slice) && !/holders/u.test(body)
    })(),
    'a document-level fallback is how the conversation window opened a file panel menu')

  // The browser reduces every dead-on-wire upload to "Failed to fetch"; both paths must
  // translate it, while refusals or real remote errors pass through untouched.
  check('the browse dialog no longer offers a transfer path of its own',
    !/enqueueUploads|pickFileTarget|handleUpload|handleDownload/u.test(bodyOf('DirectoryBrowser')),
    'a second upload or download path would bypass the queue')
  check('...and the queue worker explains a network-level failure',
    liveIn('runUploadJob', /describeNetworkError\(err, startedAt\)/u),
    'the toast repeats `Failed to fetch`')
  check('...naming the elapsed time, and telling an instant failure from a timeout',
    liveIn('describeNetworkError', /'transfer\.networkFailFast' : 'transfer\.networkFail'/u),
    'the message cannot distinguish a dead socket from a five-minute cut-off')
  check('...while passing a real server sentence through unchanged',
    liveIn('describeNetworkError', /if \(!isNetworkFailure\(err\)\) return message/u),
    'a 403 reason would be replaced by a generic network message')

  // These helpers are async function, which bodyOf (keyed on 'function name (') cannot
  // find, so a liveIn check could pass on an empty body; the declaration prefix is pinned too.
  check('the copy and mount helpers are declared where the slicer can see them',
    /    async function copyRowPath \(/u.test(source) && /    async function mountRowAsRoot \(/u.test(source),
    'an `async function` is invisible to bodyOf, so liveIn would test an empty slice')
  check('the row menu offers copying the path',
    liveIn('rowMenuModel', /translate\('rowmenu\.copyPath'\)/u),
    'the row menu has no copy action')
  check('...copying the ssh:// spelling, not the bare remote path',
    liveIn('copyRowPath', /writeText\(absPath\)/u),
    'a bare /home/x paste names a path on whatever machine the reader is on')
  check('...and reports a refused clipboard instead of failing silently',
    liveIn('copyRowPath', /translate\('rowmenu\.copyUnavailable'\)/u) &&
      (bodyOf('copyRowPath').match(/rowmenu\.copyUnavailable/gu) ?? []).length === 2,
    'a copy that quietly did nothing leaves stale clipboard content behind')
  check('the row menu offers rename and delete for remote rows',
    liveIn('rowMenuModel', /translate\('rowmenu\.rename'\)/u) &&
      liveIn('rowMenuModel', /translate\('rowmenu\.delete'\)/u),
    'the row menu has no rename/delete actions')
  check('...and both are appended to every menu, not only inside the remote branch',
    /const destructive = \[\]/u.test(bodyOf('rowMenuModel')) &&
      /return \[\.\.\.items, \.\.\.destructive\]/u.test(bodyOf('rowMenuModel')),
    'rename/delete sit inside the remote-only branch')
  check('...at most eight descriptors, and ONE renderer that draws them',
    (bodyOf('rowMenuModel').match(/id: '/gu) ?? []).length <= 8 &&
      (source.match(/createTransferItem\(/gu) ?? []).length === 1 &&
      (source.match(/createMenuSeparator\(\)/gu) ?? []).length === 1 &&
      !/menuitem-desc/u.test(bodyOf('rowMenuModel')),
    'a second renderer, a description line, or more than eight items came back')
  // No second batch verb: one item, one label; resolveTargets alone decides what it acts on.
  check('...and there is exactly one download verb, whatever the selection',
    (bodyOf('rowMenuModel').match(/translate\('transfer\.download'\)/gu) ?? []).length === 1 &&
      !/batch/u.test(bodyOf('rowMenuModel')) &&
      (bodyOf('rowMenuModel').match(/translate\('rowmenu\.delete'\)/gu) ?? []).length === 1,
    'a second, selection-sized verb came back into the row menu')
  check('...with its own rule directly above the destructive group',
    /destructive\[0\]\.separatorBefore = true/u.test(bodyOf('rowMenuModel')) &&
      /if \(entry\.separatorBefore === true\) menu\.appendChild\(createMenuSeparator\(\)\)/u.test(bodyOf('renderMenuDom')),
    'the group rule is sniffed off the last child again, or the destructive group lost it')
  check('...and a right-click hands the whole selection to the model',
    (() => {
      const body = bodyOf('installTreeMenuBridge')
      // The bridge must not pre-filter selection; "this row vs these rows" lives in ONE function.
      return /openTaskMenu\(ctx, path, kind === 'directory', treeRootOf\(row\), x, y, undefined, \{ items: selected \}\)/u.test(body) &&
        !/inSelection/u.test(body) &&
        /resolveTargets\(clickedRow, selection\?\.items\)/u.test(bodyOf('rowMenuModel'))
    })(),
    'the bridge decided the target set before resolveTargets could')
  check('the fallback menu wears the Host context menu metrics, and the chooser keeps its two-line size',
    // The plugin context-menu sheet stands in when the Host has no menu service or
    // refuses to open one, so it must measure like the Host's: content-sized 144–360px,
    // 16px radius, 34px rows at 6px 8px padding, 12px item radius.
    /\.sshwsp-flowmenu \{[^}]*width: max-content; min-width: min\(144px, calc\(100vw - 24px\)\); max-width: min\(360px, calc\(100vw - 24px\)\)/u.test(source) &&
      /\.sshwsp-flowmenu \{ position: fixed;[^}]*border-radius: var\(--sshwsp-radius-lg\)/u.test(source) &&
      /\.sshwsp-menuitem \{[^}]*min-height: 34px;[^}]*padding: 6px 8px;[^}]*border-radius: var\(--sshwsp-radius-md\)/u.test(source) &&
      /\.sshwsp-menusep \{ height: 0\.5px; margin: 3px 8px;/u.test(source) &&
      // The chooser keeps two-line rows, so it is the one fixed-width sheet that lets labels wrap.
      /\.sshwsp-flowmenu-roomy \{ width: 250px; max-width: none;/u.test(source) &&
      /\.sshwsp-flowmenu-roomy \.sshwsp-menuitem \{ align-items: flex-start; gap: 10px; min-height: 0; padding: 9px 10px; \}/u.test(source) &&
      /\.sshwsp-flowmenu-roomy \.sshwsp-menuitem-text \{ overflow: visible; white-space: normal; \}/u.test(source) &&
      /sshwsp-flowmenu sshwsp-flowmenu-roomy/u.test(source),
    'the fallback menu stopped matching the Host menu it stands in for, or the chooser lost its two-line rows')
  check('...and a content-sized sheet is measured, not assumed',
    // Clamp reads the mounted element; subtracting a fixed 220px would slide a 360px menu
    // off-screen. The constant remains only as a not-yet-laid-out fallback.
    /const sheetWidth = box\.width > 0 \? box\.width : FLOW_MENU_WIDTH/u.test(source) &&
      /document\.body\.appendChild\(el\)[\s\S]{0,600}?const box = el\.getBoundingClientRect\(\)/u.test(source) &&
      !/window\.innerWidth - FLOW_MENU_WIDTH - 8/u.test(source),
    'the clamp went back to a fixed width, so a wide menu can overflow')
  check('...through the SAME route the browser dialog uses',
    liveIn('mountRowAsRoot', /fetchJson\(API\.mount,/u) &&
      // handleMount is a const arrow inside the dialog; check it against the whole file.
      /const handleMount = async \(\) => \{[\s\S]{0,400}?fetchJson\(API\.mount,/u.test(source),
    'two mount implementations would drift')

  // The toast window (2026-11): ONE seven-second window for every kind.
  //
  // Failures used to persist until clicked because a failure toast is a failed tree
  // transfer's only report. But a one-slot toast let a standing failure hide the next
  // message, including the success of the retry that fixed it. The alert role, keyboard
  // path and focus reachability survive and are asserted against armToast.
  const windowMatch = /const TOAST_DISMISS_MS = (\d+)/u.exec(source)
  const windowMs = windowMatch === null ? null : Number(windowMatch[1])
  check('one constant owns the toast window, and it is seven seconds',
    windowMs === 7000,
    windowMatch === null ? 'TOAST_DISMISS_MS is not defined' : `ms=${windowMs}`)
  check('no toast path still carries the old 3.5-second split',
    !source.includes('3500') && !/toast\.kind !== 'ok'/u.test(source),
    'a literal 3500 or a `kind !== ok` guard survives, so one path was missed')
  check('the tree-gesture toast expires on that constant',
    liveIn('armToast', /domToastTimer = setTimeout\(dismiss, TOAST_DISMISS_MS\)/u),
    'the DOM path uses a different (or no) window')
  check('the panel uses the same DOM notice, so there is one clock',
    /const reportToast = \(input, kind\) => notifyUser\(input, kind\)/u.test(source) &&
      !/const \[toast, setToast\] = React\.useState/u.test(source) &&
      !/toastHeld/u.test(source),
    'a second React toast would own a second timer and a second node')
  check('the panel can hand a failure a code, raw detail and safe retry',
    /reportToast\(toastError\(/u.test(source) && /reportToast\(await/u.test(source),
    'the panel still reports every failure as an unexplained sentence')
  check('the pointer resting on a notice holds its clock',
    liveIn('armToast', /addEventListener\('mouseenter'/u) &&
      liveIn('armToast', /addEventListener\('mouseleave'/u),
    'the sentence being read can expire under the cursor')
  check('...and leaving restarts the window rather than resuming the remainder',
    liveIn('armToast', /schedule\(\)/u),
    'a paused notice would resume with almost no time left')
  check('an expiring failure still interrupts, and still says why',
    bodyOf('renderToast').includes("el.setAttribute('role', failure ? 'alert' : 'status')"),
    'a polite announcement can be removed mid-sentence')
  check('...and stays dismissible without a mouse, without stealing focus',
    liveIn('renderToast', /el\.tabIndex = 0/u) &&
      liveIn('armToast', /event\.key === 'Escape'/u) &&
      !liveIn('armToast', /el\.focus\(\)/u),
    'the keyboard path exists but the toast takes the caret when it appears')
  check('...and hands focus back when it is closed from inside',
    liveIn('dismissToast', /el\.contains\(active\)/u) &&
      liveIn('dismissToast', /returnFocus\.focus\(\)/u),
    'removing the focused node drops focus to <body>')
}


// ---------------------------------------------------------------------------
// The map at the top of the bundle must describe the bundle
// ---------------------------------------------------------------------------
// The rule lives in scripts/check/client-map.mjs for npm run check; this suite reports it.
{
  const verdict = compareClientMap()
  const described = verdict.parts.filter(part => part.entries.length > 0)
  check('the map lists at least one section', described.length > 0 && described.every(part => part.sections.length > 0),
    JSON.stringify(verdict.parts.map(part => ({ name: part.name, sections: part.sections.length }))))
  for (const part of verdict.parts) {
    if (part.entries.length === 0) continue
    check(`${part.name}: the map numbers its entries consecutively from 1`, part.numbersOk)
    check(`${part.name}: every section banner appears in the map`, part.missingFromMap.length === 0,
      `missing ${JSON.stringify(part.missingFromMap)}`)
    check(`${part.name}: the map names no section that does not exist`, part.phantomInMap.length === 0,
      `phantom ${JSON.stringify(part.phantomInMap)}`)
    check(`${part.name}: the map lists the sections in file order`, part.orderOk,
      JSON.stringify({ map: part.entries, actual: part.sections }))
    check(`${part.name}: no banner describes an empty section`, part.emptySections.length === 0,
      JSON.stringify(part.emptySections))
  }
}

// ---------------------------------------------------------------------------
// Explicit source order is data, and every manifest must be complete
// ---------------------------------------------------------------------------
{
  const verdict = checkSourceOrders(packageRoot)
  check('source-order: every explicit manifest is complete', verdict.ok,
    JSON.stringify(verdict.problems))
  check('source-order: the kernel part declares its order explicitly',
    verdict.parts.some(part => part.dir === 'kernel'),
    JSON.stringify(verdict.parts.map(part => part.dir)))
}

if (failures.length > 0) {
  console.log('\nfailures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
// ---------------------------------------------------------------- provenance
console.log('\n[provenance] the panel admits how old the cached sections are')
{
  const source = clientSource(packageRoot)
  // The renderer must exist and be USED; an uncalled helper renders nothing.
  check('a provenance renderer exists', /function provenanceText/u.test(source))
  // The call must be REACHABLE inside the returned tree, not merely present: a false &&
  // replacement once stayed green while the panel showed nothing.
  check('and the panel calls it from the rendered tree',
    /jsxs\('div', \{ className: 'sshwsp',[\s\S]{0,3000}?provenanceText\(t, status\.provenance/.test(source),
    'no reachable call site')
  check('the call is not guarded by a constant',
    !/false && jsx\('div'[\s\S]{0,80}provenance/u.test(source), 'guarded by `false &&`')
  check('the capability section is the one labelled',
    /status\.provenance\?\.capabilities/u.test(source), 'capabilities not named')
  // Three kinds, three sentences: collapsing "stale" into "cached" loses an actionable
  // distinction. "At least two occurrences" (definition + renderer) is a floor, not an
  // exact count, so adding a render site does not break it.
  for (const key of ['provenance.live', 'provenance.cached', 'provenance.stale']) {
    const count = source.split(`'${key}'`).length - 1
    check(`${key} is defined in both locales`, count >= 2, `found ${count}`)
  }
  // An unrecognised label must stay visible rather than rendering blank.
  check('an unknown kind falls through to the raw value',
    /return label\.kind/u.test(source), 'no fallthrough')
}

// --- upload: transport failures are retried once and described honestly ---
//
// A dead request surfaces as "Failed to fetch" regardless of cause. Two properties
// prevent that: a transport death is retried ONCE (staging and rename make repeats
// idempotent), and the sentence is chosen by how long the attempt lasted.
{
  const client = clientSource(packageRoot)
  const routes = routeSource(packageRoot)
  check('the chunked sender retries a transport death once',
    client.includes('for (let attempt = 1; attempt <= maxAttempts; attempt += 1)'), 'no retry loop')
  check('the retry is gated on a network-level failure, never on a JSON verdict',
    /!isNetworkFailure\(err\) \|\| attempt === maxAttempts/u.test(client), 'retry gate missing')
  check('the retry gate is a shared predicate, not a second copy of the regex',
    /function isNetworkFailure \(err\)/u.test(client), 'no predicate')
  check('an instant failure is not described as a timeout',
    /transfer\.networkFailFast/u.test(client), 'fast-failure wording missing')
  // Dialog, panel header and tree row all hand files to the same queue worker and
  // sender; plain source matches suffice because each spelling is unique.
  check('every browser upload goes through the one chunked sender',
    /async function postFileInChunks \(alias, dir, file, hooks = \{\}\)/u.test(client) &&
      /await postFileInChunks\(alias, dir, file, \{/u.test(client),
    'a second upload path would report neither progress nor cancellation')
  check('...and no upload posts a File as a request body',
    (client.match(/body: file,/gu) ?? []).length === 0,
    'a Blob/File body is still posted somewhere')
  check('...while the raw streaming route stays declared server-side',
    // The route moved into lib/routes/transfers.js; the raw endpoint remains behind the raw guard.
    readFileSync(path.join(packageRoot, 'src', 'routes', 'transfers.js'), 'utf8').includes('path: ROUTES.upload') &&
      readFileSync(path.join(packageRoot, 'src', 'routes', 'transfers.js'), 'utf8').includes("guardRaw(req, res, 'POST')"),
    'the streaming route was removed, not merely left unused by the browser')
  for (const key of ['transfer.networkFailFast', 'transfer.retried']) {
    const count = client.split(`'${key}'`).length - 1
    check(`${key} is defined in both locales`, count >= 2, `found ${count}`)
  }
}

// --- upload: the chunked transport is the only browser door ---------------
//
// The queue needs byte counts and pause points between chunks, which a File body
// cannot provide (no upload-progress events, no pausing), and only this path crosses
// the packaged shell's dsh-app:// origin.
{
  const client = clientSource(packageRoot)
  const routes = routeSource(packageRoot)
  check('the browser no longer chooses an upload transport by page origin',
    !/canCarryBinaryBody|postFileAsBody/u.test(client),
    'a raw-body path is still branchable, so progress and cancel depend on the origin')
  check('the chunked transport takes the queue\'s progress and cancel hooks',
    /async function postFileInChunks \(alias, dir, file, hooks = \{\}\)/u.test(client) &&
      /hooks\?\.isCancelled/u.test(client) && /hooks\?\.onProgress/u.test(client),
    'the transport cannot report bytes or be stopped')
  check('...and stops BETWEEN chunks, where an abort leaves no staged bytes',
    /if \(isCancelled\(\)\) throw transferCancelledError\(\)/u.test(client),
    'no cancellation point before the next chunk')
  check('the chunked path posts JSON, not bytes',
    /url: API\.uploadChunk|fetch\(API\.uploadChunk/u.test(client) &&
      /body: JSON\.stringify\(body\)/u.test(client),
    'chunked request is not JSON')
  // The server reads <= 4 MiB of JSON; base64 inflates 4/3. Assert the margin numerically.
  const chunkMatch = client.match(/const UPLOAD_CHUNK_BYTES = (\d+) \* 1024 \* 1024/u)
  const chunkBytes = chunkMatch === null ? 0 : Number(chunkMatch[1]) * 1024 * 1024
  check('a chunk exists and base64 of it fits the server\'s 4 MiB JSON cap',
    chunkBytes > 0 && chunkBytes * 4 / 3 < 4 * 1024 * 1024,
    `chunk=${chunkBytes}`)
  check('a zero-byte file still sends exactly one chunk',
    /const end = Math\.min\(total, offset \+ UPLOAD_CHUNK_BYTES\)/u.test(client) &&
      /const final = end >= total/u.test(client),
    'the loop would send nothing for an empty file')
  check('a final chunk is never replayed (its rename would already be done)',
    /body\.final === true \|\| body\.abort === true \? 1 : 2/u.test(client),
    'a lost response after a successful publish would be reported as failure')
  check('a failed upload aborts its staged part instead of leaving it behind',
    /abort: true/u.test(client), 'no cleanup request')
  // The two halves must agree on the path; a typo is a 401 the user sees as "upload failed".
  const routePath = routes.match(/uploadChunk: '([^']+)'/u)
  const apiPath = client.match(/uploadChunk: '([^']+)'/u)
  check('the client and the route table name the same chunk endpoint',
    routePath !== null && apiPath !== null && routePath[1] === apiPath[1],
    `route=${routePath?.[1]} api=${apiPath?.[1]}`)
  // The encoder is extracted and run, not retyped. String.fromCharCode.apply over a
  // whole 2 MiB chunk overflows the stack, so the real one slices across that boundary.
  const encoderMatch = client.match(/function bytesToBase64 \(bytes\) \{[\s\S]*?\n    \}/u)
  check('the base64 encoder is present in the shipped source', encoderMatch !== null, 'not found')
  if (encoderMatch !== null) {
    const make = new Function('btoa', `${encoderMatch[0]}; return bytesToBase64`)
    const encode = make(globalThis.btoa)
    const sizes = [0, 1, 2, 3, 7, 0x8000, 0x8001, 100000]
    const mismatches = sizes.filter((size) => {
      const bytes = Uint8Array.from({ length: size }, (_, index) => (index * 37 + 11) % 256)
      return encode(bytes) !== Buffer.from(bytes).toString('base64')
    })
    check('the shipped encoder produces the same base64 Node does, across slice boundaries',
      mismatches.length === 0, `mismatched sizes: ${mismatches.join(',')}`)
  }
}

// ---------------------------------------------------------------------------
// --- transfer queue: one store, one notice, one width ---------------------
//
// The badge, popover rows, dialog strip and completion toast all read one store;
// these pin the shape that keeps it the single truth.
// ---------------------------------------------------------------------------
{
  const client = clientSource(packageRoot)
  const transfer = readFileSync(path.join(packageRoot, 'src', 'transfer', 'transfer.js'), 'utf8')

  check('there is exactly one queue store',
    (client.match(/let transferQueueState = /gu) ?? []).length === 1,
    'a second counter drifts the moment two views exist')
  check('...subscribed through React\'s external-store seat',
    /React\.useSyncExternalStore\(subscribeTransferQueue, transferQueueSnapshot/u.test(client),
    'a component-local copy is the second truth this feature exists to remove')
  check('the scheduler is pure and takes its clock from the action',
    /function queueReduce \(state, action\)/u.test(client) &&
      /const at = typeof action\?\.at === 'number'/u.test(client),
    'a reducer that reads Date.now cannot be replayed by a test')
  check('same host: one transfer at a time; all hosts: two',
    /const TRANSFER_QUEUE_LIMIT_TOTAL = 2/u.test(client) &&
      /const TRANSFER_QUEUE_LIMIT_PER_HOST = 1/u.test(client),
    'the two ceilings are not stated as constants')
  check('the browser\'s 1 GiB pre-check restates the server\'s own constant',
    /const TRANSFER_QUEUE_UPLOAD_LIMIT = 1024 \* 1024 \* 1024/u.test(client) &&
      /export const DEFAULT_MAX_BYTES = 1024 \* 1024 \* 1024/u.test(transfer),
    'a drift here is a 413 after sending bytes the picker should have refused')
  check('oversized picks are refused as a list, before the queue',
    /function splitOversizeFiles \(files, limit/u.test(client) &&
      /const split = splitOversizeFiles\(entries\.map\(entry => entry\.file\)\)/u.test(client),
    'a batch would discover the limit one failure at a time')
  check('progress cannot move backwards in the store',
    /bytes <= item\.bytesDone/u.test(client) && /capped <= item\.bytesDone/u.test(client),
    'a late report could rewind the bar')
  check('a percentage is only shown for a known total',
    /if \(total === null \|\| total <= 0\) return null/u.test(client),
    'an archive would read as 0% instead of "bytes received"')

  // Speed and progress rule read the STORE, never render timing.
  check('each row carries a light-blue progress rule under its name',
    /className: 'sshwsp-queuebar-fill'/u.test(client) &&
      /sshwsp-queuebar\$\{live/u.test(client) &&
      /'aria-hidden': 'true'/u.test(client),
    'a bar with no text equivalent would be the only carrier of the number')
  check('...filled from the known percentage, full for done, sweeping when unknown',
    /const fillPercent = item\.status === 'done' \? 100 : \(percent \?\? 0\)/u.test(client) &&
      /sshwsp-queuebar-live/u.test(client),
    'an archive would otherwise claim 0% or a made-up width')
  check('the rate is measured by the reducer from the action clock',
    /function transferQueueNextSpeed \(item, done, at\)/u.test(client) &&
      /TRANSFER_QUEUE_SPEED_RESET_GAP/u.test(client),
    'a rate measured in the component would differ on every frame')
  const metaStart = client.indexOf('function queueItemMetaText (item, percent, t)')
  const metaRunning = client.indexOf("if (item.status === 'running')", metaStart)
  const metaDone = client.indexOf("if (item.status === 'done')", metaStart)
  check('a rate is shown only while the transfer runs',
    metaStart > 0 && metaRunning > 0 && metaDone > 0 &&
      client.indexOf('queue.perSecond', metaRunning) > metaRunning &&
      client.indexOf('queue.perSecond', metaRunning) < metaDone,
    'a settled row would print a rate it no longer has')

  // Either the slot fires (ready) or a grace period turns silence into a readable line.
  check('the Files-panel slot records that its callback ran',
    /setTransferActionsSlotState\('ready'\)/u.test(client),
    'an absent declaration stays indistinguishable from a broken entry')
  check('...and a missing declaration becomes a sentence, not silence',
    /setTransferActionsSlotState\('missing'\)/u.test(client) &&
      /queue\.slotMissing/u.test(client),
    'the entry would simply never render and nobody would know why')

  // One notice for the batch, updated in place; a second toast resets the clock and hides the result.
  check('the queue draws its toast through the shared transferNotice',
    /function transferNotice \(text\)/u.test(client) &&
      (client.match(/transferNotice\(/gu) ?? []).length === 1,
    'a second toast owner would remove the first node under it')
  check('...and a finished batch is one merged sentence',
    /function transferQueueSummary \(tracked\)/u.test(client) &&
      /queue\.summaryPartial/u.test(client) && /queue\.summaryDone/u.test(client),
    'a toast per file would reset each other on the way out')

  // Popover dismisses by Esc and outside click via the same a11y contract as dialogs.
  check('the progress popover reuses the dialog a11y contract',
    /function TransferQueuePanel \(\{ anchor, onClose, t \}\)/u.test(client) &&
      /useDialogA11y\(\{ onClose, label: t\('queue\.title'\) \}\)/u.test(client),
    'a custom popover would lack Esc, the focus trap and focus return')
  check('...and is anchored to its button, not to a fixed corner',
    /getBoundingClientRect\(\)/u.test(client) && /addEventListener\('resize', measure\)/u.test(client),
    'a collapsed or moved panel would leave the popover pointing at nothing')
  // The entry stays visible when empty; the old auto-close only existed because the
  // entry used to disappear with the queue.
  check('the progress entry is not gated on a transfer being in flight',
    !/queue\.items\.length > 0 && jsx\('button'/u.test(client),
    'hiding the only progress surface while idle is what made it look missing')
  check('...and a local listing keeps DSH\'s own header',
    /if \(remote === null\) return null/u.test(client) &&
      /const remote = remoteTargetOf\(absolutePath\)/u.test(client),
    'the queue is a remote-workspace control; a local folder has no alias to carry')
  check('...and an empty queue shows its empty state rather than closing the popover',
    !/if \(queue\.items\.length === 0\) onClose\(\)/u.test(client) &&
      /'queue\.empty'/u.test(client),
    'an always-present entry would open a panel that immediately closed')
}

// ---------------------------------------------------------------------------
// --- the ask policy: one question, three answers, all engine-known --------
//
// Decision functions are covered by transfer-conflict-smoke; these pin the WIRING:
// probe route, dialog answers, and the path to onConflict. Drift silently reverts
// to overwrite.
// ---------------------------------------------------------------------------
{
  const client = clientSource(packageRoot)
  const routes = readFileSync(path.join(packageRoot, 'src', 'routes', 'routes.js'), 'utf8')

  check('the browser knows the probe route the server registers',
    /transferProbe: '\/api\/dsh-ssh-workspace\/transfer-probe'/u.test(client) &&
      /transferProbe: '\/api\/dsh-ssh-workspace\/transfer-probe'/u.test(routes),
    'a probe on a wrong path answers 404 and the policy silently never asks')
  check('the queue worker forwards an onConflict to the chunked upload',
    /typeof hooks\?\.onConflict === 'string' && hooks\.onConflict !== '' \? \{ onConflict: hooks\.onConflict \} : \{\}/u.test(client),
    'an answer the engine never hears is the silent overwrite again')
  check('a single-file download keeps its own overwrite default',
    /onConflict: typeof onConflict === 'string' && onConflict !== '' \? onConflict : 'overwrite'/u.test(client),
    'a one-file save dialog already answered the collision question')
  check('an upload row says when the server renamed the landing name',
    /transfer\.renamedNote/u.test(client) && /parsed\.remotePath !== expected/u.test(client),
    'a queue row that still names the source hides where the bytes went')
  check('the settings panel offers the two-state policy through the shared save',
    /onPick: \(transferPolicy\) => saveFileViewPreference\(\{ transferPolicy \}\)/u.test(client) &&
      /\{ value: 'overwrite', text: t\('transfer\.policyOverwrite'\) \},\s*\{ value: 'ask', text: t\('transfer\.policyAsk'\) \}/u.test(client),
    'a third state or a second save path would drift from the host store')
  check('the row menu\'s subtitle follows the stored policy',
    /transferPolicyOf\(\) === 'overwrite' \? 'queue\.overwrite' : 'queue\.ask'/u.test(client),
    'a static "overwrites a name" caption misstates the ask policy')
  check('the dialog offers exactly the three answers the engine can execute',
    /'transfer\.conflictOverwrite'/u.test(client) &&
      /'transfer\.conflictSkip'/u.test(client) &&
      /'transfer\.conflictRename'/u.test(client),
    'an answer without an executor would look like a choice and act like none')
  check('the upload rename answer opens the per-file rename dialog with the batch names',
    /if \(action === 'rename'\) \{\s*\n\s*const renameTo = await openTransferRenameDialog\(\{\s*\n\s*alias,\s*\n\s*dir,\s*\n\s*names,\s*\n\s*batchNames: entries\.map\(entry => entry\.relPath\),\s*\n\s*\}\)/u.test(client) &&
      /resolveUploadRenamePlan\(request\.alias, request\.dir, request\.names, inputs\.map\(input => input\.value\), request\.batchNames \?\? request\.names\)/u.test(client),
    'Rename would silently auto-name files instead of letting the user edit each one')
  check('the rename dialog leaves untouched fields to the engine rule and keeps typed names per file',
    /if \(name === '' \|\| name === original\) continue/u.test(client) &&
      /return renameTo instanceof Map && renameTo\.size > 0\s*\n\s*\? \{ onConflict: 'rename', renameTo \}\s*\n\s*: \{ onConflict: 'rename' \}/u.test(client) &&
      /enqueueUploads\(alias, dir, accepted, note, decision\.onConflict, decision\.renameTo\)/u.test(client),
    'the outside name.1/name.2 rule or the per-file map would be lost on the way to the queue')
  check('a custom upload name travels through the queue item into every chunk',
    /const targetName = typeof chosen === 'string' && chosen !== '' \? chosen : undefined/u.test(client) &&
      /runUploadJob\(\{ alias, dir: parent, file, ctx, uploadId, identity, onConflict, targetName \}\)/u.test(client) &&
      /\.\.\.\(typeof targetName === 'string' && targetName !== '' \? \{ targetName \} : \{\}\)/u.test(client) &&
      /const targetName = typeof hooks\?\.targetName === 'string' && hooks\.targetName !== '' \? hooks\.targetName : file\.name/u.test(client) &&
      /name: targetName,/u.test(client),
    'the chunked sender would still post the source name after a manual rename')
  check('the rename dialog shows three fields at most and scrolls the rest',
    /if \(list\.children\.length <= 3\)/u.test(client) &&
      /const span = third\.offsetTop \+ third\.offsetHeight - first\.offsetTop/u.test(client) &&
      /if \(span > 0\) list\.style\.maxHeight = `\$\{span\}px`/u.test(client) &&
      /window\.addEventListener\('resize', fitRenameList\)/u.test(client),
    'a long colliding batch would stretch the dialog past three visible fields')
}

console.log('\n[the toast window, measured on the code that ships]')
// The shape assertions say the constant is used; these drive what USING it means.
// Both DOM implementations are lifted and run against a fake DOM/clock, because
// "a timer exists" is also true of one that removes the wrong node or ignores hover.
{
  const client = clientSource(packageRoot)

  {
    const dom = makeToastDom()
    const { notifyUser } = dom.build(client)
    notifyUser('boom: remote write refused', 'err')
    check('an error notice arms exactly one timer',
      dom.live().length === 1, `${dom.live().length} live timer(s)`)
    check('...for the whole seven seconds',
      dom.live()[0]?.ms === 7000, `ms=${dom.live()[0]?.ms}`)
    dom.tick()
    check('...after which the node is gone',
      dom.nodes.length === 0, `${dom.nodes.length} node(s) left`)
  }

  {
    const dom = makeToastDom()
    const { notifyUser } = dom.build(client)
    notifyUser('reading this', 'err')
    const node = dom.nodes[0]
    node.emit('mouseenter')
    check('resting the pointer on the notice cancels its clock, without removing it',
      dom.live().length === 0 && dom.nodes.length === 1,
      `${dom.live().length} live timer(s), ${dom.nodes.length} node(s)`)
    node.emit('mouseleave')
    check('...and leaving restarts the FULL window, not the remainder',
      dom.live().length === 1 && dom.live()[0]?.ms === 7000,
      `ms=${dom.live()[0]?.ms}`)
  }

  {
    // An expiring focused notice must restore focus, or dropping the node resets it to <body>.
    const dom = makeToastDom()
    const { notifyUser } = dom.build(client)
    const previous = dom.document.body
    previous.focus()
    notifyUser('focus goes here', 'err')
    check('an error does NOT take focus when it appears',
      dom.document.activeElement === previous, 'the toast stole the caret')
    const inside = dom.nodes[0].querySelector('[data-toast-action="details"]')
    inside.focus()
    dom.nodes[0].emit('keydown', { key: 'Escape', target: dom.nodes[0] })
    check('...but hands it back when closed from inside',
      dom.document.activeElement === previous,
      'focus fell to the document, so the keyboard restarts at the top of the page')
  }

  {
    const dom = makeToastDom()
    const { notifyUser } = dom.build(client)
    notifyUser('click me', 'ok')
    dom.nodes[0].emit('click')
    check('clicking dismisses before the window ends', dom.nodes.length === 0)

    const second = makeToastDom()
    const { notifyUser: notifyAgain } = second.build(client)
    notifyAgain('esc me', 'err')
    second.nodes[0].emit('keydown', { key: 'Escape', preventDefault () {} })
    check('...and so does Escape', second.nodes.length === 0)
  }

  {
    const dom = makeToastDom()
    const { notifyUser, transferNotice } = dom.build(client)
    notifyUser('done', 'ok')
    check('a success uses the same seven-second window',
      dom.live().length === 1 && dom.live()[0]?.ms === 7000,
      `ms=${dom.live()[0]?.ms}`)

    const transfers = makeToastDom()
    const { transferNotice: notice } = transfers.build(client)
    const handle = notice('Uploading a.zip…')
    check('an in-flight notice has no clock to outlive it',
      transfers.live().length === 0, `${transfers.live().length} live timer(s)`)
    handle.done('Uploaded a.zip')
    check('...the OUTCOME starts one, on the same window',
      transfers.live().length === 1 && transfers.live()[0]?.ms === 7000,
      `ms=${transfers.live()[0]?.ms}`)
  }
}

// ---------------------------------------------------------------------------
// The file-reference zone: two titles, and they are not interchangeable
// ---------------------------------------------------------------------------
// The zone heading ranks with "Hosts"/"Port forwards"; passthrough.scheme is also
// the input's accessible name, so renaming one must not rename the other.
console.log('\n[the file-reference zone: two titles, and they are not interchangeable]')
{
  const source = clientSource(packageRoot)
  check('the file-reference zone has its own heading key, in both dictionaries',
    (source.match(/'passthrough\.group':/gu) ?? []).length === 2,
    `${(source.match(/'passthrough\.group':/gu) ?? []).length} definition(s) — zh and en both need one`)
  check('...and the zone heading is the file-settings title',
    source.includes("'passthrough.group': '文件设置'") &&
      source.includes("'passthrough.group': 'File settings'") &&
      !source.includes("'passthrough.group': '文件引用设置'"),
    'the zone heading does not carry the file-settings name')
  check('the scheme field is labelled with the prototype\'s one line',
    source.includes("'passthrough.schemeLabel': '显式文件引用 scheme · 本机路径前缀'") &&
      source.includes("'passthrough.schemeLabel': 'Explicit file reference scheme · local path prefix'"),
    'the field label no longer names both halves of the setting')
  // A leftover copy of the old title gave one block two names.
  check('the previous section title survives nowhere in the dictionaries',
    !source.includes("'Host Path Passthrough'") &&
      !source.includes("'passthrough.title': '本机路径直通'") &&
      !source.includes("'passthrough.title':"),
    'a dictionary still carries the previous title')
  check('the zone heading renders as a section head, like the other panel sections',
    isLive(source, /jsx\('div', \{ className: 'sshwsp-section-head', children: \[\s*jsx\('h3', \{ children: t\('passthrough\.group'\) \}\),/u),
    'the zone heading is gone, or it is no longer the section head')
  // One heading per block; the middle h4 gave one control two names and pushed the box away.
  check('no h4 subheading sits between the zone head and the field',
    !isLive(source, /jsx\('h4', /u) &&
      !/\.sshwsp h4 \{/u.test(source),
    'a second heading is back, or the h4 rule outlived its only element')
  check('the labelled field follows the zone head',
    (() => {
      const head = source.indexOf("jsx('h3', { children: t('passthrough.group') })")
      const field = source.indexOf("t('passthrough.schemeLabel')")
      return head >= 0 && field > head
    })(),
    'the field renders above the zone it belongs to')
  check('horizontal dividers separate the passthrough, show-files, view-target and transfer rows',
    (() => {
      const card = source.slice(source.indexOf('function FileReferenceCard (props) {'), source.indexOf('function PassthroughFields'))
      const rule = "jsx('div', { className: 'sshwsp-pref-divider' })"
      const fields = card.indexOf('jsx(PassthroughFields,')
      const r1 = card.indexOf(rule, fields)
      const showFiles = card.indexOf("t('fileview.showFiles')")
      const r2 = card.indexOf(rule, showFiles)
      const viewTarget = card.indexOf("label: t('fileview.target')")
      const r3 = card.lastIndexOf(rule, card.indexOf("label: t('transfer.policy')"))
      return fields >= 0 && r1 > fields && showFiles > r1 && r2 > showFiles && viewTarget > r2 && r3 > viewTarget
    })(),
    'a divider between the file-reference, show-files, view-target and transfer groups is missing')
  check('the scheme box keeps its own accessible name',
    source.includes("'aria-label': t('passthrough.scheme')") &&
      source.includes("'passthrough.scheme': '本机路径前缀'"),
    'the input is named by a title now, so its field label moved with the zone')
}

// ---------------------------------------------------------------------------
// The scheme rules are PUBLISHED, not duplicated
// ---------------------------------------------------------------------------
// The server owns syntax, minimum length and reserved names, sent via
// status.passthrough.schemeRules; a local regex once let the panel disagree.
console.log('\n[the scheme rules are published, not duplicated]')
{
  const source = clientSource(packageRoot)
  const start = source.indexOf('const savePassthroughScheme = async () => {')
  const end = source.indexOf('const handleUnforward', start)
  const body = start < 0 || end <= start ? '' : source.slice(start, end)
  check('the scheme saver reads the rules the server publishes',
    body !== '' && /status\.passthrough\?\.schemeRules/u.test(body),
    'the saver no longer reads schemeRules, so it must be validating from a local copy')
  check('...and carries no second copy of the reserved names',
    !/===\s*'ssh'/u.test(body),
    'the bundle hardcodes the ssh reservation again')
  check('...nor a second copy of the scheme syntax',
    !/\[\^a-z\]/u.test(body) && !/a-z0-9\+\.-/u.test(body),
    'the bundle hardcodes the scheme regex again')
  check('...and each refusal has its own message, not one generic failure',
    /passthrough\.schemeTooShort/u.test(body) &&
      /passthrough\.schemeReserved/u.test(body) &&
      /passthrough\.schemeInvalid/u.test(body),
    'the saver collapsed the refusals into one sentence')

  // Every scheme key must exist in BOTH dictionaries; a zh-only key leaves English silent.
  for (const key of ['schemeHint', 'schemeTooShort', 'schemeReserved', 'schemeInvalid', 'schemeSaved', 'schemeWarning']) {
    const count = (source.match(new RegExp(`'passthrough\\.${key}':`, 'gu')) ?? []).length
    check(`'passthrough.${key}' is defined in both dictionaries`, count === 2, `${count} definition(s)`)
  }
  // The hint is short: it states what a name is for and that only one exists. Length,
  // reserved names and case rules are server-enforced and reported via schemeTooShort,
  // schemeReserved and schemeInvalid.
  const hintLines = source.split('\n').filter(line => line.includes("'passthrough.schemeHint':"))
  check('the hint is one line per language',
    hintLines.length === 2, `${hintLines.length} line(s)`)
  check('the Chinese hint says what the prefix is for, with an example, and that only one exists',
    hintLines[0] !== undefined && hintLines[0].includes('本机路径') &&
      hintLines[0].includes('local:/Volumes/SSD/a.md') && hintLines[0].includes('只能配置一个前缀'),
    hintLines[0] === undefined ? 'missing' : hintLines[0].slice(0, 120))
  check('the English hint says the same three things',
    hintLines[1] !== undefined && /THIS machine/iu.test(hintLines[1]) &&
      hintLines[1].includes('local:/Volumes/SSD/a.md') && /only one prefix/iu.test(hintLines[1]),
    hintLines[1] === undefined ? 'missing' : hintLines[1].slice(0, 120))
  check('the rules the hint no longer recites are still reported when they bite',
    // Dictionaries are checked key-by-key above; this pins that each refusal is RENDERED.
    // the server's validator.
    source.includes("t('passthrough.schemeTooShort')") &&
      source.includes("t('passthrough.schemeReserved')") &&
      source.includes("t('passthrough.schemeInvalid')"),
    'a rule the server enforces is neither in the hint nor in a message the user can see')
  // A stored-but-unusable value must be visible; silent degradation is unreportable.
  check('the panel renders the degraded-value warning above the settings',
    /status\.passthrough\?\.schemeWarning != null/u.test(source) &&
      /t\('passthrough\.schemeWarning'\)/u.test(source),
    'the warning field is never rendered, so a degraded value is invisible')
  check('...and the warning names the stored value, the effective one and the reason',
    /\.replace\('\{\{stored\}\}'/u.test(source) === false &&
      /\.replace\('\{stored\}'/u.test(source) &&
      /\.replace\('\{effective\}'/u.test(source) &&
      /\.replace\('\{message\}'/u.test(source),
    'the warning line drops one of the three facts')
  check('a successful save clears the stale warning instead of waiting for the next poll',
    /schemeWarning: null/u.test(source),
    'the warning survives the save that confirms it')
  check('the scheme box bounds its width without treating the bound as a rule',
    /maxLength: 32/u.test(source),
    'the box has no width bound, or the bound is used as validation')
}

// The workspace browser tab: shared selection, degrade path, bilingual keys
// ---------------------------------------------------------------------------
{
  const source = clientSource(packageRoot)
  /** Slice one declaration out of the bundle, comments stripped. */
  const sliceBody = (name) => {
    const forms = [
      { prefix: 'async function ' + name + ' (' },
      { prefix: 'function ' + name + ' (' },
      { prefix: 'const ' + name + ' = ' },
    ]
    for (const form of forms) {
      const from = source.indexOf(form.prefix)
      if (from < 0) continue
      const nexts = ['\n    function ', '\n    async function ', '\n    const ']
        .map(marker => source.indexOf(marker, from + 1))
        .filter(index => index >= 0)
      const to = nexts.length === 0 ? from + 12000 : Math.min(...nexts)
      return source.slice(from, to)
        .replace(/\/\*[\s\S]*?\*\//gu, ' ')
        .replace(/\/\/[^\n]*/gu, ' ')
    }
    return ''
  }
  // The plugin's right-sidebar tab is gone; a second selection surface must not return.
  check('the dialog no longer carries its own selection logic',
    !sliceBody('DirectoryBrowser').includes('selectReduce('),
    'the browse-only dialog still owns a selector')
  check('...and the host-tree bridge uses the same reducer, not a copy',
    sliceBody('installTreeSelectionBridge').includes('selectReduced'.replace('d', '')) === false &&
      /selectReduce\(state\.selection/u.test(source),
    'the tree bridge grew a private selector')
  // Nor may a second tab TYPE return (sidebarRightTabs or an invented cell key).
  // sidebar.right.pane.tab is allowed only as the recent-commit strip shadowing the
  // official forge tab's seat (lower priority, original registration intact).
  check('the plugin registers no right-sidebar tab type of its own',
    !/sidebarRightTabs/u.test(source),
    'the deleted tab type is still registered somewhere')
  check('...and no right-sidebar tab body invents a cell key of its own',
    (source.match(/name: 'sidebar\.right\.pane\.tab'/gu) ?? []).length === 1 &&
      /for \(const key of FORGE_TAB_KEYS\)/u.test(source),
    'a second right-sidebar tab body came back (expected exactly one, shadowing the forge tab key)')
  check('...and the mounted-workspace row offers no browser entry',
    !/browse\.entry/u.test(source) && !/openWorkspaceBrowser/u.test(source),
    'the removed "浏览文件" button is still wired')
  // The row menu has one verb, so confirmation states scope: title varies with what
  // goes (one file, directory size, N entries), body shows the counted split, all from
  // the same items array the delete uses.
  // Confirmation OPENS FIRST and fills counts later (a deep tree means many round
  // trips); it must not wait for counts before appearing.
  check('the delete confirmation names the count, the entries and the subtree rule',
    /const counts = await countDeleteContents\(items, paint\)/u.test(source) &&
      /items\.length > 1[\s\S]{0,200}?translate\('rowmenu\.deleteMany', \{ count: items\.length \}\)/u.test(source) &&
      source.includes("translate('rowmenu.deleteOneDir', { count: filesShown })") &&
      /const counts = await countDeleteContents\(items, paint\)/.test(source) &&
      /const paint = \(counts\) => \{/.test(source) &&
      source.includes("translate('rowmenu.deleteCounts', { dirs: counts.dirs, files: filesShown })") &&
      source.includes("translate('rowmenu.deleteCountPending')") &&
      source.includes("translate('rowmenu.deleteDirWarning')") &&
      source.includes("translate('rowmenu.deleteIrreversible')"),
    'the confirmation does not state what a directory delete removes')
  check('...and its title never invented a count of its own',
    !/translate\('rowmenu\.deleteMany', \{ count: [^i]/u.test(source),
    'the confirmation title counts something other than the target array')
  check('the host tree keeps its row menu after the tab was removed',
    /installTreeMenuBridge/.test(source) && /openTaskMenu\(ctx, path/.test(source),
    'removing the tab took the host tree\'s menu with it')
  check('read-only sessions disable rename/delete before the click',
    source.includes("translate('rowmenu.readonly')") &&
      source.includes('policyOf(claim)') &&
      source.includes('node.disabled = true') &&
      source.includes('policyGate(policy, remoteTargetOf(absPath) === null)'),
    'the menu offers destructive actions a read-only session will refuse')
  check('no entry into the removed tab survives anywhere',
    !/browse\.entry/u.test(source) && !/browse\.tabTitle/u.test(source) && !/browse\.slotMissing/u.test(source),
    'the panel still advertises a tab that is gone')
  // The menu has one renderer, this plugin's; handing it to the host context-menu
  // service once made the same right-click look different in local and remote trees.
  check('the tree menu is drawn by this plugin and nothing else',
    /function renderMenuDom \(model, x, y\)/u.test(source) &&
      /function openTreeMenu \(model, x, y\) \{\s*return renderMenuDom\(model, x, y\)/u.test(source) &&
      !/hostMenuEntries|openHostMenu|registerHostMenuProvider|hostMenusOf/u.test(source),
    'a second renderer is back, or openTreeMenu stopped drawing')
  check('...and the client still asks the host for nothing extra',
    /const inject = \['slots', 'locale'\]/u.test(source) &&
      !/\.get\??\.\('contextMenus'\)/u.test(source),
    'the menu grew a host service dependency')
  check('...while a right-click inside a host menu is still not a menu gesture',
    /target\.closest\(`\[\$\{TASK_MENU_ATTR\}\], \[\$\{CONTEXT_MENU_ATTR\}\]`\)/u.test(source),
    'right-clicking inside a menu reopens ours over it')
  const keys = ['transfer.downloadTargetTitle',
    'transfer.downloadTargetSubtitle', 'transfer.chooseTarget', 'transfer.downloadQueued',
    'transfer.skippedLocal',
    'rowmenu.deleteOneFile', 'rowmenu.deleteOneDir', 'rowmenu.deleteMany', 'rowmenu.deleteCounts',
    'rowmenu.rename', 'rowmenu.delete', 'rowmenu.renameTitle',
    'rowmenu.renameFail', 'rowmenu.deleteFail', 'rowmenu.deleteDone', 'rowmenu.deletePartial']
  const missingZh = keys.filter(key => !new RegExp(`'${key.replace(/\./g, '\\.')}':`, 'u').test(source))
  check('every new user-visible key is present in both dictionaries',
    missingZh.length === 0, `missing ${JSON.stringify(missingZh)}`)
  // Both dictionaries define the same key SET; a zh-only key renders as its namespace path.
  const dictionaryKeys = (start) => {
    const at = source.indexOf(start)
    if (at < 0) return new Set()
    const end = source.indexOf('}', at)
    const body = source.slice(at, end)
    return new Set([...body.matchAll(/'([^']+)':/gu)].map(match => match[1]))
  }
  const zhKeys = dictionaryKeys('const zh = {')
  const enKeys = dictionaryKeys('const en = {')
  const onlyZh = [...zhKeys].filter(key => !enKeys.has(key))
  const onlyEn = [...enKeys].filter(key => !zhKeys.has(key))
  check('the two dictionaries have the same keys', onlyZh.length === 0 && onlyEn.length === 0,
    JSON.stringify({ onlyZh, onlyEn }))
}

// The marks observer sees EVERY streamed token, so its cost is a module property;
// these assert that a burst does not scan the document per token.
{
  const marksSource = clientPartSource(packageRoot, 'client.marks.js')
  check('the marks observer does not retain the replaced text of every token',
    /characterDataOldValue:\s*false/u.test(marksSource), 'characterDataOldValue is not disabled')
  check('...and coalesces passes behind a minimum interval',
    /const MARKS_MIN_INTERVAL_MS = \d+/u.test(marksSource) && /lastMarkPassAt/u.test(marksSource),
    'no interval gate, so a token burst still schedules a pass per frame')
  check('...whose pending timer is cleared when the module is uninstalled',
    /clearTimeout\(markPassTimer\)/u.test(marksSource), 'a queued pass survives dispose')
}

// The footer has one ask and three exits; they must be links the Host may open,
// pointing at this repository, and the star row must stay outside settings.
{
  // The footer lives in the panel CHUNK; neighbouring markers (forwards, audit) moved
  // into chunks that sort earlier, so slice the panel itself and end at an owned marker.
  const panel = clientPartSource(packageRoot, 'client.panel.js')
  const pkg = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'))
  const githubOf = (value) => String(value ?? '')
    .replace(/^git\+/u, '')
    .replace(/^https?:\/\/github\.com\//u, '')
    .replace(/\.git$/u, '')
    .replace(/[#?].*$/u, '')
    .replace(/\/$/u, '')
  // Bound the slice by the constants themselves: the old end marker was an
  // unrelated LIST_CAP comment, so editing that comment broke the footer check.
  const about = /const REPOSITORY_URL = '[\s\S]*?const ABOUT_LINKS = Object\.freeze\(\{[\s\S]*?\n\s*\}\)/u.exec(panel)?.[0] ?? ''
  check('the footer names the repository once', /const REPOSITORY_URL = 'https:\/\/[^']+'/u.test(about))
  const declared = /const REPOSITORY_URL = '([^']+)'/u.exec(about)?.[1] ?? ''
  check('...and it is the repository package.json names',
    githubOf(declared) === githubOf(pkg.repository?.url), `${declared} vs ${pkg.repository?.url}`)
  check('...with docs and changelog inside that repository',
    about.includes('${REPOSITORY_URL}/tree/main/docs') && about.includes('${REPOSITORY_URL}/blob/main/CHANGELOG.md'))

  const strip = panel.indexOf('className: \'sshwsp-about\'')
  const stripEnd = strip >= 0 ? panel.indexOf('const paneAudit = ', strip) : -1
  const markup = strip >= 0 && stripEnd > strip ? panel.slice(strip, stripEnd) : ''
  check('the footer renders an ask and a link row', strip > 0 && markup.length > 0, 'about strip missing')
  check('...as anchors the Host can open, never window.open',
    !/window\.open\(/u.test(markup) &&
      (markup.match(/target: '_blank'/gu) ?? []).length === 2 &&
      (markup.match(/rel: 'noreferrer noopener'/gu) ?? []).length === 2,
    'target=_blank without rel lets the opened page reach back through window.opener')
  check('...each wearing the mark that says what it is',
    /React\.createElement\(GitHubIcon, \{ size: 16 \}\)/u.test(markup) &&
      /React\.createElement\(ExternalLinkIcon, \{ size: 11 \}\)/u.test(markup),
    'the star without the GitHub mark, or a link without the outward arrow')
  check('...and the hrefs come from the constants, not from string literals in the markup',
    !/href: 'https?:/u.test(markup) && /href: ABOUT_LINKS\.star/u.test(markup) && /href: item\.href/u.test(markup))
}

// ---------------------------------------------------------------------------
// First-trust state and no-op moves report what happened
// ---------------------------------------------------------------------------
{
  const panel = clientPartSource(packageRoot, 'client.panel.js')
  const localePart = clientPartSource(packageRoot, 'client.locale.js')
  const selection = readFileSync(path.join(packageRoot, 'src', 'client', 'entry', 'selection.js'), 'utf8')
  check('confirming the trust dialog clears that host\'s test state before refreshing',
    /const confirmedAlias = trustDialog\.alias/u.test(panel) &&
      /delete next\[confirmedAlias\]/u.test(panel) &&
      /onConfirmed: \(\) => \{[\s\S]{0,600}?setTrustDialog\(null\)[\s\S]{0,500}?refresh\(\)/u.test(panel),
    'the stale first-trust card would stay on the host card after the key is pinned')
  check('...and only that host, so other hosts keep their test state',
    /if \(!\(confirmedAlias in prev\)\) return prev/u.test(panel))
  check('a trust link with no pending key says so instead of doing nothing',
    /const showTrustDialog = \(alias\) => \{[\s\S]{0,500}?reportToast\(\{ kind: 'muted', text: t\('diagnosis\.noPendingKey'\) \}\)/u.test(panel) &&
      !/const showTrustDialog = \(alias\) => \{[\s\S]{0,200}?if \(row === undefined\) return\b/u.test(panel))
  check('every reconnect refusal refreshes /status so the prompt does not wait for a poll',
    (panel.match(/unpinned, retryKind: 'reconnect' \},/gu) ?? []).length === 2 &&
      (panel.match(/unpinned, retryKind: 'reconnect' \},[\s\S]{0,300}?await refreshStatus\(\)/gu) ?? []).length === 2)
  check('the dead reconnect pending-trust branch is gone',
    !/trustCardFor\('reconnect'\)/u.test(panel) &&
      !/current\.kind === 'reconnect'/u.test(panel) &&
      /trustCardFor\('enable'\)/u.test(panel))
  check('the connection row no longer builds an unread unpinned payload',
    !/conn\.unpinned = \{/u.test(panel) && /conn\.hostKeyUnpinned = true/u.test(panel))
  check('both locales name the two new notices',
    (localePart.match(/'diagnosis\.noPendingKey': '/gu) ?? []).length === 2 &&
      (localePart.match(/'rowmenu\.moveNoop': '/gu) ?? []).length === 2)
  check('the mount trust hint points at connecting or mounting, not at a test-only step',
    !/测试该主机并确认指纹/u.test(localePart) &&
      !/test it in the remote-workspace panel/u.test(localePart) &&
      /连接或挂载该主机并确认指纹/u.test(localePart))
  check('a tree drag that lands where the rows already are says so once',
    /notifyUser\(translate\('rowmenu\.moveNoop'\), 'muted'\)/u.test(selection))
}

// A numeric summary in the shared === N passed, M failed === shape; without it a
// script summing these lines silently skips this suite.
console.log(`\n=== ${passes.length} passed, ${failures.length} failed ===`)
process.exit(failures.length === 0 ? 0 : 1)
