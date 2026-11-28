/**
 * The host allowlist: parsing, matching, and where it sits in the precedence.
 *
 * This is the half of the confirmation policy that decides "this one may run
 * without asking". It is deliberately literal — no globbing, no shell
 * expansion, no interpretation of `$(…)` — because a rule that guessed would be
 * a rule nobody can read off the panel. The assertions below pin the literalism
 * as a feature: every "does not match" case is one where guessing would have
 * been dangerous.
 *
 * Run: node tests/command-allowlist-smoke.mjs
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

import {
  INTERPRETERS,
  matchAllowlist,
  normalizeAllowlist,
  parseAllowRule,
  PREFIX_COMMANDS,
  stripPrefixes,
  tokenizeCommand,
} from '../lib/core/command-policy.js'
import { HostConfigStore, commandPoliciesOf } from '../lib/hosts/store.js'
import { needsConfirmation, normalizePolicy, rememberRuleForSession, rememberedRule, forgetSessionRules, rememberedSessionCount } from '../lib/surface/tools.js'

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== command allowlist smoke ===\n')

// ---------------------------------------------------------------------------
// 1. The tokenizer splits segments the way a shell does, and refuses the rest
// ---------------------------------------------------------------------------
console.log('[1] tokenizing')
{
  const simple = tokenizeCommand('git status')
  check('one plain segment', simple.ok === true && simple.segments.length === 1, JSON.stringify(simple))
  check('argv keeps the words', simple.ok === true && simple.segments[0].join(' ') === 'git status')

  const chained = tokenizeCommand('git status && ls -la; echo hi|wc -l')
  check('&&, ; and | split into segments', chained.ok === true && chained.segments.length === 4,
    chained.ok === true ? JSON.stringify(chained.segments) : chained.reason)

  const quoted = tokenizeCommand('git commit -m "a message with ; and &&"')
  check('a quoted separator does not split', quoted.ok === true && quoted.segments.length === 1,
    quoted.ok === true ? JSON.stringify(quoted.segments) : quoted.reason)
  check('and the quoted text stays one word', quoted.ok === true && quoted.segments[0].includes('a message with ; and &&'))

  check('a trailing ampersand splits', tokenizeCommand('sleep 1 & ls').ok === true &&
    tokenizeCommand('sleep 1 & ls').segments.length === 2)

  const substitutions = ['echo $(whoami)', 'echo `id`', 'cat < file', 'ls > out']
  for (const text of substitutions) {
    const result = tokenizeCommand(text)
    check(`"${text}" is unparseable, never guessed`, result.ok === false, JSON.stringify(result))
  }
  check('an unbalanced quote is unparseable', tokenizeCommand('echo "oops').ok === false)
  check('a trailing backslash is unparseable', tokenizeCommand('echo done \\').ok === false)
  check('an empty command is unparseable', tokenizeCommand('   ').ok === false)
}

// ---------------------------------------------------------------------------
// 2. Rules are two words at most, and never a way around the gate
// ---------------------------------------------------------------------------
console.log('[2] parsing rules')
{
  const plain = parseAllowRule('git')
  check('a bare program parses', plain.ok === true && plain.rule.program === 'git' && plain.rule.subcommand === undefined)
  const pair = parseAllowRule('git status')
  check('program + subcommand parses', pair.ok === true && pair.rule.program === 'git' && pair.rule.subcommand === 'status')
  check('case is normalized', parseAllowRule('Git STATUS').key === 'git status')
  check('extra words are refused', parseAllowRule('git status -s').ok === false)
  check('a path is refused', parseAllowRule('/usr/bin/git').ok === false)
  check('shell syntax is refused', parseAllowRule('git;rm').ok === false)
  check('an empty rule is refused', parseAllowRule('   ').ok === false)
  check('a non-string is refused', parseAllowRule(42).ok === false)

  for (const name of ['sh', 'bash', 'python3', 'node', 'env', 'xargs']) {
    check(`"${name}" cannot be allowlisted`, parseAllowRule(name).ok === false)
  }
  check('the interpreter set covers powershell', INTERPRETERS.has('powershell') && INTERPRETERS.has('pwsh'))
  check('the wrapper set covers the usual prefixes', [...PREFIX_COMMANDS].every(name => ['env', 'nice', 'time', 'nohup'].includes(name)))
}

// ---------------------------------------------------------------------------
// 3. Normalizing keeps the good rules and reports the rest
// ---------------------------------------------------------------------------
console.log('[3] normalizing a stored list')
{
  const normalized = normalizeAllowlist(['git status', 'git status', 'sh', 'make'])
  check('duplicates collapse', normalized.rules.length === 2, JSON.stringify(normalized.rules.map(rule => rule.key)))
  check('the bad rule is reported, not silently dropped', normalized.rejected.length === 1 &&
    normalized.rejected[0].entry === 'sh' && /another command/u.test(normalized.rejected[0].reason))
  check('an absent list is empty and valid', normalizeAllowlist(undefined).rules.length === 0)
}

// ---------------------------------------------------------------------------
// 4. Matching: every segment must hit, and prefixes come off first
// ---------------------------------------------------------------------------
console.log('[4] matching')
{
  const rules = normalizeAllowlist(['git status', 'ls']).rules

  check('an exact hit allows', matchAllowlist('git status', rules).allow === true)
  check('the hit names its rule', matchAllowlist('git status', rules).rule === 'git status')
  check('a different subcommand misses', matchAllowlist('git push', rules).allow === false)
  check('a bare program rule matches any subcommand', matchAllowlist('ls -la /tmp', normalizeAllowlist(['ls']).rules).allow === true)

  const chained = matchAllowlist('git status; rm -rf /tmp/x', rules)
  check('a chain with one unknown segment misses', chained.allow === false && chained.reason === 'no-match',
    JSON.stringify(chained))
  check('and the miss names the segment', chained.unknownSegment === 'rm -rf /tmp/x', String(chained.unknownSegment))

  const interpreter = matchAllowlist('sh -c "git status"', rules)
  check('an interpreter is never matched', interpreter.allow === false && interpreter.reason === 'interpreter',
    JSON.stringify(interpreter))

  check('a program with a path never matches', matchAllowlist('/usr/bin/git status', rules).allow === false)
  check('unparseable text is not matched', matchAllowlist('echo $(id)', rules).reason === 'unparseable')

  const prefixed = matchAllowlist('env FOO=1 nice -n 5 nohup git status', rules)
  check('wrappers are stripped before matching', prefixed.allow === true, JSON.stringify(prefixed))
  const nohupOnly = matchAllowlist('nohup ls -la', rules)
  check('a single wrapper is stripped too', nohupOnly.allow === true, JSON.stringify(nohupOnly))

  check('quoted arguments do not confuse the match', matchAllowlist('git commit -m "no;chain"', normalizeAllowlist(['git commit']).rules).allow === true)
  check('an empty allowlist allows nothing', matchAllowlist('ls', []).allow === false)
  check('case-insensitive program match', matchAllowlist('LS -la', rules).allow === true)
}

// ---------------------------------------------------------------------------
// 5. Precedence: the allowlist wins, a miss in allowlist mode still confirms
// ---------------------------------------------------------------------------
console.log('[5] precedence')
{
  const rules = normalizeAllowlist(['git status']).rules
  const base = normalizePolicy({ mode: 'rules', rules: ['destructive'] })

  const hitInRules = needsConfirmation('git status', { ...base, allow: rules })
  check('an allowlist hit outranks the rule sets', hitInRules.confirm === false && hitInRules.policy === 'allowlist',
    JSON.stringify(hitInRules))

  const hitInAll = needsConfirmation('git status', { mode: 'all', rules: base.rules, allow: rules })
  check('an allowlist hit outranks mode all', hitInAll.confirm === false && hitInAll.policy === 'allowlist',
    JSON.stringify(hitInAll))

  const missInAllowlist = needsConfirmation('git push', { mode: 'allowlist', rules: base.rules, allow: rules })
  check('a miss in allowlist mode confirms', missInAllowlist.confirm === true && missInAllowlist.policy === 'allowlist',
    JSON.stringify(missInAllowlist))

  const destructiveMiss = needsConfirmation('rm -rf /tmp/x', { mode: 'allowlist', rules: base.rules, allow: rules })
  check('the matching rule is still named when it applies', destructiveMiss.rule === 'destructive',
    JSON.stringify(destructiveMiss))

  const withRules = needsConfirmation('rm -rf /tmp/x', { ...base, allow: rules })
  check('without a hit the rules still decide', withRules.confirm === true && withRules.rule === 'destructive')

  const off = needsConfirmation('rm -rf /tmp/x', { mode: 'off', rules: base.rules, allow: rules })
  check('off never confirms', off.confirm === false)

  check('allowlist is a real mode', normalizePolicy({ mode: 'allowlist' }).mode === 'allowlist')
  check('allowlist with no usable rules falls back to off', normalizePolicy({ mode: 'allowlist', rules: ['nope'] }).mode === 'off')

  const confirm = needsConfirmation('git status', { mode: 'rules', rules: base.rules, allow: [] })
  check('an empty allowlist leaves mode rules alone', confirm.confirm === false)
}

// ---------------------------------------------------------------------------
// 6. The stored section: shape, write semantics, and deletion
// ---------------------------------------------------------------------------
console.log('[6] the host document section')
{
  check('an absent section is empty', Object.keys(commandPoliciesOf({})).length === 0)
  const parsed = commandPoliciesOf({
    commandPolicy: {
      web: { allow: ['git status', 42, 'ls'], mode: 'allowlist' },
      broken: 'nope',
      empty: { allow: [] },
      odd: { allow: ['ls'], mode: 'sometimes' },
    },
  })
  check('a good entry is read', parsed.web.allow.length === 2 && parsed.web.mode === 'allowlist',
    JSON.stringify(parsed.web))
  check('a non-object entry is dropped', parsed.broken === undefined)
  check('an empty entry is dropped', parsed.empty === undefined)
  check('an unknown mode is not repeated', parsed.odd.mode === undefined && parsed.odd.allow.length === 1)

  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-command-policy-'))
  try {
    const file = path.join(dir, 'dsh-ssh.json')
    const store = new HostConfigStore(file)
    store.save([{ alias: 'web', host: '10.0.0.1', user: 'dev' }])
    check('a fresh host has an empty allowlist', store.commandPolicy('web').allow.length === 0)

    const saved = store.setCommandPolicy('web', { allow: ['git status'], mode: 'allowlist' })
    check('a save returns the stored entry', saved.allow[0] === 'git status' && saved.mode === 'allowlist',
      JSON.stringify(saved))
    check('and it reads back', store.commandPolicy('web').allow[0] === 'git status')

    store.setCommandPolicy('web', { mode: 'rules' })
    const partial = store.commandPolicy('web')
    check('a partial save keeps the list', partial.allow[0] === 'git status' && partial.mode === 'rules',
      JSON.stringify(partial))

    store.setCommandPolicy('web', { allow: [] })
    const afterClear = store.commandPolicy('web')
    check('clearing the list keeps the mode', afterClear.allow.length === 0 && afterClear.mode === 'rules',
      JSON.stringify(afterClear))

    store.setCommandPolicy('web', { mode: null, allow: [] })
    check('clearing the mode too removes the entry', store.commandPolicy('web').mode === undefined)

    store.setCommandPolicy('web', { allow: ['make'] })
    store.delete('web')
    check('deleting the host removes its rules', store.commandPolicy('web').allow.length === 0)
    check('and the section no longer names it', commandPoliciesOf(store.load?.() ?? {})['web'] === undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 7. "Don't ask again in this session" is session-scoped and forgettable
// ---------------------------------------------------------------------------
console.log('[7] session memory')
{
  const before = rememberedSessionCount()
  check('nothing is remembered to begin with', rememberedRule('s1', 'destructive') === false)
  check('remembering needs a session', rememberRuleForSession('', 'destructive') === false)
  check('remembering a rule works', rememberRuleForSession('s1', 'destructive') === true)
  check('and applies to that session only', rememberedRule('s1', 'destructive') === true &&
    rememberedRule('s2', 'destructive') === false)
  check('rules are remembered separately', rememberedRule('s1', 'all') === false)
  check('forgetting a session drops its rules', forgetSessionRules('s1') === true && rememberedRule('s1', 'destructive') === false)
  check('forgetting is idempotent', forgetSessionRules('s1') === false)
  check('the count went back to what it was', rememberedSessionCount() === before, String(rememberedSessionCount()))
}

/**
 * A response double carrying the status and body a handler wrote.
 *
 * The routes write through `writeJson`, which sets headers and ends the
 * response; the double records what a browser would have received.
 */
function fakeRes () {
  const state = { status: undefined, body: '', headersSent: false }
  const res = {
    get headersSent () { return state.headersSent },
    writeHead (status) { state.status = status; state.headersSent = true; return res },
    write (chunk) { state.body += String(chunk); return true },
    end (chunk) { if (chunk !== undefined) state.body += String(chunk); return res },
    on () {},
  }
  return { res, state, json: () => { try { return JSON.parse(state.body) } catch { return undefined } } }
}

/** A request double that delivers a JSON body the way `readJsonBody` reads it. */
function fakeReq (body) {
  const handlers = new Map()
  return {
    method: 'POST',
    url: ROUTES.commandPolicy,
    headers: { host: 'localhost:4074', 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1', localPort: 4074 },
    on (event, handler) {
      handlers.set(event, handler)
      if (body !== undefined && event === 'end') {
        setImmediate(() => {
          const dataHandler = handlers.get('data')
          if (dataHandler !== undefined) dataHandler(Buffer.from(JSON.stringify(body)))
          handler()
        })
      }
    },
  }
}

const { hostRoutes } = await import(pathToFileURL(path.join(pluginRoot, 'lib/routes/hosts.js')).href)
const { ROUTES } = await import(pathToFileURL(path.join(pluginRoot, 'lib/routes/routes.js')).href)

// ---------------------------------------------------------------------------
// 8. The route: validation, the store write, and unknown hosts
// ---------------------------------------------------------------------------
console.log('[8] the route')
{
  const makeStore = () => {
    const policy = new Map()
    return {
      load: () => [{ alias: 'web' }],
      commandPolicy: alias => policy.get(alias) ?? { allow: [] },
      setCommandPolicy (alias, patch) {
        const prior = policy.get(alias) ?? { allow: [] }
        const next = { ...prior, ...patch }
        if (next.allow.length === 0 && next.mode === undefined) policy.delete(alias)
        else policy.set(alias, next)
        return next
      },
    }
  }
  const routeTable = (store) => hostRoutes({
    engine: { store: { entryStore: store, sshConfigAliases: () => [] } },
    guard: () => true,
  }).find(route => route.path === ROUTES.commandPolicy)

  check('the route has its own path', ROUTES.commandPolicy === '/api/dsh-ssh-workspace/hosts/command-policy',
    String(ROUTES.commandPolicy))

  {
    const store = makeStore()
    const { res, state, json } = fakeRes()
    await routeTable(store).handler(fakeReq({ alias: 'web', allow: ['git status'], mode: 'allowlist' }), res)
    check('a save answers 200', state.status === 200, String(state.status))
    check('...and echoes the stored entry', json()?.commandPolicy?.allow?.[0] === 'git status', state.body)
    check('...which the store now holds', store.commandPolicy('web').mode === 'allowlist')
  }
  {
    const { res, state, json } = fakeRes()
    await routeTable(makeStore()).handler(fakeReq({ alias: 'web', allow: ['sh'] }), res)
    check('an unusable rule answers 400', state.status === 400, String(state.status))
    check('...and names the rule', /"sh"/u.test(state.body) && json()?.rejected?.length === 1, state.body)
  }
  {
    const { res, state } = fakeRes()
    await routeTable(makeStore()).handler(fakeReq({ alias: 'web', allow: [], mode: 'sometimes' }), res)
    check('an unknown mode answers 400', state.status === 400, String(state.status))
  }
  {
    const { res, state } = fakeRes()
    await routeTable(makeStore()).handler(fakeReq({ allow: ['ls'] }), res)
    check('a missing alias answers 400', state.status === 400, String(state.status))
  }
  {
    const { res, state } = fakeRes()
    await routeTable(makeStore()).handler(fakeReq({ alias: 'ghost', allow: ['ls'] }), res)
    check('an unknown host answers 404', state.status === 404, String(state.status))
  }
}

console.log(`\n=== ${passed} passed, ${failures} failed ===\n`)
process.exitCode = failures === 0 ? 0 : 1
