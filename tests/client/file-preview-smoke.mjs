/**
 * File viewing preferences and the conversation view that shows a file:
 * the pure RULES own and validate `{ fileView, showFiles }`, the STORE persists
 * them without disturbing the shared host file, and the CLIENT decides
 * synchronously and shows the file in its own `conversation.view` tab. The
 * `/html` response is driven through the real route handler when the assembled
 * tree is present (`DSH_CORE_ROOT`); otherwise that section SKIPs.
 *
 * Run: node tests/client/file-preview-smoke.mjs
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { HostConfigStore } from '../../src/hosts/store.js'
import { DEFAULT_PREFERENCES, EDITOR_FONT_MAX, EDITOR_FONT_MIN, preferencesOf, preferencesPatchOf } from '../../src/hosts/preferences.js'
import { DEFAULT_LOCAL_TOOL_GROUPS, LOCAL_TOOL_GROUP_IDS, localToolEnabled, normalizeLocalToolGroups, validateLocalToolGroups } from '../../src/core/tool-groups.js'
import { clientPartSource, clientSource } from '../support/client-source.mjs'
import { exportedNames } from '../support/free-names.mjs'
import { createFakeSftp, fakeSftpEngine } from '../support/fake-sftp.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')

let passed = 0
const failures = []
function check (name, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  PASS  ${name}`)
  } else {
    failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== file preview smoke ===\n')

// ---------------------------------------------------------------------------
// [rules] normalization and request validation
// ---------------------------------------------------------------------------
console.log('[rules]')
{
  check('the defaults are the pre-feature behaviour',
    DEFAULT_PREFERENCES.fileView === 'sidebar' && DEFAULT_PREFERENCES.showFiles === false &&
      DEFAULT_PREFERENCES.hideComposer === true && DEFAULT_PREFERENCES.editorFontSize === 12,
    JSON.stringify(DEFAULT_PREFERENCES))

  check('preferencesOf rejects an unknown mode instead of guessing',
    preferencesOf({ preferences: { fileView: 'bogus' } }).fileView === 'sidebar')
  check('preferencesOf coerces a non-boolean showFiles to false',
    preferencesOf({ preferences: { showFiles: 'yes' } }).showFiles === false &&
      preferencesOf({ preferences: { showFiles: true } }).showFiles === true)
  check('preferencesOf survives a missing or damaged section',
    preferencesOf({}).fileView === 'sidebar' && preferencesOf({ preferences: [] }).showFiles === false)
  check('a stored composer flag carries forward, and only an explicit false opts out',
    preferencesOf({ preferences: { hideComposer: false } }).hideComposer === false &&
      preferencesOf({ preferences: { hideComposer: 'no' } }).hideComposer === true &&
      preferencesOf({}).hideComposer === true)

  const valid = preferencesPatchOf({ fileView: 'conversation' })
  check('a valid one-key body is a patch', valid.ok === true && JSON.stringify(valid.patch) === '{"fileView":"conversation"}',
    JSON.stringify(valid))

  const files = preferencesPatchOf({ showFiles: true })
  check('the other key saves on its own',
    files.ok === true && files.patch.showFiles === true && files.patch.fileView === undefined,
    JSON.stringify(files))

  const unknown = preferencesPatchOf({ autoStart: true })
  check('an unknown key is refused, not silently ignored',
    unknown.ok === false && /unknown preference: autoStart/.test(unknown.error), JSON.stringify(unknown))

  const composer = preferencesPatchOf({ hideComposer: false })
  check('the composer switch saves on its own',
    composer.ok === true && composer.patch.hideComposer === false && composer.patch.fileView === undefined,
    JSON.stringify(composer))
  check('a non-boolean hideComposer is refused',
    preferencesPatchOf({ hideComposer: 'true' }).ok === false)

  const badMode = preferencesPatchOf({ fileView: 'neither' })
  check('a mode outside the two known ones is refused',
    badMode.ok === false && /fileView must be/.test(badMode.error), JSON.stringify(badMode))

  const badFiles = preferencesPatchOf({ showFiles: 'true' })
  check('a non-boolean showFiles is refused',
    badFiles.ok === false && /showFiles must be a boolean/.test(badFiles.error), JSON.stringify(badFiles))

  check('a non-object body is refused',
    preferencesPatchOf(null).ok === false && preferencesPatchOf(['fileView']).ok === false)

  // The editor's size is persisted HERE, in the host store — not in a
  // browser-local key that a reload or another browser would lose.
  const size = preferencesPatchOf({ editorFontSize: 16 })
  check('the font size saves on its own through the shared route',
    size.ok === true && size.patch.editorFontSize === 16 && size.patch.fileView === undefined,
    JSON.stringify(size))
  check('an out-of-range size is refused rather than written',
    preferencesPatchOf({ editorFontSize: 31 }).ok === false &&
      /editorFontSize must be an integer between 10 and 30/u.test(preferencesPatchOf({ editorFontSize: 31 }).error) &&
      preferencesPatchOf({ editorFontSize: 9 }).ok === false)
  check('a fractional or string size is refused',
    preferencesPatchOf({ editorFontSize: 16.5 }).ok === false &&
      preferencesPatchOf({ editorFontSize: '16' }).ok === false)
  check('a hand-edited store value is clamped into the drawable range',
    preferencesOf({ preferences: { editorFontSize: 999 } }).editorFontSize === 30 &&
      preferencesOf({ preferences: { editorFontSize: 1 } }).editorFontSize === 10 &&
      preferencesOf({ preferences: { editorFontSize: 16 } }).editorFontSize === 16 &&
      preferencesOf({}).editorFontSize === 12)
  check('the editor, the view and the store pin the SAME range',
    EDITOR_FONT_MIN === 10 && EDITOR_FONT_MAX === 30 &&
      /EDITOR_FONT_MIN = 10/.test(clientPartSource(pluginRoot, 'client.js')) &&
      /DOC_FONT_MIN = 10/.test(clientPartSource(pluginRoot, 'client.fileview.js')))

  // The transfer policy defaults to ASK: a name collision that is silently
  // overwritten was the reported complaint, so the shipped default must be
  // the behaviour that asks, and only an explicit "overwrite" opts out.
  check('the transfer policy defaults to asking, not overwriting',
    DEFAULT_PREFERENCES.transferPolicy === 'ask', JSON.stringify(DEFAULT_PREFERENCES))
  check('preferencesOf maps an unknown policy to asking',
    preferencesOf({ preferences: { transferPolicy: 'bogus' } }).transferPolicy === 'ask' &&
      preferencesOf({ preferences: { transferPolicy: 'overwrite' } }).transferPolicy === 'overwrite' &&
      preferencesOf({}).transferPolicy === 'ask',
    JSON.stringify(preferencesOf({})))
  const policy = preferencesPatchOf({ transferPolicy: 'overwrite' })
  check('the transfer policy saves on its own',
    policy.ok === true && policy.patch.transferPolicy === 'overwrite' && policy.patch.fileView === undefined,
    JSON.stringify(policy))
  check('a policy outside the two known ones is refused',
    preferencesPatchOf({ transferPolicy: 'refuse' }).ok === false &&
      /transferPolicy must be/.test(preferencesPatchOf({ transferPolicy: 'refuse' }).error),
    JSON.stringify(preferencesPatchOf({ transferPolicy: 'refuse' })))

  check('the local tool groups default to all off',
    JSON.stringify(DEFAULT_PREFERENCES.localToolGroups) === '[]' &&
      JSON.stringify(DEFAULT_LOCAL_TOOL_GROUPS) === '[]',
    JSON.stringify(DEFAULT_PREFERENCES.localToolGroups))
  check('the stored local tool groups are repaired on read',
    JSON.stringify(preferencesOf({}).localToolGroups) === '[]' &&
      JSON.stringify(preferencesOf({ preferences: { localToolGroups: [] } }).localToolGroups) === '[]' &&
      JSON.stringify(preferencesOf({ preferences: { localToolGroups: ['forward', 'entry', 'bogus', 'forward'] } }).localToolGroups) === '["entry","forward"]' &&
      JSON.stringify(preferencesOf({ preferences: { localToolGroups: 'entry' } }).localToolGroups) === '[]',
    JSON.stringify(preferencesOf({ preferences: { localToolGroups: ['forward', 'entry', 'bogus'] } })))
  const groupsPatch = preferencesPatchOf({ localToolGroups: ['transfer', 'entry', 'transfer'] })
  check('a valid local tool groups body saves on its own in canonical order',
    groupsPatch.ok === true && JSON.stringify(groupsPatch.patch.localToolGroups) === '["entry","transfer"]' &&
      groupsPatch.patch.fileView === undefined,
    JSON.stringify(groupsPatch))
  check('every group including entry can be switched off in a write',
    preferencesPatchOf({ localToolGroups: ['transfer'] }).ok === true &&
      JSON.stringify(preferencesPatchOf({ localToolGroups: ['transfer'] }).patch.localToolGroups) === '["transfer"]' &&
      preferencesPatchOf({ localToolGroups: [] }).ok === true &&
      JSON.stringify(preferencesPatchOf({ localToolGroups: [] }).patch.localToolGroups) === '[]',
    JSON.stringify(preferencesPatchOf({ localToolGroups: ['transfer'] })))
  check('unknown, non-string and non-array group lists are refused',
    preferencesPatchOf({ localToolGroups: ['entry', 'bogus'] }).ok === false &&
      preferencesPatchOf({ localToolGroups: ['entry', 7] }).ok === false &&
      preferencesPatchOf({ localToolGroups: 'entry' }).ok === false,
    JSON.stringify(preferencesPatchOf({ localToolGroups: ['entry', 'bogus'] })))
  check('the tolerant normalizer keeps every known id in panel order',
    JSON.stringify(normalizeLocalToolGroups(['forward', 'shell', 'entry', 'unknown'])) === '["entry","shell","forward"]' &&
      JSON.stringify(validateLocalToolGroups(['entry'])) === JSON.stringify({ ok: true, value: ['entry'] }) &&
      JSON.stringify(validateLocalToolGroups(['shell'])) === JSON.stringify({ ok: true, value: ['shell'] }) &&
      JSON.stringify(validateLocalToolGroups([])) === JSON.stringify({ ok: true, value: [] }) &&
      JSON.stringify(normalizeLocalToolGroups([])) === '[]' &&
      LOCAL_TOOL_GROUP_IDS.join(',') === 'entry,workspace,shell,transfer,forward')
  check('localToolEnabled follows the user list exactly and hides unknown tools',
    localToolEnabled('ssh_workspace_exec', []) === false &&
      localToolEnabled('ssh_workspace_exec', ['entry']) === true &&
      localToolEnabled('ssh_workspace_shell', ['entry']) === false &&
      localToolEnabled('ssh_workspace_shell', ['entry', 'shell']) === true &&
      localToolEnabled('ssh_workspace_shell', ['shell']) === true &&
      localToolEnabled('not_a_tool', LOCAL_TOOL_GROUP_IDS) === false)
}

// ---------------------------------------------------------------------------
// [store] the preferences section
// ---------------------------------------------------------------------------
const scratch = mkdtempSync(path.join(os.tmpdir(), 'sshwsp-filepreview-'))
const storePath = path.join(scratch, 'dsh-ssh.json')
const store = new HostConfigStore(storePath)

console.log('\n[store]')
{
  check('the store starts from the same defaults',
    JSON.stringify(store.preferences()) === JSON.stringify(DEFAULT_PREFERENCES),
    JSON.stringify(store.preferences()))

  const saved = store.setPreferences({ fileView: 'conversation' })
  check('a save returns the normalized section', saved.fileView === 'conversation' && saved.hideComposer === true &&
    saved.showFiles === false,
    JSON.stringify(saved))

  const reopened = new HostConfigStore(storePath)
  check('the value survives a new store instance', reopened.preferences().fileView === 'conversation',
    JSON.stringify(reopened.preferences()))

  reopened.setPreferences({ showFiles: true })
  check('a partial save keeps the other key',
    reopened.preferences().fileView === 'conversation' &&
      reopened.preferences().showFiles === true,
    JSON.stringify(reopened.preferences()))

  reopened.setPreferences({ fileView: 'bogus' })
  check('a bogus value written through the store lands on the default, not on a third mode',
    reopened.preferences().fileView === 'sidebar', JSON.stringify(reopened.preferences()))

  reopened.setPreferences({ transferPolicy: 'overwrite' })
  check('the policy save survives a new store instance',
    new HostConfigStore(storePath).preferences().transferPolicy === 'overwrite',
    JSON.stringify(new HostConfigStore(storePath).preferences()))
  check('...and a bogus policy lands on asking',
    (reopened.setPreferences({ transferPolicy: 'refuse' }), reopened.preferences().transferPolicy === 'ask'),
    JSON.stringify(reopened.preferences()))

  // The document is shared with DSH's own SSH tooling: writing our section must
  // not drop unknown top-level fields.
  const document = JSON.parse(readFileSync(storePath, 'utf8'))
  document.announceToAgent = true
  writeFileSync(storePath, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  reopened.setPreferences({ fileView: 'conversation' })
  const after = JSON.parse(readFileSync(storePath, 'utf8'))
  check('a save keeps unknown top-level fields', after.announceToAgent === true, JSON.stringify(after))
  check('...and writes the section it was asked for', after.preferences.fileView === 'conversation' && after.preferences.showFiles === true,
    JSON.stringify(after.preferences))

  const sized = reopened.setPreferences({ editorFontSize: 18 })
  check('the font size is stored beside the other viewing preferences',
    sized.editorFontSize === 18 && reopened.preferences().editorFontSize === 18,
    JSON.stringify(reopened.preferences()))
  const fromDisk = JSON.parse(readFileSync(storePath, 'utf8'))
  check('...as a field in the durable document, not in a browser key',
    fromDisk.preferences.editorFontSize === 18, JSON.stringify(fromDisk.preferences))
  check('a partial size save keeps the other choices',
    reopened.setPreferences({ fileView: 'sidebar' }).editorFontSize === 18)
  const reopenedAgain = new HostConfigStore(storePath)
  check('the size survives a new store instance',
    reopenedAgain.preferences().editorFontSize === 18)

  const savedGroups = reopenedAgain.setPreferences({ localToolGroups: ['forward', 'entry'] })
  check('local tool groups are stored canonically and survive a reopen',
    JSON.stringify(savedGroups.localToolGroups) === '["entry","forward"]' &&
      JSON.stringify(new HostConfigStore(storePath).preferences().localToolGroups) === '["entry","forward"]',
    JSON.stringify(new HostConfigStore(storePath).preferences().localToolGroups))
  check('a partial save keeps the local tool groups',
    JSON.stringify(reopenedAgain.setPreferences({ showFiles: false }).localToolGroups) === '["entry","forward"]')
  check('a direct store write keeps a groups-only or empty selection as chosen',
    JSON.stringify(reopenedAgain.setPreferences({ localToolGroups: ['shell'] }).localToolGroups) === '["shell"]' &&
      JSON.stringify(reopenedAgain.setPreferences({ localToolGroups: [] }).localToolGroups) === '[]' &&
      JSON.stringify(reopenedAgain.setPreferences({ localToolGroups: ['bogus'] }).localToolGroups) === '[]',
    JSON.stringify(reopenedAgain.preferences().localToolGroups))
}

// ---------------------------------------------------------------------------
// [route] the write half and the /status read
// ---------------------------------------------------------------------------
console.log('\n[route]')
{
  const routesSource = readFileSync(path.join(pluginRoot, 'src', 'routes', 'routes.js'), 'utf8')
  check('ROUTES.preferences names the API path',
    routesSource.includes("preferences: '/api/dsh-ssh-workspace/preferences'"),
    'the client API table and the server table must agree on the path')

  const source = readFileSync(path.join(pluginRoot, 'src', 'routes', 'workspaces.js'), 'utf8')
  check('the preferences route is registered', /path: ROUTES\.preferences/u.test(source))
  check('the POST validates with the shared rules', /preferencesPatchOf\(body\)/u.test(source),
    'a second validation table would drift from the store\'s normalization')
  check('the POST refuses before writing', /if \(verdict\.ok !== true\)/u.test(source) && /writeJson\(res, 400/u.test(source),
    'a refused body must not reach the store')
  check('the POST is the only writer', /store\.setPreferences\(verdict\.patch\)/u.test(source))
  check('/status publishes the section the route writes',
    /\.\.\.\(preferences === undefined \? \{\} : \{ preferences \}\)/u.test(source), 'status reply has no preferences field')
  check('/status reads the section once, not per use',
    /const preferences = preferencesOfStore\(engine\)/u.test(source),
    'the accessor reads the store; calling it twice in one reply reads it twice')
  check('/status and the POST route share one accessor',
    /function preferencesOfStore \(engine\)/u.test(source), 'two accessors would drift')
}

// ---------------------------------------------------------------------------
// [client] the pure decision, lifted from the shipped bundle
// ---------------------------------------------------------------------------
console.log('\n[client decision]')

let helpers
try {
  const text = clientPartSource(pluginRoot, 'client.js')
  const start = text.indexOf('    /**\n     * The extension whitelist the file view will show.')
  const end = text.indexOf('    /**\n     * Whether the directory pickers list files as read-only context rows.', start)
  const decisionStart = text.indexOf('    function filePreviewDecision', start)
  const decisionEnd = text.indexOf('    /**\n     * Fetch and install the chunk', decisionStart)
  if (start < 0 || end < 0 || decisionStart < 0 || decisionEnd < 0) {
    throw new Error('the preview helpers are not where the map says they are')
  }
  helpers = new Function(`${text.slice(start, end)}\n${text.slice(decisionStart, decisionEnd)}\nreturn { previewNameOf, isPreviewablePath, filePreviewDecision }`)()
} catch (error) {
  console.log(`  FAIL  the preview helpers are liftable — ${error.message}`)
  process.exit(1)
}

{
  const { previewNameOf, isPreviewablePath, filePreviewDecision } = helpers
  check('the preview name reads the last path segment', previewNameOf('ssh://box/home/me/a.ts') === 'a.ts',
    previewNameOf('ssh://box/home/me/a.ts'))
  check('a Windows path is read too', previewNameOf('F:\\repo\\src\\a.py') === 'a.py',
    previewNameOf('F:\\repo\\src\\a.py'))

  check('a source file is previewable', isPreviewablePath('a.ts') === true)
  check('a remote path is previewable', isPreviewablePath('ssh://box/home/me/a.py') === true)
  check('Markdown is shown by the file view too', isPreviewablePath('README.md') === true &&
    isPreviewablePath('notes.markdown') === true && isPreviewablePath('page.mdx') === true)
  check('an extensionless README is treated as the Markdown it is', isPreviewablePath('README') === true)
  check('an image keeps the host preview', isPreviewablePath('logo.png') === false)
  check('a binary keeps the host preview', isPreviewablePath('a.bin') === false)
  check('a name without a dot is judged by the name list', isPreviewablePath('Dockerfile') === true && isPreviewablePath('notes') === false)
  check('an empty path is never claimed', isPreviewablePath('') === false && isPreviewablePath(undefined) === false)

  check('sidebar mode leaves every click to the host',
    filePreviewDecision({ path: 'a.ts', kind: 'file', fileView: 'sidebar' }) === 'host')
  check('conversation mode claims a plain file click',
    filePreviewDecision({ path: 'a.ts', kind: 'file', fileView: 'conversation' }) === 'pane')
  check('a directory is never claimed',
    filePreviewDecision({ path: 'src', kind: 'directory', fileView: 'conversation' }) === 'host')
  check('Ctrl/Cmd+click keeps the host preview (the documented escape)',
    filePreviewDecision({ path: 'a.ts', kind: 'file', ctrl: true, fileView: 'conversation' }) === 'host')
  check('Shift+click keeps its selection meaning',
    filePreviewDecision({ path: 'a.ts', kind: 'file', shift: true, fileView: 'conversation' }) === 'host')
  check('a Markdown file is claimed in conversation mode, like any other text',
    filePreviewDecision({ path: 'README.md', kind: 'file', fileView: 'conversation' }) === 'pane')
  // The claim follows the VIEWER, not the text whitelist: a file the plugin can
  // paint without reading it as text must not fall through to the host.
  for (const path of ['logo.png', 'shot.JPEG', 'icon.svg', 'clip.mp4', 'song.mp3', 'manual.pdf']) {
    check('conversation mode claims ' + path,
      filePreviewDecision({ path, kind: 'file', fileView: 'conversation' }) === 'pane')
  }
  for (const path of ['archive.zip', 'a.bin', 'firmware.img']) {
    check('an unknown binary keeps the host preview: ' + path,
      filePreviewDecision({ path, kind: 'file', fileView: 'conversation' }) === 'host')
  }
}

// ---------------------------------------------------------------------------
// [client wiring] the conversation tab, the close gestures and the claim gate
// ---------------------------------------------------------------------------
console.log('\n[client wiring]')
{
  const client = clientSource(pluginRoot)
  const panel = clientPartSource(pluginRoot, 'client.panel.js')

  check('the file tabs register into conversation.view',
    client.includes("name: 'conversation.view'") && client.includes('function fileTabIdOf') &&
      client.includes("slots.inject('conversation.view'"),
    'the host seat is not used, or the registration has no seat lifetime')
  check('one registration is one file — the id and the label come from the path',
    /registerFileTab = \(path\) => slots\.register/u.test(client) &&
      /id: fileTabIdOf\(path\)/u.test(client) &&
      /label: \(\) => fileTabName\(path\)/u.test(client),
    'a single shared tab would show whichever file was opened last')
  check('each tab injects its own path, so two same-named files stay apart',
    client.includes('inject: (sessionId) => ({') &&
      /inject: \(sessionId\) => \(\{[\s\S]{0,300}?t: translate,[\s\S]{0,80}?filePath: path,[\s\S]{0,80}?sessionId,/u.test(client),
    'a component that reads the path off the DOM cannot tell two `index.ts` apart')
  check('the tab also receives the persisted font size and its writer',
    client.includes('fontSize: host.editorFontSize?.()') &&
      client.includes('onFontSize: host.saveEditorFontSize'))
  {
    // The host sorts `conversation.view` by this number (Chat 0, Trajectory 10,
    // Stats 40), and an entry without one sorts as 0 — which put the file tab
    // between "对话" and "轨迹". A file is an aside, so it must sort last.
    const declared = /const FILE_TAB_ORDER = (\d+)/u.exec(client)
    const used = /order: FILE_TAB_ORDER,/u.test(client)
    check('a file tab sorts after every built-in view',
      declared !== null && used && Number(declared[1]) > 40,
      'without an order above the built-ins the host files the tab among the primary views')
  }
  check('the tabs are registered lazily, one per opened file',
    /function ensureFileTab \(path\)/u.test(client) &&
      /if \(!ensureFileTab\(path\)\) return false/u.test(client) &&
      /if \(openFileTabs\.has\(path\)\) return true/u.test(client),
    'registering at apply time would put a file tab in every conversation, and a second click would duplicate it')
  check('closing one file disposes exactly that registration',
    /openFileTabs\.delete\(path\)/u.test(client) && /try \{ dispose\(\) \}/u.test(client) &&
      /if \(openFileTabs\.size === 0\)/u.test(client),
    'a closed tab must leave the strip, and the last close must leave no observer behind')
  check('opening a file switches the conversation to that tab',
    /function activateFileTab/u.test(client) && client.includes("clickNthByText('[role=\"tab\"]'") &&
      client.includes("document.querySelector('[data-conversation-tabs]')"),
    'the tab would open without ever being shown')
  check('two tabs with the same file name are told apart by registration order',
    /function clickNthByText/u.test(client) && /\.filter\(open => fileTabName\(open\) === label\)/u.test(client),
    'the marker is the primary handle; the n-th same-name tab is the pre-decoration fallback')
  check('the tab carries a close affordance of its own',
    /data-sshwsp-tab-close/u.test(client) && /new MutationObserver\(decorate\)/u.test(client) &&
      /preview\.tabClose/u.test(client),
    'a file tab that can only be closed from inside the file view is a trap once several are open')
  check('the × stays on the name\'s line, pinned right, under a fixed tab width',
    /const FILE_TAB_WIDTH = 132/u.test(client) && /const FILE_TAB_CLOSE_ROOM = 22/u.test(client) &&
      /position: 'absolute'/u.test(client) && /right: '4px'/u.test(client) &&
      /flex: `0 0 \$\{FILE_TAB_WIDTH\}px`/u.test(client) && /paddingRight: `\$\{FILE_TAB_CLOSE_ROOM\}px`/u.test(client),
    'an inline × wraps under a long name and makes the whole tab row a line taller')
  check('closing the last tab returns the session to the conversation',
    /openView\('chat', ''\)/u.test(client),
    'the strip would keep naming a view that no longer resolves')
  check('closing one of several tabs lands on a tab that still exists',
    /const remaining = \[\.\.\.openFileTabs\.keys\(\)\]/u.test(client) &&
      /const next = remaining\.length > 0 \? remaining\[remaining\.length - 1\] : null/u.test(client) &&
      /activateFileTab\(next\)/u.test(client),
    'closing the active file while another stays open must not dump the whole row of files for Chat')
  check('the close path only leaves the strip when nothing file-shaped is left',
    client.indexOf('if (next === null) openView(\'chat\', \'\')') > 0,
    'Chat must be the absence of a file tab, not the first thing every close does')
  check('a click is only claimed when the tab could be created',
    /decision === 'pane' && \(fileView\?\.open\(/u.test(client) &&
      (client.match(/decision === 'pane' && \(fileView\?\.open\(/gu) ?? []).length === 2,
    'claiming a click the view cannot show turns "open this file" into nothing')
  check('the file view reuses the plugin editor, not a second reader',
    client.includes("require.async('./client.editor.js')") && client.includes('ConversationFileEditor') &&
      /surface: 'conversation'/u.test(client) && !/sshwsp-filepane-text/u.test(client),
    'a read-only <pre> would drop editing, highlighting and the save path')
  check('the view renders the editor inline, not as an overlay',
    /inline: true/u.test(client) && /sshwsp-editor-panel-inline/u.test(clientSource(pluginRoot)) &&
      /return inline \? shell : modalLayer\(shell\)/u.test(clientPartSource(pluginRoot, 'client.editor.js')),
    'a fixed, measured box on top of the host DOM is what read as a layer over the conversation')
  check('the inline panel drops the header and close button the tab already owns',
    /!inline \|\| dirty \|\| notice !== ''/u.test(clientPartSource(pluginRoot, 'client.editor.js')) &&
      /inline \? null : jsx\('span', \{ className: 'sshwsp-editor-title'/u.test(clientPartSource(pluginRoot, 'client.editor.js')),
    'a repeated path line and a second × inside the tab is the overlay look in miniature')
  check('the editor chunk the view reuses saves through the plugin write route',
    /loaded\.FileEditorPanel/u.test(client) &&
      /API\.writeText/u.test(clientSource(pluginRoot)) &&
      /expected: tokens/u.test(clientSource(pluginRoot)),
    'the view editor must carry the same double-token write path as the sidebar')
  check('Esc closes too', /event\.key !== 'Escape'/u.test(client) && /closeFilePreview\(filePath, sessionId\)/u.test(client),
    'the keyboard half must not depend on focus staying inside the view')
  check('the view asks before dropping unsaved text',
    /t\('edit\.unsavedPrompt'\)/u.test(client) && /onDirtyChange/u.test(client) &&
      /isFileDirty\(sessionId, filePath\)/u.test(client) && /setFileDirty\(sessionId, filePath/u.test(client),
    'a × or Esc that discards typing is worse than one that refuses to close')
  check('Esc does not steal a modal dialog\'s key',
    /\[role="dialog"\]\[aria-modal="true"\]/u.test(client), 'Escape would close the view behind an open dialog')
  check('Esc inside the editor is left to the editor',
    /activeElement\.closest\('\.sshwsp-editor-panel'\)/u.test(client),
    'the editor owns its own Escape (find bar first), so the view must not double-handle it')
  check('the composer is hidden only while a file view is open, and only when asked',
    /function applyComposerHiding/u.test(client) &&
      /const hide = mountedFileViews > 0 && fileViewPreferences\.hideComposer === true/u.test(client) &&
      /data-sshwsp-composer-off/u.test(clientSource(pluginRoot)) &&
      /\[data-sshwsp-composer-off\] \{ display: none !important; \}/u.test(clientSource(pluginRoot)),
    'the composer is a seat under the view area, so a file tab sits above it unless the seat is hidden')
  check('the composer is re-decided when the setting changes, not only at mount',
    /applyPreferences/u.test(client) && /await saveFileViewPreference/.test(panel) === false &&
      /applyComposerHiding\(\)/u.test(client),
    'flipping the checkbox while a file is open must take effect immediately')
  check('closing the file view puts the composer back',
    /mountedFileViews = Math\.max\(0, mountedFileViews - 1\)[\s\S]{0,120}applyComposerHiding\(\)/u.test(client),
    'a hidden composer that never comes back is a lost input box')
  check('switching back to the right-hand preview drops the open files',
    /if \(settings\.fileView === 'sidebar' && openFileTabs\.size > 0\) closeEveryFileTab\(\)/u.test(client),
    'the tab would keep a file nobody asked to keep')

  check('the panel publishes a saved value to the bridge',
    panel.includes('applyPreferences(result.preferences)'), 'a save that never reaches the bridge leaves the click stale')
  check('the panel applies every /status reply',
    panel.includes('applyPreferences(statusData?.preferences)'), 'a hand-edited value would only apply after a reload')
  check('the setting row is a two-state switch, not a checkbox',
    /role: 'radiogroup'/u.test(panel) && /role: 'radio'/u.test(panel) && panel.includes('sshwsp-seg-btn-on'),
    'a single box cannot express "right-hand tree" as the other answer')
  check('the settings pane offers the composer switch beside the file-view target',
    panel.includes('fileview.hideComposer') && panel.includes("hideComposer: event.target.checked") &&
      panel.includes("status.preferences?.hideComposer !== false"),
    'the composer stays on screen under a file tab, so there has to be a way to hide it')
  check('...and only asks about it when files open in the conversation',
    /\(status\.preferences\?\.fileView \?\? 'sidebar'\) === 'conversation' && jsx\('label'/u.test(panel),
    'with the right-hand tree the composer never sits under a file, so the switch cannot change anything')
  check('the save goes through the POST route', panel.includes('API.preferences'),
    'the panel must not write the store through another door')
  check('the save failure is reported, not swallowed',
    panel.includes("'localtools.saveFail'") && panel.includes("toastError(t(failKey)") &&
      panel.includes("'fileview.saveFail'"), 'a refused save would look like a successful one')
  check('both locales define the new strings',
    [...client.matchAll(/'fileview\.group': '([^']*)'/g)].length === 2 &&
    [...client.matchAll(/'preview\.tabClose': '([^']*)'/g)].length === 2 &&
    [...client.matchAll(/'fileview\.target': '([^']*)'/g)].length === 2 &&
    [...client.matchAll(/'preview\.empty': '([^']*)'/g)].length === 0 &&
    [...client.matchAll(/'preview\.tabLabel': '([^']*)'/g)].length === 0,
    'a missing key renders as a raw namespace path')

  // ---- show files (the directory pickers) ----
  // One preference, two consumers: the panel row that saves it and the pickers
  // that read it at listing time. Pinning both sides here keeps a saved value
  // from silently meaning nothing.
  check('the panel exposes a show-files row wired to the same save path',
    /status\.preferences\?\.showFiles === true/u.test(panel) &&
      /saveFileViewPreference\(\{ showFiles: event\.target\.checked \}\)/u.test(panel),
    'the option has no control, or it writes somewhere else')
  check('the pickers read the preference when they list',
    /function pickerShowsFiles \(\)/u.test(client) &&
      /pickerShowsFiles\(\) \? '' : '&dirs=1'/u.test(client) &&
      [...client.matchAll(/pickerShowsFiles\(\) \? '' : '&dirs=1'/g)].length === 2,
    'a picker no longer consults the preference, or only one of the two does')
  check('the panel reloads the saved value into the pickers',
    /showFiles: next\?\.showFiles === true/u.test(client),
    'the normalized snapshot drops the new key, so a save never reaches the pickers')

  // ---- local-session SSH tool groups (local only; ssh:// sessions keep all) ----
  const panelGroups = /const LOCAL_TOOL_GROUPS = Object\.freeze\(\[([^\]]*)\]\)/u.exec(panel)?.[1]
    ?.split(',').map(item => item.trim().replace(/^'|'$/gu, ''))
  check('the panel mirrors the host tool-group ids and order',
    JSON.stringify(panelGroups) === JSON.stringify(LOCAL_TOOL_GROUP_IDS),
    JSON.stringify(panelGroups))
  check('the panel renders one switch per group from the stored preference',
    /LOCAL_TOOL_GROUPS\.map\(\(id\) =>/u.test(panel) &&
      /Array\.isArray\(status\.preferences\?\.localToolGroups\) \? status\.preferences\.localToolGroups : \[\]/u.test(panel) &&
      /const on = selected\.includes\(id\)/u.test(panel),
    'a group without a switch or a missing fallback would hide the setting')
  check('the local tool-group switches sit in one row with hints behind a ? mark',
    /className: 'sshwsp-toolgroups'/u.test(panel) &&
      /jsx\(TipMark, \{ label: t\(`localtools\.\$\{id\}`\), text: t\(`localtools\.\$\{id\}Hint`\) \}\)/u.test(panel) &&
      !/localToolsOpen|sshwsp-fold/u.test(panel) &&
      /\.sshwsp-toolgroups \{[^}]*flex-direction: row;[^}]*flex-wrap: wrap;/u.test(client) &&
      /\.sshwsp-toolgroup:last-child \.sshwsp-tip \{[^}]*left: auto; right: -6px;/u.test(client),
    'five full-width rows with inline hints waste the pane, or a missing ? hides a group explanation')
  check('the local tool-group row no longer renders inline hint lines',
    !/sshwsp-toolgroup-\$\{id\}-hint/u.test(panel) &&
      !/sshwsp-toolgroup \.sshwsp-field-hint/u.test(client),
    'the old hint line would still compete with the one-row switches')
  check('the section-level local-tool hint lives behind the title ? mark',
    /className: 'sshwsp-section-head'[\s\S]{0,500}?jsx\(TipMark, \{ label: t\('localtools\.group'\), text: t\('localtools\.hint'\) \}\)/u.test(panel) &&
      !/className: 'sshwsp-field-hint', children: t\('localtools\.hint'\)/u.test(panel),
    'the long section explanation should be available from the title ? instead of taking its own line')
  check('every group including entry has an enabled switch and no badge',
    /disabled: fileViewBusy/u.test(panel) &&
      /const next = LOCAL_TOOL_GROUPS\.filter\(group => group === id \? event\.target\.checked : selected\.includes\(group\)\)/u.test(panel) &&
      !/const required = id === 'entry'/u.test(panel) &&
      !/disabled: fileViewBusy \|\|/u.test(panel) &&
      !panel.includes('localtools.always'),
    'entry would still be pinned on by the panel')
  check('toggling a group saves through the shared preferences route',
    /saveFileViewPreference\(\{ localToolGroups: next \}\)/u.test(panel) &&
      /patch\?\.localToolGroups === undefined \? 'fileview\.saveFail' : 'localtools\.saveFail'/u.test(panel),
    'a toggle that does not POST leaves the setting unchanged on reload')
  check('both locales define every local tool-group label, hint and badge',
    [...client.matchAll(/'localtools\.group': '/gu)].length === 2 &&
      [...client.matchAll(/'localtools\.group': '本地会话的 SSH 工具'/gu)].length === 1 &&
      [...client.matchAll(/'localtools\.group': 'SSH tools in local sessions'/gu)].length === 1 &&
      [...client.matchAll(/'localtools\.shell': '持久终端'/gu)].length === 1 &&
      [...client.matchAll(/'localtools\.shell': 'Persistent shell'/gu)].length === 1 &&
      LOCAL_TOOL_GROUP_IDS.every(id =>
        [...client.matchAll(new RegExp(`'localtools\\.${id}': '`, 'gu'))].length === 2 &&
        [...client.matchAll(new RegExp(`'localtools\\.${id}Hint': '`, 'gu'))].length === 2) &&
      [...client.matchAll(/'localtools\.always': '/gu)].length === 0,
    'a missing locale key renders as a raw namespace path')

  // ---- the bundle / kernel contract ----
  // `loadBootChunks()` destructures the kernel into the bundle's locals. A name
  // the kernel defines but never exports arrives as `undefined` without any
  // error until something calls it: the directory pickers reported
  // "sortPickerEntries is not a function" from a listing that has nothing to do
  // with that helper. Assert the whole list, not just the two names that broke.
  const kernel = clientPartSource(pluginRoot, 'client.kernel.js')
  const bindingsStart = client.indexOf('function installBootBindings')
  const kernelNames = (/\n {6};?\(\{([^{}]*)\} = kernel\)/u.exec(client.slice(bindingsStart))?.[1] ?? '')
    .split(',')
    .map(piece => piece.trim().split(':').pop()?.trim() ?? '')
    .filter(name => /^[A-Za-z_$][\w$]*$/u.test(name))
  const kernelExports = exportedNames(kernel)
  const unexported = kernelNames.filter(name => !kernelExports.has(name))
  check('every name the bundle takes from the kernel is exported by it',
    kernelNames.length > 0 && unexported.length === 0,
    `destructured from the kernel but absent from its exports block: ${unexported.join(', ')}`)

  // A view fills the conversation area, so its one geometry claim is that it
  // takes the whole height instead of a share above the composer.
  check('the file view fills the conversation area',
    /\.sshwsp-filepane \{[^}]*height: 100%/u.test(client), 'a capped pane would leave the transcript half visible')
  // The view owns no geometry of its own any more: it sits in the host's flow,
  // and the only number it measures is the height its footer must not leave.
  const paneSource = clientPartSource(pluginRoot, 'client.js')
    .slice(clientPartSource(pluginRoot, 'client.js').indexOf('function useFilePaneHeight'))
  check('the file view is laid out in flow, not measured into place',
    /\.sshwsp-editor-panel-inline \{[^}]*position: relative/u.test(clientSource(pluginRoot)) &&
      !/style\.(left|top|width) /u.test(paneSource) &&
      !/position: 'fixed'/u.test(paneSource),
    'a fixed, measured box is exactly what made the view look like a layer over the conversation')
  // The pane takes the scrollport's height instead of growing with its content:
  // the host lets a view grow, and a growing view drags this footer into the
  // transcript's scroller.
  check('the pane takes the scrollport height, so its footer cannot scroll away',
    /function useFilePaneHeight/u.test(client) &&
      client.includes("closest('[data-conversation-scroll]')") &&
      client.includes("querySelector('[data-composer-seat]')") &&
      client.includes("querySelector('[data-composer-card]')") &&
      /const height = Math\.max\(180, Math\.round\(Math\.min\(scroller\.clientHeight, limit - top\)\)\)/u.test(client) &&
      /node\.style\.height = `\$\{height\}px`/u.test(client) &&
      /observe\(scroller\)/u.test(client),
    'a pane sized by its content scrolls the status bar with the transcript, and a pane that ignores the composer runs under it')
  check('showing or hiding the composer re-measures the pane',
    /let remeasureFilePanes = null/u.test(client) &&
      /remeasureFilePanes = schedule/u.test(client) &&
      /if \(typeof remeasureFilePanes === 'function'\) remeasureFilePanes\(\)/u.test(client),
    'hiding the composer does not resize the scrollport, so nothing else would trigger a re-measure')
  check('the composer seat is found by the host landmark before any layout guess',
    /card\.closest\('\[data-composer-seat\]'\)/u.test(client),
    'a seat whose stickiness moves to another wrapper would stop being hidden')
  // A conversation.view registration is plugin-wide, but the strip is per
  // Session: without a roster, a file opened in one Session follows the user
  // into every other one.
  check('the open files belong to a session, not to the plugin',
    /const sessionOpenFiles = new Map\(\)/u.test(client) &&
      /function adoptSession \(sessionId\)/u.test(client) &&
      /for \(const path of sessionOpenFiles\.get\(sessionId\) \?\? \[\]\) ensureFileTab\(path\)/u.test(client),
    'a plugin-wide registration would put one session\'s files in every session\'s strip')
  check('leaving a session disposes its tabs without forgetting them',
    /registeredSessionId = sessionId/u.test(client) &&
      /openFileTabs\.delete\(path\)/u.test(client) &&
      !/adoptSession[\s\S]{0,400}?sessionOpenFiles\.delete/u.test(client),
    'switching away must not close the files: switching back has to show them again')
  check('the session landmark is watched, not polled',
    /function watchConversationSession/u.test(client) &&
      /attributeFilter: \['data-conversation-session'\]/u.test(client) &&
      /const stopSessionWatch = watchConversationSession\(\)/u.test(client),
    'a view registration cannot be scoped by the host, so the roster has to follow the open session')
  // Switching workspace does not only swap the attribute: it can rebuild the
  // whole conversation shell, and then the landmark arrives inside a new
  // subtree, which an attribute-only observer never sees.
  check('a rebuilt conversation shell is noticed too, and coalesced to one pass per frame',
    /function watchConversationSession[\s\S]{0,2200}?childList: true[\s\S]{0,120}?subtree: true/u.test(client) &&
      /function watchConversationSession[\s\S]{0,1200}?if \(frame !== 0\) return[\s\S]{0,160}?requestAnimationFrame\(run\)/u.test(client),
    'the tabs of the session you come back to would never be re-registered')
  check('the landmark is cached, so a quiet conversation costs one attribute read',
    /let cachedSessionRoot = null/u.test(client) &&
      /cachedSessionRoot !== null && cachedSessionRoot\.isConnected === true/u.test(client) &&
      /cachedSessionRoot = root \?\? null/u.test(client),
    'a document-wide query on every conversation mutation is a scan, not a check')
  check('with nothing open anywhere, the watcher does not even look',
    /function syncSessionTabs[\s\S]{0,300}?if \(sessionOpenFiles\.size === 0 && openFileTabs\.size === 0\) return/u.test(client),
    'an idle plugin should not pay for the child-list pass')
  check('a rebuilt conversation root still lands on the right session',
    /function decorateFileTabs[\s\S]{0,1200}?syncSessionTabs\(\)/u.test(client),
    'an attribute observer never sees a landmark that arrives inside a new subtree')
  check('one close removes the file from every session that had it open',
    /forgetSessionFile\(path\)/u.test(client) && /function forgetSessionFile \(path\)/u.test(client),
    'a file closed from another session would come back the next time that session is visited')
  // A workspace switch can re-declare the view seat, which disposes every entry
  // registered inside it. Dropping the handles is unavoidable; dropping the
  // roster is what would lose the files for good.
  check('a re-declared seat drops the handles but keeps the roster',
    /function deregisterFileTabs/u.test(client) &&
      (() => {
        const body = /function deregisterFileTabs \(\) \{[\s\S]*?\n    \}/u.exec(client)?.[0] ?? ''
        return body.includes('openFileTabs.clear()') &&
          body.includes("registeredSessionId = ''") &&
          !body.includes('sessionOpenFiles.clear()')
      })() &&
      /function closeEveryFileTab[\s\S]{0,260}?sessionOpenFiles\.clear\(\)/u.test(client) &&
      /const stopSessionWatch = watchConversationSession\(\)[\s\S]{0,600}?deregisterFileTabs\(\)/u.test(client),
    'the host owns the entries, so a new seat has to be able to put the same files back')
  check('the two surfaces have separate panel ownership',
    /\$\{sessionId\}\\u0000\$\{surface\}/u.test(clientSource(pluginRoot)) &&
      /surface = 'preview'/u.test(clientSource(pluginRoot)),
    'opening a conversation file would close an editor already on screen in the sidebar')

  // The seat's render props are not promised to carry the session, and the host
  // reads the active session off its own body landmark — the same fallback.
  check('the session is read from the host landmark when props omit it',
    client.includes("closest('[data-conversation-session]')") &&
      client.includes("getAttribute('data-conversation-session')"),
    'a seat that passes no sessionId would render every tab empty')
}

rmSync(scratch, { recursive: true, force: true })

// ---------------------------------------------------------------------------
// [viewers] what each kind of file opens as
// ---------------------------------------------------------------------------
console.log('\n[viewers]')
{
  const bundle = clientPartSource(pluginRoot, 'client.js')
  const lift = (marker, next) => {
    const start = bundle.indexOf(marker)
    const end = bundle.indexOf(next, start)
    if (start < 0 || end < 0) throw new Error('cannot lift ' + marker)
    return bundle.slice(start, end)
  }
  // The binary table has to travel WITH the classifier: it is the only name
  // list left, and an 'unknown' verdict is meaningless without it.
  const source = lift('const VIEWER_FAMILIES', 'function viewerOf') +
    lift('const PREVIEW_BINARY_EXTENSIONS', '    /**') +
    lift('function viewerOf', '    /**\n     * Whether the directory pickers')
  const previewNameOf = (path) => String(path ?? '').split(/[\\/]/u).pop().toLowerCase()
  const isPreviewablePath = (path) => /\.(?:txt|json|ts|cts|bat)$/u.test(String(path ?? '').toLowerCase())
  const factory = new Function('previewNameOf', 'isPreviewablePath', source + '\nreturn viewerOf')
  const viewerOf = factory(previewNameOf, isPreviewablePath)
  const table = [
    ['/repo/README.md', 'markdown'],
    ['/repo/doc.markdown', 'markdown'],
    ['/repo/index.html', 'html'],
    ['/repo/page.htm', 'html'],
    ['/repo/logo.PNG', 'image'],
    ['/repo/clip.mp4', 'video'],
    ['/repo/song.mp3', 'audio'],
    ['/repo/manual.pdf', 'pdf'],
    ['/repo/config.json', 'text'],
    ['/repo/archive.zip', 'binary'],
    ['/repo/tsconfig.cts', 'text'],
    ['/repo/build.bat', 'text'],
    // Neither text-by-name nor binary-by-name: the bytes decide, so the name
    // alone must not send it to the host's preview.
    ['/repo/LICENSE-APACHE', 'unknown'],
    ['/repo/script', 'unknown'],
  ]
  for (const [path, kind] of table) {
    check(path + ' opens as ' + kind, viewerOf(path) === kind)
  }
  check('the pane borrows the table instead of copying it',
    /const \{ isPreviewablePath, isDocumentPath, previewNameOf, fileTabName, fileTabIdOf, viewerOf, aliasOfSession \} = host/u
      .test(clientPartSource(pluginRoot, 'client.fileview.js')) &&
      /\n        viewerOf,\n/u.test(bundle) &&
      /\n        aliasOfSession: /u.test(bundle),
    'two tables would drift')
  check('opening a file uses the same gate as the claim',
    /const viewer = viewerOf\(path\)\n      if \(viewer === 'binary'\) return false/u.test(clientPartSource(pluginRoot, 'client.fileview.js')) &&
      !/if \(!isPreviewablePath\(path\)\) return false/u.test(clientPartSource(pluginRoot, 'client.fileview.js')),
    'claiming the click and then declining it sends media back to the host after the navigation was prevented')
}

// ---------------------------------------------------------------------------
// [byte route] ranges and real media types
// ---------------------------------------------------------------------------
const load = (rel) => import(new URL('../../' + rel, import.meta.url).href)
const ROOT = pluginRoot
console.log('\n[byte route]')
{
  const range = await load('src/routes/byte-range.js')
  check('a png is served as an image, not octet-stream',
    range.mediaTypeOfPath('a/b/c.png') === 'image/png' && range.mediaTypeOfPath('x.mp4') === 'video/mp4' &&
      range.mediaTypeOfPath('x.pdf') === 'application/pdf')
  check('an unknown suffix stays octet-stream', range.mediaTypeOfPath('x.bin') === 'application/octet-stream')
  const window = range.parseByteRange('bytes=10-19', 100)
  check('one range window is parsed', window !== null && window.start === 10 && window.end === 19)
  const openEnded = range.parseByteRange('bytes=90-', 100)
  check('an open-ended range reaches the end', openEnded.start === 90 && openEnded.end === 99)
  const suffix = range.parseByteRange('bytes=-10', 100)
  check('a suffix range counts from the end', suffix.start === 90 && suffix.end === 99)
  check('no header means no range', range.parseByteRange(undefined, 100) === null)
  check('a start past the end is refused', range.parseByteRange('bytes=200-300', 100) === 'invalid')
  check('a reversed window is refused', range.parseByteRange('bytes=20-10', 100) === 'invalid')
  check('multi-range is refused rather than half-served', range.parseByteRange('bytes=0-1,5-6', 100) === 'invalid')
}

// ---------------------------------------------------------------------------
// [html view] relative references become byte-route URLs
// ---------------------------------------------------------------------------
console.log('\n[html view]')
{
  const rewrite = await load('src/routes/html-rewrite.js')
  const byteUrl = (target) => 'byte:' + target
  const html = '<link href="./style.css"><img src="../img/a.png"><a href="#top">t</a>' +
    '<script src="/app.js"></script><div style="background: url(bg.png)"></div>' +
    '<a href="https://example.com/x">x</a>'
  const out = rewrite.rewriteHtmlReferences(html, '/site/docs/page.html', byteUrl)
  check('a sibling stylesheet is resolved against the document', out.includes('href="byte:/site/docs/style.css"'))
  check('a parent-relative image is resolved too', out.includes('src="byte:/site/img/a.png"'))
  check('a root-relative script is resolved against the remote root', out.includes('src="byte:/app.js"'))
  check('an inline url() is resolved', out.includes('url(byte:/site/docs/bg.png)'))
  check('a fragment is left alone', out.includes('href="#top"'))
  check('an absolute URL is left alone', out.includes('href="https://example.com/x"'))
  const route = readFileSync(path.join(ROOT, 'src/routes/view.js'), 'utf8')
  check('the route refuses documents past its window', /HTML_TOO_LARGE/u.test(route))
  check('the route serves html with an explicit type', /text\/html; charset=utf-8/u.test(route))

  const coreRoot = process.env.DSH_CORE_ROOT
  if (!coreRoot) {
    console.log('  SKIP  DSH_CORE_ROOT is not set (the /html response check needs the assembled peer tree)')
  } else {
    process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)
    const { viewRoutes } = await load('src/routes/view.js')
    const { ROUTES } = await load('src/routes/routes.js')
    const { SANDBOX_CSP } = await load('src/routes/byte-range.js')
    const seeded = createFakeSftp({
      files: {
        '/srv/page.html': '<!doctype html><link rel="stylesheet" href="./style.css"><script>window.x = 1</script><p>ok</p>',
      },
      dirs: ['/srv'],
    })
    const engine = fakeSftpEngine(seeded.sftp)
    const routes = viewRoutes({
      engine,
      router: { roots: new Set(['ssh://a/srv']) },
      guard: () => true,
      ctx: {},
    })
    const htmlRoute = routes.find(entry => entry.path === ROUTES.html)
    const state = { status: undefined, headers: {}, body: Buffer.alloc(0) }
    const res = {
      get headersSent () { return state.status !== undefined },
      writeHead (status, headers) {
        state.status = status
        state.headers = headers ?? {}
        return res
      },
      write (chunk) {
        state.body = Buffer.concat([state.body, Buffer.from(chunk)])
        return true
      },
      end (chunk) {
        if (chunk !== undefined) state.body = Buffer.concat([state.body, Buffer.from(chunk)])
        return res
      },
      on () {},
    }
    await htmlRoute.handler({
      method: 'GET',
      url: `${ROUTES.html}?alias=a&path=${encodeURIComponent('/srv/page.html')}`,
      headers: { host: 'localhost:4074' },
      socket: { remoteAddress: '127.0.0.1', localPort: 4074 },
      on () {},
    }, res)
    check('the /html response answers 200', state.status === 200, String(state.status))
    check('its CSP is the sandbox policy byte for byte',
      state.headers['content-security-policy'] === SANDBOX_CSP,
      JSON.stringify(state.headers['content-security-policy']))
    check('...and that policy carries the sandbox directive without any allow token',
      /^sandbox;/u.test(String(state.headers['content-security-policy'])) &&
        !/allow-same-origin|allow-scripts/u.test(String(state.headers['content-security-policy'])),
      JSON.stringify(state.headers['content-security-policy']))
    check('the response is nosniff',
      state.headers['x-content-type-options'] === 'nosniff',
      JSON.stringify(state.headers['x-content-type-options']))
    check('the response is typed as UTF-8 HTML',
      state.headers['content-type'] === 'text/html; charset=utf-8',
      JSON.stringify(state.headers['content-type']))
    check('the declared length matches the bytes actually written',
      state.headers['content-length'] === String(state.body.length),
      `${state.headers['content-length']} vs ${state.body.length}`)
    check('the body is the rewritten document',
      state.body.includes(Buffer.from('<p>ok</p>')) &&
        state.body.includes(Buffer.from(`${ROUTES.download}?path=%2Fsrv%2Fstyle.css&inline=1&alias=a`)),
      state.body.toString('utf8').slice(0, 200))
  }
}

// ---------------------------------------------------------------------------
// [renderer] the document pane renders with the plugin's own styled renderer
// ---------------------------------------------------------------------------
console.log('\n[renderer]')
{
  const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
  check('the host MarkdownText is NOT borrowed',
    !chunk.includes("require('@deepseek-ai/dsh-client-ui-primitives')"),
    'its look comes from CSS modules a plugin chunk cannot import: rendered output is unstyled')
  check('the document goes through the plugin renderer',
    /jsx\(Document, \{ text: state\.text, t, imgSrc: imageResolverFor\(path, sessionId\) \}\)/u.test(chunk),
    'the only renderer that carries the plugin stylesheet')
  check('a document image is routed through the byte route',
    /byteUrlOf\(API\.download, absolute, sessionId/u.test(chunk) &&
      /function resolveRelativePath/u.test(chunk) &&
      /function imageResolverFor/u.test(chunk),
    'a remote <img src> has no local file to point at')
  check('the pane carries its own close button',
    /className: 'sshwsp-filepane-head'/u.test(chunk) &&
      /className: 'sshwsp-filepane-close'/u.test(chunk) &&
      /closeFilePreview\(filePath, sessionId\)/u.test(chunk),
    'a tab collapsed into the overflow menu has no × on the strip, so the pane needs one')
  check('fenced code is toned, not flat',
    /sshwsp-md-tok-\$\{run\.kind\}/u.test(clientPartSource(pluginRoot, 'client.markdown.js')) &&
      /sshwsp-md-tok-comment/u.test(clientPartSource(pluginRoot, 'client.styles.js')),
    'the host preview colours code; a flat grey block is the thing being compared')
  check('an unresolvable image keeps the placeholder path',
    /typeof src !== 'string' \|\| src === ''/u.test(clientPartSource(pluginRoot, 'client.markdown.js')),
    'an unknown alias must not become src="" (which looks like a broken image)')
  const styles = clientPartSource(pluginRoot, 'client.styles.js')
  check('the pane carries the token class, not only a scope selector',
    /className: 'sshwsp-filepane sshwsp-tokens'/u.test(chunk) && /\.sshwsp-tokens,\n/u.test(styles),
    'a class that carries the token definitions works anywhere; a scope selector depends on an ancestor')
  check('the file pane defines the token scope it renders in',
    /\.sshwsp,\n\.sshwsp-filepane,/u.test(styles) &&
      /body:not\(\[data-ds-dark-theme\]\) \.sshwsp-filepane,/u.test(styles),
    'the pane renders OUTSIDE .sshwsp; without the scope every var(--sshwsp-*) is empty and borders/backgrounds vanish')
  check('the document body takes the token text colour, not the host default',
    /\.sshwsp-md \{ max-width: 1240px;[^}]*color: var\(--sshwsp-text\)/u.test(styles),
    'unstyled-looking text is the symptom of an unresolved token')
  check('source and preview share one column',
    /\.sshwsp-filepane-body \.sshwsp-editor-panel-inline \{[^}]*max-width: 1284px;[^}]*margin: 0 auto;/u.test(styles) &&
      /\.sshwsp-md \{ max-width: 1240px/u.test(styles),
    '1240px of text plus 22px of side padding on each side: the buffer must not be full-bleed next to a centred document')
  check('the mode buttons end on the text edge',
    (() => {
      const rule = /\.sshwsp-filepane-bar \{([^}]*)\}/u.exec(styles)
      if (rule === null) return false
      return rule[1].includes('max-width: 1284px') &&
        rule[1].includes('justify-content: flex-end') &&
        rule[1].includes('padding: 6px 22px 4px') &&
        rule[1].includes('margin: 0 auto')
    })(),
    'a bar pinned to the pane edge puts the buttons past the text column; the 22px must match the docpane padding')
}

// [media] byte viewers need an alias, and failures name the reason
console.log('\n[media]')
{
  const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
  check('a local workspace keeps its media',
    chunk.includes("if (viewer !== 'text' && viewer !== 'markdown')") &&
      chunk.includes("if (alias === '' && (typeof sessionId !== 'string' || sessionId === '')) return false"),
    'a local file has no alias but still has a session to fence the read against')
  check('one byte URL builder serves both worlds',
    chunk.includes('function byteUrlOf (base, path, sessionId, extra = {})') &&
      chunk.includes("else if (typeof sessionId === 'string' && sessionId !== '') query.set('sessionId', sessionId)") &&
      chunk.includes("const source = byteUrlOf(API.html, path, sessionId)"),
    'two hand-built URLs drifted apart once already')
  check('the frame is always strictly sandboxed, with no script or same-origin escape', (() => {
    const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
    return /sandbox: ''/u.test(chunk) &&
      !/allow-same-origin/u.test(chunk) &&
      !/allow-scripts/u.test(chunk)
  })(), 'a previewed page must never run scripts or reach the app origin')
  check('the HTML preview offers no unlock control', (() => {
    const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
    const locale = clientPartSource(pluginRoot, 'client.locale.js')
    return !/htmlview-toggle/u.test(chunk) &&
      !/\bunlocked\b/u.test(chunk) &&
      !/preview\.htmlUnlocked|preview\.htmlUnlock|preview\.htmlLock/u.test(locale) &&
      /preview\.htmlSandboxed/u.test(locale)
  })(), 'the CSP is fixed, so a toggle that claims to unlock scripts would be a lie')
  check('a failed media preview quotes the route',
    chunk.includes('sshwsp-filepane-reason') &&
      chunk.includes("typeof body?.error === 'string'"),
    'the element only says "no"; the JSON body says which repair it needs')
}

// [sniff] whose bytes decide, not whose name
console.log('\n[sniff]')
{
  const { sniffTextBytes, bomlessUtf16, SNIFF_BYTES } = await load('src/routes/text-sniff.js')
  check('a plain UTF-8 file is text', sniffTextBytes(Buffer.from('hello\n')).kind === 'text')
  check('a NUL after the encoding checks is binary',
    sniffTextBytes(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00])).kind === 'binary')
  check('a UTF-8 BOM keeps text as text',
    sniffTextBytes(Buffer.from('\ufeffhi', 'utf8')).encoding === 'utf8-bom')
  check('UTF-16 without a BOM is not binary',
    sniffTextBytes(Buffer.from('hello world', 'utf16le')).kind === 'text' &&
      bomlessUtf16(Buffer.from('hello world', 'utf16le')) === 'utf16le')
  check('a legacy CJK file stays text',
    sniffTextBytes(Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0xca, 0xc0, 0xbd, 0xe7])).kind === 'text')
  check('the window is the documented 4 KiB', SNIFF_BYTES === 4096)

  const routes = readFileSync(new URL('../../src/routes/text.js', import.meta.url), 'utf8')
  check('the read route answers the sniff', routes.includes("trimmedParam(url, 'sniff') === '1'") &&
    routes.includes('sniffTextBytes(head)'), 'the client asks by path, so the route has to answer')

  const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
  check('the pane probes instead of refusing', chunk.includes('function probeFile') &&
    chunk.includes("sniffedKinds.set(key, kind)"), 'a verdict costs one read and is then free')
  check('...and says so while it waits', chunk.includes('preview.sniffing') && chunk.includes('function BinaryNote'))

  const bundleSource = clientPartSource(pluginRoot, 'client.js')
  check('an unknown suffix is not a refusal', /return 'unknown'/u.test(bundleSource) &&
    /PREVIEW_BINARY_EXTENSIONS/u.test(bundleSource), 'binary needs a name list; everything else is sniffed')
  check('the fast path still knows cts and bat', /'bat', 'cmd', 'cts'/u.test(bundleSource),
    'a whitelist is there so the common case never waits for a probe')
}

// [compatibility] a stale server is named, not guessed at
console.log('\n[compatibility]')
{
  const routes = readFileSync(new URL('../../src/routes/routes.js', import.meta.url), 'utf8')
  const workspaces = readFileSync(new URL('../../src/routes/workspaces.js', import.meta.url), 'utf8')
  const panel = clientPartSource(pluginRoot, 'client.panel.js')
  const bundleSource = clientPartSource(pluginRoot, 'client.js')
  check('the server publishes what it can do',
    /export const SERVER_FEATURES = \[/u.test(routes) && workspaces.includes('features: SERVER_FEATURES'),
    'a restart is a human action; the client must not assume the new routes are live')
  check('the features cover what the previews need',
    ['byte-range', 'html-rewrite', 'local-bytes', 'sniff']
      .every((name) => routes.includes("'" + name + "'")),
    'one missing route is one silent failure')
  check('the client checks the list', bundleSource.includes('REQUIRED_SERVER_FEATURES') &&
    bundleSource.includes('noteServerCompatibility'))
  check('the panel says so instead of failing later',
    panel.includes('settings.restartRequired') && panel.includes('restartNeeded'))
}

// [local bytes] a local preview is served from disk under the session fence
console.log('\n[local bytes]')
{
  const localBytes = readFileSync(new URL('../../src/routes/local-bytes.js', import.meta.url), 'utf8')
  const transfers = readFileSync(new URL('../../src/routes/transfers.js', import.meta.url), 'utf8')
  const view = readFileSync(new URL('../../src/routes/view.js', import.meta.url), 'utf8')
  check('a local read is fenced by the session root',
    localBytes.includes('localRootOf(owner)') && localBytes.includes('isWithinLocalRoot(root, local)'),
    'the root must come from the session, never from the request')
  check('a junction cannot walk the read outside',
    localBytes.includes('await realpath(local)') && localBytes.includes('isWithinLocalRoot(root, absolute)'),
    'the lexical check alone is not enough on Windows')
  check('both byte routes take the local branch',
    transfers.includes('resolveLocalRead(ctx') && view.includes('resolveLocalRead(ctx'),
    'the media viewer and the HTML frame share the download source')
  check('a local byte route is addressed by session, not by alias',
    clientPartSource(pluginRoot, 'client.fileview.js').includes("query.set('sessionId', sessionId)") && transfers.includes("trimmedParam(url, 'sessionId')"),
    'a local workspace has no alias to name it by')
}

// [target] a workspace-spelled path is normalised before SFTP sees it
console.log('\n[target]')
{
  const { resolveRemoteTarget } = await load('src/routes/remote-target.js')
  const prefixed = resolveRemoteTarget('', 'ssh://qiyk/home/qiyk/test/dzfp.pdf')
  check('an ssh:// spelling is split into alias and path',
    prefixed?.alias === 'qiyk' && prefixed?.remotePath === '/home/qiyk/test/dzfp.pdf',
    JSON.stringify(prefixed))
  check('an explicit alias wins over the prefix', (() => {
    const target = resolveRemoteTarget('other', 'ssh://qiyk/home/a.png')
    return target?.alias === 'other' && target?.remotePath === '/home/a.png'
  })(), 'the route already said which host it means')
  check('a bare path is passed through', (() => {
    const target = resolveRemoteTarget('qiyk', '/home/a.png')
    return target?.alias === 'qiyk' && target?.remotePath === '/home/a.png'
  })(), 'the common case must not regress')
  check('a bare path with no alias names nothing', resolveRemoteTarget('', '/home/a.png') === undefined)
  check('a broken prefix is a bad request, not a missing file',
    resolveRemoteTarget('qiyk', 'ssh://broken') === undefined)
  const transfers = readFileSync(new URL('../../src/routes/transfers.js', import.meta.url), 'utf8')
  const view = readFileSync(new URL('../../src/routes/view.js', import.meta.url), 'utf8')
  check('both byte routes normalise', transfers.includes('resolveRemoteTarget(') && view.includes('resolveRemoteTarget('),
    'the media viewer and the HTML frame take the same path, so both need the same split')
  check('the raw query string never reaches SFTP',
    !/openRemoteRead\(engine, alias, trimmedParam\(url, 'path'\)/u.test(transfers),
    'passing ssh://qiyk/home/… to sftpStatOrNull is the bug this guards')
}

// [tab menu] right-click on a file tab closes only file tabs
console.log('\n[tab menu]')
{
  const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
  const bundle = clientPartSource(pluginRoot, 'client.js')
  const locale = clientPartSource(pluginRoot, 'client.locale.js')

  check('a file tab carries the claim marker',
    chunk.includes("button.setAttribute('data-sshwsp-tab-path', path)"),
    'the tab element is the host\'s, so the only handle we can own is an attribute we write')
  check('the tab menu lives with the tab feature, not the bundle',
    chunk.includes("const marked = button.getAttribute('data-sshwsp-tab-path')") &&
      chunk.includes('const FILE_TAB_SELECTOR') &&
      !bundle.includes('function openFileTabMenu') &&
      bundle.includes('menu: { show: (model, x, y) => renderMenuDom(model, x, y) }'),
    'the bundle owns HOW a menu is drawn; what a tab menu means belongs to the file view chunk')
  check('...and trusts a label only when it is unique', (() => {
    // Both functions travel together: the fallback asks for the DRAWn label, so
    // a bare-name argument would be a second naming rule waiting to disagree.
    const source = chunk.slice(chunk.indexOf('function displayPathOf'), chunk.indexOf('function clickNthByText')) +
      chunk.slice(chunk.indexOf('function pathOfTabLabel'), chunk.indexOf('function closeTabs ('))
    const pathOf = new Function(
      'openFileTabs', 'fileTabName', 'sessionOpenFiles', 'registeredSessionId',
      source + '; return pathOfTabLabel',
    )(
      new Map([['/a/index.ts', () => {}], ['/b/index.ts', () => {}], ['/c/README.md', () => {}]]),
      path => path.split('/').pop(),
      new Map([['s1', ['/a/index.ts', '/b/index.ts', '/c/README.md']]]),
      's1',
    )
    return pathOf('README.md') === '/c/README.md' && pathOf('index.ts') === undefined
  })(), 'closing the wrong index.ts is worse than showing no menu')

  check('the menu offers exactly the three close verbs',
    chunk.includes("translate('tabmenu.close')") &&
      chunk.includes("translate('tabmenu.closeOthers')") &&
      chunk.includes("translate('tabmenu.closeRight')") &&
      chunk.includes('disabled: others.length === 0') &&
      chunk.includes('disabled: right.length === 0'),
    'a verb with nothing to act on is drawn disabled, not hidden')
  check('"to the right" follows the roster order',
    chunk.includes('fileBatchFor(paths, path)') && chunk.includes('list.slice(index + 1)'),
    'the host renders entries in registration order, which IS the visual order')
  check('the strip is only the fallback list, never the whole story',
    chunk.includes('[role="tab"][data-sshwsp-tab-path]') &&
    'chat, trajectory and other plugins\' views carry no marker, so they are never in the batch')

  const batch = (() => {
    const source = chunk.slice(chunk.indexOf('function closeTabs ('), chunk.indexOf('/** Close one file tab'))
    const open = new Map([['/a.ts', () => {}], ['/b.ts', () => {}], ['/c.ts', () => {}]])
    const closed = []
    let prompts = 0
    const build = (answer) => new Function(
      'openFileTabs', 'isFileDirty', 'translate', 'closeFilePreview', 'window',
      source + '; return closeTabs',
    )(open, (_session, path) => path === '/a.ts' || path === '/b.ts',
      (key, params) => key + ':' + (params?.count ?? ''), path => { closed.push(path) },
      { confirm: () => { prompts += 1; return answer } })
    return { build, closed, prompts: () => prompts }
  })()

  const confirmed = batch.build(true)
  const closedCount = confirmed(['/a.ts', '/b.ts', '/c.ts'], 's1')
  check('a batch asks once for every unsaved file',
    closedCount === 3 && batch.prompts() === 1 && batch.closed.length === 3,
    'one dialog per tab would be an interrogation, and naming one buffer hides the others')
  check('...and a refusal aborts the whole batch', (() => {
    const closed = []
    const source = chunk.slice(chunk.indexOf('function closeTabs ('), chunk.indexOf('/** Close one file tab'))
    const run = new Function('openFileTabs', 'isFileDirty', 'translate', 'closeFilePreview', 'window',
      source + '; return closeTabs')(
      new Map([['/a.ts', () => {}], ['/b.ts', () => {}]]),
      () => true, key => key, path => { closed.push(path) }, { confirm: () => false })
    return run(['/a.ts', '/b.ts'], 's1') === 0 && closed.length === 0
  })(), 'a partial close after a refusal would leave a row that no longer matches the prompt')

  check('both languages name the menu',
    /tabmenu\.close': '关闭'/u.test(locale) && /tabmenu\.close': 'Close'/u.test(locale) &&
      locale.includes("'preview.tabsUnsaved'"),
    'an untranslated verb falls back to the key, which is not a word')
}

// [tab labels] a colliding name grows a dim tail, not a prefix
console.log('\n[tab labels]')
{
  const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
  const source = chunk.slice(chunk.indexOf('function displayPathOf'), chunk.indexOf('function clickNthByText'))
  const build = (paths, session = 's1') => new Function(
    'fileTabName', 'sessionOpenFiles', 'registeredSessionId', 'openFileTabs',
    source + '; return tabDirTailFor',
  )(
    path => path.split(/[/\\\\]/u).pop(),
    new Map([[session, paths]]),
    session,
    new Map(paths.map(path => [path, () => {}])),
  )

  check('a unique name carries no tail',
    build(['/a/README.md', '/a/app.ts'])('/a/app.ts') === '',
    'the tail exists to tell twins apart, not to name paths nobody asked for')
  check('a colliding name grows the shortest tail',
    (() => {
      const tail = build(['/x/src/index.ts', '/y/lib/index.ts'])
      return tail('/x/src/index.ts') === '…/src' && tail('/y/lib/index.ts') === '…/lib'
    })(), 'one segment is enough when the parents already differ')
  check('a deeper collision grows the tail, not the name',
    (() => {
      const tail = build(['/r/a/x/index.ts', '/r/b/x/index.ts'])
      return tail('/r/a/x/index.ts') === '…/a/x' && tail('/r/b/x/index.ts') === '…/b/x'
    })(), 'the shortest prefix that disambiguates, at any depth')
  check('the tail keeps the path separator the path uses',
    (() => {
      const tail = build(['C:\\one\\api\\__init__.py', 'C:\\two\\core\\__init__.py'])
      return tail('C:\\one\\api\\__init__.py') === '…\\api'
    })(), 'a Windows workspace should not grow a mixed-separator tail')
  check('closing the twin takes the tail away',
    build(['/x/src/index.ts'])('/x/src/index.ts') === '',
    'the roster is read per render: a label is a function of what is open')
  check('the name is still the host text, the tail is ours',
    chunk.includes('label: () => fileTabName(path)') &&
      chunk.includes("setAttribute('data-sshwsp-tab-dir', '')") &&
      chunk.includes("direction: 'rtl'"),
    'React owns the name; the tail must be a node we can re-add, never text we rewrite')
  check('the tab draws no browser tooltip',
    chunk.includes("button.removeAttribute('title')") && !chunk.includes('button.title = ') &&
      chunk.includes("textOverflow: 'ellipsis'"),
    'the host chrome owns the tab strip: a black OS tooltip on top of it reads as a bug, and the pane header names the file')
  check('the tab carries its own hover label instead',
    chunk.includes('function installTabTip') && chunk.includes("'sshwsp-tabtip sshwsp-tokens'") &&
      chunk.includes('data-sshwsp-tab-path') && chunk.includes('}, 320)'),
    'a label the plugin draws can use the theme; a title the browser draws cannot')
  check('a second gate hides a host bubble that opened anyway',
    chunk.includes("setAttribute('data-sshwsp-tab-hover', '')") &&
      chunk.includes("removeAttribute('data-sshwsp-tab-hover')") &&
      clientPartSource(pluginRoot, 'client.styles.js').includes('body[data-sshwsp-tab-hover] [role="tooltip"][data-side] { display: none; }'),
    'React also synthesises pointerenter from a pointerout that fires outside our tab; the attribute is what actually keeps the second bubble away')
  check('the host tooltip is kept from opening on our tabs',
    chunk.includes("document.addEventListener('pointerover', over, true)") &&
      chunk.includes('event.stopPropagation()') &&
      chunk.includes("closest('[role=\"tab\"][data-sshwsp-tab-path]')"),
    'the host tooltip on a truncated label would stack a second bubble over ours; pointerover is what React reads for pointerenter')
  check('the hover label is positioned, clamped and torn down',
    chunk.includes('const below = box.bottom + 8') &&
      chunk.includes('below + own.height <= window.innerHeight - 8 ? below') &&
      chunk.includes('pointerX + 14') &&
      chunk.includes('document.addEventListener(\'pointermove\', moved, true)') &&
      chunk.includes('window.innerWidth - own.width - 8') &&
      chunk.includes("window.addEventListener('scroll', hide, true)") &&
      chunk.includes('tabTipDetach?.()'),
    'a fixed label over a scrolling strip must move with nothing, so it hides rather than chases')
  const chrome = clientPartSource(pluginRoot, 'client.styles.js')
  check('the hover label is styled by the plugin, not the OS',
    chrome.includes('.sshwsp-tabtip {') && chrome.includes('.sshwsp-tabtip,') &&
      chrome.includes('pointer-events: none; }'),
    'the token scope has to include the element, or --sshwsp-* vars resolve to nothing outside the panel')
}

// [strip] our own nodes are never read as the tab name
console.log('\n[strip]')
{
  const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
  const source = chunk.slice(chunk.indexOf('function tabTextOf'), chunk.indexOf('function cssEscape'))
  const node = (text, attributes = []) => ({
    textContent: text,
    hasAttribute: name => attributes.includes(name),
  })
  const lift = new Function(source + '; return tabTextOf')()
  const label = node('index.ts')
  const tail = node('…/src', ['data-sshwsp-tab-dir'])
  const close = node('×', ['data-sshwsp-tab-close'])
  check('a tail is a sibling, never part of the tab name',
    lift({ childNodes: [label, tail, close] }) === 'index.ts',
    'reading textContent glued it on, so no open file matched and the tail survived its twin being closed')
  check('...and so is the ×',
    lift({ childNodes: [label, close] }) === 'index.ts',
    'the same glued read would have made every decorated tab unrecognisable')
  check('the tab keeps the host strip to itself',
    !chunk.includes("flexWrap: 'nowrap'") && !chunk.includes("overflowX: 'auto'"),
    'one row is not ours to decide: forcing nowrap puts a scrollbar on the host strip')
}

// [freeze] the decoration pass must not wake itself up
console.log('\n[freeze]')
{
  const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
  check('re-writing a tail feeds the observer that would rewrite it',
    chunk.includes('if (tailNode.textContent !== tail) tailNode.textContent = tail'),
    'assigning the same string still mutates the node, and the strip observer then re-runs the pass: an endless microtask loop that freezes the page')
  check('the strip observer watches structure only',
    chunk.includes('stripObserver.observe(strip, { childList: true, subtree: true })') &&
      !chunk.includes('characterData: true'),
    'React replaces label nodes; it does not edit their text in place')
  check('a mounted strip is not re-queried on every DOM change',
    chunk.includes('if (strip !== null && strip.isConnected === true) return'),
    'the chat streams mutations constantly; querySelector per mutation is measurable work for no new information')
}

// [batch] "close others" reaches files folded into the host's more menu
console.log('\n[batch]')
{
  const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
  const source = chunk.slice(chunk.indexOf('function fileBatchFor'), chunk.indexOf('function openTabMenuAt'))
  const fileBatchFor = new Function(source + '; return fileBatchFor')()
  check('a batch is the roster, in open order',
    (() => {
      const { others, right } = fileBatchFor(['a.ts', 'b.ts', 'c.ts'], 'b.ts')
      return others.join() === 'a.ts,c.ts' && right.join() === 'c.ts'
    })(), 'the overflow the host folds into "more views" is the right-hand end of this list')
  check('a path opened in the same tick is still closable',
    (() => {
      const { others, right } = fileBatchFor(['a.ts'], 'z.ts')
      return others.join() === 'a.ts' && right.length === 0
    })(), 'the tab that was right-clicked must never fall out of its own batch')
  check('the menu takes its batch from the roster, not the strip',
    chunk.includes('const roster = sessionOpenFiles.get(sessionId) ?? []') &&
      chunk.includes('const { others, right } = fileBatchFor(paths, path)'),
    'a folded file tab is a menuitem with no marker: asking the DOM leaves it open')
}

// [paths] one spelling for a path the user reads
console.log('\n[paths]')
{
  const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
  const source = chunk.slice(chunk.indexOf('function displayPathOf'), chunk.indexOf('function tabSegmentsOf'))
  const displayPathOf = new Function(source + '; return displayPathOf')()
  check('a remote path keeps a URL prefix and POSIX spelling',
    displayPathOf('ssh://qiyk/home/qiyk/a\\b.py') === 'ssh://qiyk/home/qiyk/a/b.py',
    JSON.stringify(displayPathOf('ssh://qiyk/home/qiyk/a\\b.py')))
  check('a local path is spelled with backslashes throughout',
    displayPathOf('F:/GitHub/x/y.md') === 'F:\\GitHub\\x\\y.md',
    JSON.stringify(displayPathOf('F:/GitHub/x/y.md')))
  check('an already-consistent path is left alone',
    displayPathOf('/home/a/b.md') === '/home/a/b.md' && displayPathOf('\\\\srv\\share\\a.md') === '\\\\srv\\share\\a.md',
    'normalisation must not invent a rewrite where there was none')
  check('the tab tooltip and the pane header both display it',
    chunk.includes("button.removeAttribute('title')") && !chunk.includes('button.title = ') && chunk.includes('title: displayPathOf(filePath)'),
    'one path, one spelling: a tooltip and a header that disagree read as two filesystems')
}

// [size] the selector beside the preview/source switch
console.log('\n[size]')
{
  const chunk = clientPartSource(pluginRoot, 'client.fileview.js')
  const from = chunk.indexOf('const DOC_FONT_MIN')
  const to = chunk.indexOf('\n    export {')
  const fontTokensOf = new Function(`${chunk.slice(from, to)}\nreturn fontTokensOf`)()
  const base = fontTokensOf(12)
  check('the default size reproduces the historic markdown scale exactly',
    base['--sshwsp-font-doc-code'] === '12px' && base['--sshwsp-font-doc-sm'] === '13px' &&
      base['--sshwsp-font-doc'] === '14px' && base['--sshwsp-font-doc-lg'] === '18px',
    JSON.stringify(base))
  check('a larger size scales body AND heading tokens together',
    fontTokensOf(16)['--sshwsp-font-doc'] === '18px' &&
      fontTokensOf(16)['--sshwsp-font-doc-lg'] === '22px' &&
      fontTokensOf(16)['--sshwsp-font-editor'] === '16px' &&
      fontTokensOf(16)['--sshwsp-editor-line-height'] === '24px')
  check('the editable range clamps a typed number',
    fontTokensOf(9)['--sshwsp-font-editor'] === '10px' &&
      fontTokensOf(30)['--sshwsp-font-editor'] === '30px' &&
      fontTokensOf(24)['--sshwsp-font-doc'] === '26px')
  check('a bad value cannot produce an invalid token',
    fontTokensOf('nonset')['--sshwsp-font-editor'] === '12px' &&
      fontTokensOf(999)['--sshwsp-font-editor'] === '30px')
  check('the shared scale is NOT overridden, so the buttons keep their size',
    Object.keys(base).every(key => !['--sshwsp-font-2xs', '--sshwsp-font-xs', '--sshwsp-font-sm', '--sshwsp-font-md', '--sshwsp-font-lg'].includes(key)),
    Object.keys(base).join(','))

  const modesAt = chunk.indexOf("className: 'sshwsp-docmodes'")
  const sizeAt = chunk.indexOf("className: 'sshwsp-editor-font sshwsp-filepane-font sshwsp-fontsize'")
  const paneAt = chunk.indexOf("return jsx('section', {")
  check('the size field sits right after the preview/source switch',
    modesAt > 0 && sizeAt > modesAt && paneAt > sizeAt,
    `${modesAt} / ${sizeAt} / ${paneAt}`)
  check('the field is editable and clamped to 10–30 px',
    chunk.includes("type: 'number'") && chunk.includes('min: DOC_FONT_MIN') &&
      chunk.includes('max: DOC_FONT_MAX') && chunk.includes('step: 1') &&
      chunk.includes('value: fontSizeText') &&
      chunk.includes('onChange: (event) => typeFontSize(event.target.value)') &&
      chunk.includes('onBlur: commitFontSize') &&
      chunk.includes("if (event.key === 'Enter') commitFontSize()"))
  check('the field reads and writes the persisted preference',
    chunk.includes("title: t('edit.fontSizeHint')") &&
      chunk.includes("'aria-label': t('edit.fontSizeLabel')") &&
      chunk.includes('void changeFontSize(size)') &&
      chunk.includes('await props.onFontSize(next)'))
  check('the tokens are published on the pane, so preview and source share them',
    /className: 'sshwsp-filepane sshwsp-tokens',\n\s*style: fontTokens,/u.test(chunk) &&
      chunk.includes('jsx(Editor, {') && chunk.includes('fontSize,') &&
      chunk.includes('onFontSize: changeFontSize'))

  const styles = clientPartSource(pluginRoot, 'client.styles.js')
  check('the selector is a pill with its own hover and focus ring',
    /\.sshwsp-filepane-font \{[^}]*border-radius: var\(--sshwsp-radius-pill\)/u.test(styles) &&
      /\.sshwsp-filepane-font \{[^}]*background: var\(--sshwsp-surface-2\)/u.test(styles) &&
      /\.sshwsp-filepane-font:hover \{/u.test(styles) &&
      /\.sshwsp-filepane-font:focus-visible \{/u.test(styles))
  check('the document rules read the scoped tokens, not the shared scale',
    /\.sshwsp-md \{[^}]*font-size: var\(--sshwsp-font-doc, var\(--sshwsp-font-md\)\)/u.test(styles) &&
      /\.sshwsp-md h1 \{[^}]*font-size: var\(--sshwsp-font-doc-lg,/u.test(styles) &&
      /\.sshwsp-md h4, \.sshwsp-md h5, \.sshwsp-md h6 \{[^}]*font-size: var\(--sshwsp-font-doc-sm,/u.test(styles))
  const sizeInputRule = /\.sshwsp-fontsize-input \{([^}]*)\}/u.exec(styles)?.[1] ?? ''
  check('the field is one step larger than the chrome and keeps its native stepper',
    sizeInputRule.includes('font-size: var(--sshwsp-font-xs)') &&
      /\.sshwsp-fontsize \{[^}]*font-size: var\(--sshwsp-font-xs\)/u.test(styles) &&
      /\.sshwsp-filepane-font \{[^}]*padding: 4px 8px/u.test(styles) &&
      !/appearance/u.test(sizeInputRule) &&
      !/\.sshwsp-fontsize-input::-webkit-inner-spin-button/u.test(styles) &&
      !/\.sshwsp-fontsize::after/u.test(styles) &&
      /\.sshwsp-fontsize-unit \{/u.test(styles) &&
      /\.sshwsp-fontsize:focus-within \{/u.test(styles))
  check('the switch buttons stay on the shared 2xs step',
    /\.sshwsp-docmode \{[^}]*font-size: var\(--sshwsp-font-2xs\)/u.test(styles))
}

// ---------------------------------------------------------------------------
// [client chat remote links] `ssh://` pills opened via right-sidebar resources
// ---------------------------------------------------------------------------
console.log('\n[chat remote links]')

function liftChatLinkHelpers () {
  const text = clientPartSource(pluginRoot, 'client.js')
  const start = text.indexOf('    const CHAT_LINK_CODE_EXTENSIONS = new Set([')
  const end = text.indexOf('    /**\n     * Stable opaque id stored on the session', start)
  if (start < 0 || end < 0 || end <= start) throw new Error('chat link helpers not found in built client.js')
  const factory = new Function('document', 'window', 'fileView', 'console',
    `${text.slice(start, end)}\nreturn { parseChatRemoteHref, chatRemoteFileAddress, chatRemoteLinkLabel, chatRemoteLinkIconPaths, openChatRemoteLink, decorateChatRemoteLinks, installChatRemoteLinkBridge }`)
  return factory
}

function makeFakeLinkDom () {
  const listeners = new Map()
  function node (tag) {
    const attrs = new Map()
    return {
      tagName: String(tag).toUpperCase(),
      ownerDocument: null,
      children: [],
      textContent: '',
      parent: null,
      className: '',
      setAttribute (k, v) { attrs.set(String(k), String(v)) },
      getAttribute (k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null },
      appendChild (child) {
        this.children.push(child)
        child.parent = this
        if (child.nodeType === 3) this.textContent += child.data
        return child
      },
      matches (sel) { return sel === 'a[href^="ssh://"]' && this.tagName === 'A' && (this.getAttribute('href') ?? '').startsWith('ssh://') },
      closest (sel) {
        for (let cur = this; cur !== null && cur !== undefined; cur = cur.parent) {
          if (sel === 'button[data-sshwsp-remote-link]' && cur.tagName === 'BUTTON' && cur.getAttribute('data-sshwsp-remote-link') !== null) return cur
          if (sel.includes('.sshwsp-panel') && cur.className === 'sshwsp-panel') return cur
          if (sel.includes('pre') && cur.tagName === 'PRE') return cur
        }
        return null
      },
      querySelectorAll (sel) {
        const out = []
        const walk = (n) => {
          for (const c of n.children ?? []) {
            if (typeof c.matches === 'function' && c.matches(sel)) out.push(c)
            if (c.children !== undefined) walk(c)
          }
        }
        walk(this)
        return out
      },
      replaceWith (next) {
        if (this.parent === null) return
        const i = this.parent.children.indexOf(this)
        if (i !== -1) { this.parent.children[i] = next; next.parent = this.parent; this.parent = null }
      },
    }
  }
  const doc = {
    body: null,
    listeners,
    createElement: (tag) => node(tag),
    createElementNS: (_ns, tag) => node(tag),
    createTextNode: (text) => ({ nodeType: 3, data: String(text), textContent: String(text), children: [] }),
    addEventListener (type, fn) { const arr = listeners.get(type) ?? []; arr.push(fn); listeners.set(type, arr) },
    removeEventListener (type, fn) { listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn)) },
    querySelector: () => null,
  }
  doc.body = node('body')
  for (const created of [doc.body]) created.ownerDocument = doc
  return { doc, node, setOwner (n) { n.ownerDocument = doc; return n } }
}

{
  const factory = liftChatLinkHelpers()
  const h = factory(undefined, undefined, null, console)
  const { parseChatRemoteHref, chatRemoteFileAddress, chatRemoteLinkLabel, chatRemoteLinkIconPaths } = h
  check('plain ssh:// href parses to canonical path without line',
    JSON.stringify(parseChatRemoteHref('ssh://qiyk/home/qiyk/sw/test.333')) === JSON.stringify({ path: 'ssh://qiyk/home/qiyk/sw/test.333' }))
  check('#L12 fragment becomes a line jump',
    JSON.stringify(parseChatRemoteHref('ssh://box/home/me/a.ts#L12')) === JSON.stringify({ path: 'ssh://box/home/me/a.ts', line: 12 }))
  check('#L12-L20 range keeps start line and strips range',
    JSON.stringify(parseChatRemoteHref('ssh://box/home/me/a.ts#L12-L20')) === JSON.stringify({ path: 'ssh://box/home/me/a.ts', line: 12 }))
  check('trailing :7 suffix becomes a line jump',
    JSON.stringify(parseChatRemoteHref('ssh://box/home/me/a.ts:7')) === JSON.stringify({ path: 'ssh://box/home/me/a.ts', line: 7 }))
  check('percent-encoded UTF-8 path decodes back to original filename',
    parseChatRemoteHref('ssh://qiyk/home/%E6%8A%A5%E5%91%8A.md')?.path === 'ssh://qiyk/home/报告.md')
  check('non-ssh scheme is ignored', parseChatRemoteHref('https://example.com/a.md') === null && parseChatRemoteHref('file:///tmp/a') === null)
  check('missing alias or whitespace alias is refused',
    parseChatRemoteHref('ssh:///home/a.md') === null && parseChatRemoteHref('ssh://bad host/a.md') === null)
  check('non-positive line is refused and stray fragment ignored',
    parseChatRemoteHref('ssh://box/home/a.ts:0') === null && parseChatRemoteHref('ssh://box/a#section')?.path === 'ssh://box/a')
  check('decoded NUL or control byte in path is refused', parseChatRemoteHref('ssh://box/home/%00evil') === null)

  const address = chatRemoteFileAddress('s 1', 'ssh://test/home/a b.md')
  check('file address matches host dsh-resource://file/session/... shape',
    address === 'dsh-resource://file/session/s%201/ssh://test/home/a%20b.md', address)
  const parts = address.slice('dsh-resource://file/'.length).split('/')
  check('host parseFileAddress round-trip restores sessionId and exact ssh:// path',
    parts[0] === 'session' && decodeURIComponent(parts[1]) === 's 1' && parts.slice(2).map(decodeURIComponent).join('/') === 'ssh://test/home/a b.md')
  check('custom link text is kept as label', chatRemoteLinkLabel('ssh://b/a/test.333', '主配置') === '主配置')
  check('raw ssh:// link text shortens to basename', chatRemoteLinkLabel('ssh://b/a/test.333', 'ssh://b/a/test.333') === 'test.333')
  check('empty link text falls back to basename', chatRemoteLinkLabel('ssh://b/a/test.333', '  ') === 'test.333')
  check('code extension gets brackets icon while markdown gets page icon',
    chatRemoteLinkIconPaths('ssh://b/a/main.ts')[0].startsWith('M4.67') &&
      chatRemoteLinkIconPaths('ssh://b/a/README.md')[0].startsWith('M3.75'))
  const styles = clientPartSource(pluginRoot, 'client.styles.js')
  check('chat file-link pill CSS ships in client.styles.js',
    /\.sshwsp-chat-file-link \{[^}]*color: var\(--sshwsp-accent\)/u.test(styles) &&
      /\.sshwsp-chat-file-link-icon \{[^}]*margin-inline:/u.test(styles))

  const warnings = []
  const quietConsole = { warn: (...args) => warnings.push(args) }
  const fake = makeFakeLinkDom()
  const { doc, node } = fake
  const opened = []
  const openedTab = []
  let sessionKey = 'sess-1'
  const fakeCtx = {
    get (name) {
      if (name === 'uiSession') return { adapter: { current: { getSnapshot: () => (sessionKey === '' ? null : { key: sessionKey }) } } }
      if (name === 'sidebarRight') return { openResource: (...args) => opened.push(args) }
      return undefined
    },
  }
  let observerInstance = null
  class FakeObserver {
    constructor (cb) { this.cb = cb; this.disconnected = false; observerInstance = this }
    observe () {}
    disconnect () { this.disconnected = true }
  }
  const fakeWindow = { MutationObserver: FakeObserver }
  const bridge = factory(undefined, fakeWindow, { open: (...args) => { openedTab.push(args); return true } }, quietConsole)
  const dispose = bridge.installChatRemoteLinkBridge(fakeCtx, { document: doc, window: fakeWindow })

  const a1 = fake.setOwner(node('a'))
  a1.setAttribute('href', 'ssh://test/home/qiyk/test/test.333')
  a1.textContent = 'ssh://test/home/qiyk/test/test.333'
  doc.body.appendChild(a1)
  const a2 = fake.setOwner(node('a'))
  a2.setAttribute('href', 'ssh://qiyk/home/qiyk/sw/a.ts#L14')
  a2.textContent = 'a.ts'
  doc.body.appendChild(a2)
  const insidePanel = fake.setOwner(node('a'))
  insidePanel.setAttribute('href', 'ssh://box/home/x.md')
  insidePanel.className = 'sshwsp-panel'
  doc.body.appendChild(insidePanel)
  observerInstance.cb([])
  check('observer pass converts chat ssh:// anchors into file pill buttons',
    doc.body.children[0].tagName === 'BUTTON' && doc.body.children[1].tagName === 'BUTTON' &&
      doc.body.children[0].className === 'sshwsp-chat-file-link')
  check('plugin-chrome anchor is left untouched', doc.body.children[2].tagName === 'A')
  check('pill shortens raw URL text to filename and shows full path in title',
    doc.body.children[0].textContent === 'test.333' &&
      doc.body.children[0].getAttribute('title') === 'ssh://test/home/qiyk/test/test.333')

  let prevented = 0
  const firstButton = doc.body.children[0]
  for (const fn of doc.listeners.get('click') ?? []) fn({ target: firstButton, button: 0, preventDefault () { prevented += 1 }, stopPropagation () {} })
  check('clicking a pill prevents default and opens right-sidebar session resource',
    prevented === 1 && opened.length === 1 && opened[0][0] === 'dsh-resource://file/session/sess-1/ssh://test/home/qiyk/test/test.333')
  check('opening without line passes one argument like host openFile', opened[0].length === 1)
  for (const fn of doc.listeners.get('click') ?? []) fn({ target: doc.body.children[1], button: 0, preventDefault () {}, stopPropagation () {} })
  check('line-target pill passes { params: { line } } to openResource', opened[1]?.[1]?.params?.line === 14)
  for (const fn of doc.listeners.get('click') ?? []) fn({ target: doc.body.children[1], button: 1, preventDefault () {}, stopPropagation () {} })
  check('non-left click does not open a duplicate preview', opened.length === 2)

  sessionKey = ''
  const ownerEl = fake.setOwner(node('div'))
  ownerEl.setAttribute('data-sidebar-right-session', 'sess-dom')
  const docWithOwner = Object.assign(Object.create(Object.getPrototypeOf(doc)), doc, { querySelector: (sel) => sel === '[data-sidebar-right-session]' ? ownerEl : null })
  bridge.openChatRemoteLink(fakeCtx, { path: 'ssh://box/home/y.md' }, { doc: docWithOwner })
  check('session id falls back to DOM sidebar session attribute when uiSession is absent',
    opened.length === 3 && opened[2][0].includes('/session/sess-dom/'))
  sessionKey = 'sess-2'
  const noSidebarCtx = { get: (name) => name === 'uiSession' ? { adapter: { current: { getSnapshot: () => ({ key: sessionKey }) } } } : undefined }
  bridge.openChatRemoteLink(noSidebarCtx, { path: 'ssh://box/home/fallback.md' }, { doc, fallbackOpen: (s, p) => { openedTab.push([s, p]); return true } })
  check('missing sidebarRight falls back to plugin file tab open', openedTab.some(([s, p]) => s === 'sess-2' && p === 'ssh://box/home/fallback.md'))
  dispose()
  check('disposer disconnects observer and removes click listener',
    observerInstance.disconnected === true && (doc.listeners.get('click') ?? []).length === 0)
  check('no unexpected warnings on happy-path opens', warnings.length === 0, JSON.stringify(warnings))
}

console.log(`\n=== file preview smoke: ${passed} passed, ${failures.length} failed ===\n`)
if (failures.length > 0) {
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
