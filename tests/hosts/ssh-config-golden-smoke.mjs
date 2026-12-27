/**
 * Golden comparison against the system `ssh -G`.
 *
 * `ssh -G -F <fixture> <alias>` is the fact-checker: it asks the REAL OpenSSH
 * resolver what it would do with a fixture, and the plugin's `HostStore.resolve`
 * must agree on the fields this plugin declares supported (`hostname`, `user`,
 * `port`, `identityfile`, `forwardagent`, `compression`, `proxyjump`). The
 * system `ssh` binary is test-only infrastructure — it never enters a
 * production path (FF/33, if it ever happens, is a separate decision).
 *
 * What is NOT compared, and why (each has its own assertion or lives in
 * docs/hosts.md):
 *  - identity keywords from wildcard `Host *` blocks and `Match` bodies: the
 *    plugin deliberately adopts identity only from the top section and a
 *    literal `Host <alias>` block (docs/hosts.md §三). OpenSSH merges every
 *    matching block first-obtained-wins. Where the fixture makes the two
 *    answers differ, the difference is ASSERTED as intentional, not hidden.
 *  - `Match exec` — refused by the plugin, and letting `ssh -G` evaluate it
 *    would run a local command, which is exactly what the plugin refuses to do.
 *  - `Include` cycles — OpenSSH rejects the whole file; the plugin records a
 *    `cycle` problem and reads the rest. Both behaviours asserted here.
 *  - relative `Include` paths — OpenSSH resolves them against `~/.ssh`
 *    (observed on Windows OpenSSH 9.5p2), the plugin against the config file's
 *    directory. They coincide for the real `~/.ssh/config`; fixtures use
 *    absolute paths so the comparison does not depend on the platform answer.
 *
 * `ssh` missing is a SKIP with the reason printed — never a fake pass.
 *
 * Run: node tests/hosts/ssh-config-golden-smoke.mjs
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path, { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const { HostStore } = await import(pathToFileURL(path.join(pluginRoot, 'src/hosts/hosts.js')).href)
const { readConfigWithIncludes, parseJumpChain } = await import(pathToFileURL(path.join(pluginRoot, 'src/hosts/hosts.js')).href)

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

// ---------------------------------------------------------------------------
// ssh availability: a missing binary is a SKIP with a reason, not a pass.
// ---------------------------------------------------------------------------
const probe = spawnSync('ssh', ['-V'], { encoding: 'utf8', timeout: 15000 })
if (probe.error !== undefined && probe.error !== null) {
  console.log(`  SKIP  system ssh is not available (${probe.error.message}); the golden comparison needs a real OpenSSH resolver`)
  console.log(`\n=== 0 passed, 0 failed ===`)
  process.exit(0)
}
if (probe.status !== 0) {
  console.log(`  SKIP  system ssh exited ${probe.status} on -V (${(probe.stderr ?? '').trim()}); not trusting it as the golden resolver`)
  console.log(`\n=== 0 passed, 0 failed ===`)
  process.exit(0)
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const dir = mkdtempSync(path.join(tmpdir(), 'dsh-golden-'))
const written = []
/** Write a fixture file and remember it (with its content) for cleanup and
 * the hygiene checks at the bottom. */
function fixture (name, text) {
  const file = join(dir, name)
  writeFileSync(file, text, 'utf8')
  written.push({ file, text })
  return file
}
/** Absolute path with forward slashes: the Windows OpenSSH config parser and
 * the POSIX one both accept this spelling; backslashes would be fragile. */
function slash (file) {
  return file.replace(/\\/gu, '/')
}

/** One `ssh -G` invocation, parsed into lowercase key -> value[]. */
function runSsh (configPath, alias) {
  const result = spawnSync('ssh', ['-G', '-F', slash(configPath), alias], {
    encoding: 'utf8',
    timeout: 20000,
    maxBuffer: 4 * 1024 * 1024,
  })
  if (result.status !== 0) {
    return { ok: false, error: `exit ${result.status}: ${(result.stderr ?? '').trim().split(/\r?\n/u).slice(-2).join(' | ')}` }
  }
  const props = {}
  for (const line of (result.stdout ?? '').split(/\r?\n/u)) {
    const match = /^([a-z0-9]+) (.+)$/u.exec(line.trim())
    if (match === null) continue
    ;(props[match[1]] ??= []).push(match[2])
  }
  return { ok: true, props }
}

/** A HostStore over the fixture, with the editable store stubbed out — the
 * golden comparison is about the ~/.ssh/config half of the resolver. */
function pluginFor (configPath) {
  const store = new HostStore(configPath)
  store.entryStore = {
    load: () => [],
    find: () => undefined,
    secretFor: () => undefined,
    knownHostKey: () => undefined,
    rememberHostKey: () => {},
    forgetHostKey: () => false,
    enableWorkspace: () => {},
    disableWorkspace: () => {},
    sshConfigAliases: () => [],
  }
  return store
}

/** Normalize a path for comparison: `~` expanded, separators unified, and case
 * folded only where the filesystem itself is case-insensitive. Absolute POSIX
 * spellings (`/tmp/…`) are kept as written — resolving them against the process
 * cwd would invent a Windows drive. */
function normPath (value) {
  let text = String(value ?? '')
  if (text === '~') text = homedir()
  else if (text.startsWith('~/') || text.startsWith('~\\')) text = join(homedir(), text.slice(2))
  const unified = String(text).replace(/\\/gu, '/')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

/** The plugin's parsed chain, re-rendered as `[user@]host[:port]` tokens. */
function pluginJumpTokens (jump) {
  if (jump?.kind !== 'chain') return []
  return jump.hops.map(hop => `${hop.user === undefined ? '' : `${hop.user}@`}${hop.host}${hop.port === undefined ? '' : `:${hop.port}`}`)
}

/** `ssh -G` prints the jump chain back as written — but brackets any host
 * carrying a port (`admin@[192.0.2.25]:2203`) and omits the key entirely for
 * `ProxyJump none`. Both are normalized here. */
function sshJumpTokens (values) {
  const text = (values ?? []).join(',').trim()
  if (text === '' || text.toLowerCase() === 'none') return []
  return text.replace(/[[\]]/gu, '').split(',').map(token => token.trim()).filter(Boolean)
}

/** Adapters producing comparable strings for each supported field. */
const FIELD_ADAPTERS = {
  alias: (resolved) => [resolved.alias, 'host'],
  hostname: (resolved) => [resolved.host, 'hostname'],
  port: (resolved) => [String(resolved.port), 'port'],
  user: (resolved) => [resolved.user, 'user'],
  forwardagent: (resolved) => [resolved.agentForward === true ? 'yes' : 'no', 'forwardagent'],
  compression: (resolved) => [resolved.compress === true ? 'yes' : 'no', 'compression'],
  proxyjump: (resolved) => [pluginJumpTokens(resolved.jump).join(','), 'proxyjump', sshJumpTokens],
  identityfile: (resolved) => [resolved.auth?.kind === 'key' ? normPath(resolved.auth.keyPath) : undefined, 'identityfile', (values) => [normPath(values[0])]],
}

/**
 * Compare the declared fields of one alias between `ssh -G` and the plugin.
 *
 * Booleans are compared semantically: the plugin's `false` default and
 * OpenSSH's explicit `no` are the same answer (the plugin returns `false`,
 * never `undefined`, for unset `ForwardAgent` / `Compression` — OpenSSH's
 * `-G` default for both is `no`). `identityfile` is skipped when the plugin
 * resolved to agent auth: OpenSSH then lists its DEFAULT key set (`id_rsa`,
 * `id_ecdsa`, …), which the plugin intentionally does not adopt — it uses the
 * ssh2 agent instead. That skip is reported, not silent.
 */
function goldenCompare (label, configPath, alias, fields) {
  const ssh = runSsh(configPath, alias)
  if (!ssh.ok) {
    check(`${label}: ssh -G ${alias} ran`, false, ssh.error)
    return
  }
  check(`${label}: ssh -G ${alias} ran`, true)
  let resolved
  try {
    resolved = pluginFor(configPath).resolve(alias)
  } catch (error) {
    check(`${label}: plugin resolves ${alias}`, false, error instanceof Error ? error.message : String(error))
    return
  }
  check(`${label}: plugin resolves ${alias}`, true)
  for (const field of fields) {
    const adapter = FIELD_ADAPTERS[field]
    const [pluginValue, sshKey, sshTransform] = adapter(resolved)
    if (field === 'identityfile' && pluginValue === undefined) {
      console.log(`  NOTE  ${label}: ${alias} identityfile not compared — plugin uses agent auth; ssh -G lists OpenSSH's default key set (intentional, docs/hosts.md)`)
      continue
    }
    const rawSsh = ssh.props[sshKey]?.[0]
    const sshValue = sshTransform === undefined ? rawSsh : sshTransform([rawSsh]).join(',')
    check(`${label}: ${alias} ${field} matches ssh -G`,
      pluginValue === sshValue,
      JSON.stringify({ plugin: pluginValue, ssh: sshValue }))
  }
}

try {
  // -----------------------------------------------------------------------
  console.log('\n=== ssh-config golden smoke (against system ssh -G) ===\n')

  // -----------------------------------------------------------------------
  console.log('[1] top global section, first-obtained across top -> exact, defaults')
  {
    // The top section (before the first Host) is OpenSSH's global defaults and
    // the plugin adopts it for identity. `basic` re-declares Port / User /
    // Compression / ForwardAgent AFTER the top section: OpenSSH keeps the
    // FIRST value (the top one), and the plugin's first-wins walk over
    // `top -> exact` must agree — a later exact block does not override.
    const config = fixture('golden-basic.conf', [
      'Port 2222',
      'User guser',
      'Compression yes',
      'ForwardAgent yes',
      '',
      'Host basic',
      '  HostName 192.0.2.10',
      '  Port 2201',
      '  User buser',
      '  IdentityFile /tmp/dsh-golden-fake-a',
      '  Compression no',
      '  ForwardAgent no',
      '',
      'Host defaults',
      '',
    ].join('\n'))
    goldenCompare('top+first-obtained', config, 'basic', ['alias', 'hostname', 'port', 'user', 'compression', 'forwardagent', 'identityfile'])
    goldenCompare('top+defaults', config, 'defaults', ['alias', 'hostname', 'port', 'user', 'compression', 'forwardagent'])
    // Explicit pin of the first-obtained outcome the comparison above rests on:
    // the exact block's values exist but must not have won.
    const resolved = pluginFor(config).resolve('basic')
    check('the exact block did not override the top section (port)', resolved.port === 2222, String(resolved.port))
    check('...nor for compression', resolved.compress === true, String(resolved.compress))
  }

  // -----------------------------------------------------------------------
  console.log('\n[2] IdentityFile: accumulation, first key adopted, `~` expansion')
  {
    // OpenSSH ACCUMULATES IdentityFile lines (the plugin takes the first — the
    // descriptor carries one keyPath, and OpenSSH tries keys in order, so the
    // first entry is the one both would try first). `~` stays literal in
    // `ssh -G` output (expansion happens at connect time); the plugin expands
    // it at resolve time, so the comparison normalizes both sides.
    const config = fixture('golden-identity.conf', [
      'Host keys',
      '  HostName 192.0.2.11',
      '  IdentityFile /tmp/dsh-golden-fake-a',
      '  IdentityFile /tmp/dsh-golden-fake-b',
      '  IdentityFile ~/dsh-golden-fake-c',
      '',
      'Host tilde',
      '  HostName 192.0.2.12',
      '  IdentityFile ~/dsh-golden-fake-c',
      '',
      'Host comp-off',
      '  HostName 192.0.2.13',
      '  Compression no',
      '  ForwardAgent no',
      '',
    ].join('\n'))
    const ssh = runSsh(config, 'keys')
    check('ssh -G accumulates all three identityfile lines', ssh.ok && (ssh.props.identityfile?.length ?? 0) === 3,
      JSON.stringify(ssh.ok ? ssh.props.identityfile : ssh.error))
    goldenCompare('identityfile', config, 'keys', ['hostname', 'identityfile'])
    goldenCompare('identityfile-tilde', config, 'tilde', ['hostname', 'identityfile'])
    goldenCompare('booleans-off', config, 'comp-off', ['hostname', 'compression', 'forwardagent'])
    // The comparison above normalizes both sides (it must, to compare against
    // `ssh -G`, which keeps `~` literal); normalization would also mask a
    // plugin that STOPS expanding `~`. Pin the raw contract here: the
    // descriptor's keyPath is the expanded absolute path, never a literal `~`.
    const tildeResolved = pluginFor(config).resolve('tilde')
    check('the raw keyPath is expanded, not a literal `~` spelling',
      typeof tildeResolved.auth?.keyPath === 'string' && !tildeResolved.auth.keyPath.startsWith('~') && path.isAbsolute(tildeResolved.auth.keyPath),
      String(tildeResolved.auth?.keyPath))
  }

  // -----------------------------------------------------------------------
  console.log('\n[3] Include at directive position; duplicate blocks; wildcard-vs-exact (intentional)')
  {
    // inc-b (`Host *` + ProxyJump) is included at the TOP, inc-a between the
    // two `Host dup` blocks and before `Host inc-host`: first-obtained must
    // pick the included files' values at their positions. An implementation
    // that appends includes at the end would invert all of it.
    //
    // The `Host *` include deliberately comes FIRST, not last: Windows
    // OpenSSH 9.5p2 (observed here) does not apply an included catch-all at
    // the file end to aliases no earlier block matches — a resolver quirk of
    // that build, not a plugin difference, and a position the fixture must
    // not depend on.
    const incA = fixture('gold-inc-a.conf', [
      'Host dup',
      '  Port 2801',
      '',
      'Host inc-host',
      '  Port 2801',
      '',
    ].join('\n'))
    const incB = fixture('gold-inc-b.conf', [
      'Host *',
      '  ProxyJump hub-ord',
      '',
    ].join('\n'))
    const config = fixture('golden-order.conf', [
      `Include ${slash(incB)}`,
      '',
      `Include ${slash(incA)}`,
      '',
      'Host dup',
      '  Port 2802',
      '  User duser',
      '',
      'Host dup',
      '  Port 2803',
      '',
      'Host w*.conf',
      '  HostName 192.0.2.15',
      '  User wuser',
      '',
      'Host w1.conf',
      '  HostName 192.0.2.14',
      '',
      'Host inc-host',
      '  Port 2804',
      '',
    ].join('\n'))
    goldenCompare('include-position', config, 'dup', ['port', 'user', 'proxyjump'])
    goldenCompare('include-position', config, 'inc-host', ['port', 'proxyjump', 'compression'])
    // Intentional subset: OpenSSH lets the EARLIER wildcard provide identity
    // (first-obtained); the plugin takes identity from the literal block only
    // and reports the wildcard's keywords through the audit. Assert BOTH
    // answers so the divergence is a pinned fact, not an accident.
    const sshW1 = runSsh(config, 'w1.conf')
    check('ssh -G gives w1.conf the wildcard hostname (first-obtained)', sshW1.ok && sshW1.props.hostname?.[0] === '192.0.2.15',
      JSON.stringify(sshW1.ok ? sshW1.props.hostname : sshW1.error))
    const pluginW1 = pluginFor(config).resolve('w1.conf')
    check('the plugin gives w1.conf the exact-block hostname (intentional subset)', pluginW1.host === '192.0.2.14', pluginW1.host)
    check('...and the plugin answer differs from ssh -G by design', pluginW1.host !== sshW1.props.hostname?.[0])
  }

  // -----------------------------------------------------------------------
  console.log('\n[4] Match: proxyjump compared; identity keywords asserted as intentional')
  {
    // `Match host` / `Match originalhost` / `Match all` / negation inside a
    // comma list are all evaluated for SELECTION — the proxy transport from a
    // selecting Match block must agree with ssh -G. Identity keywords in Match
    // bodies are deliberately not adopted (a Match body is never an exact
    // declaration; docs/hosts.md §三) — those divergences are asserted below.
    const config = fixture('golden-match.conf', [
      'Match host m1.match',
      '  Port 2701',
      '  ProxyJump hub-m',
      '',
      'Host m1.match',
      '  HostName 192.0.2.16',
      '  Port 2702',
      '',
      'Match all',
      '  Compression yes',
      '',
      'Host m2.match',
      '  HostName 192.0.2.17',
      '',
      'Match host neg1.match,!neg2.match',
      '  ForwardAgent yes',
      '  ProxyJump hub-n',
      '',
      'Match originalhost m3.match',
      '  Port 2703',
      '',
      'Host neg1.match',
      '  HostName 192.0.2.18',
      '',
      'Host neg2.match',
      '  HostName 192.0.2.19',
      '',
      'Host m3.match',
      '  HostName 192.0.2.20',
      '',
    ].join('\n'))
    goldenCompare('match-host-proxyjump', config, 'm1.match', ['proxyjump'])
    goldenCompare('match-negation-proxyjump', config, 'neg1.match', ['proxyjump'])
    goldenCompare('match-negation-excluded', config, 'neg2.match', ['proxyjump'])
    // Intentional: OpenSSH applies Match-body identity (Port 2701 / 2703,
    // Compression yes, ForwardAgent yes); the plugin keeps the exact block's
    // answer or the default. Pinned here so the subset stays a decision.
    const m1 = pluginFor(config).resolve('m1.match')
    check('Match-body Port is not adopted (intentional subset)', m1.port === 2702, String(m1.port))
    const m2 = pluginFor(config).resolve('m2.match')
    check('`Match all` Compression is not adopted (intentional subset)', m2.compress === false, String(m2.compress))
    const m3 = pluginFor(config).resolve('m3.match')
    check('Match originalhost Port is not adopted (intentional subset)', m3.port === 22, String(m3.port))
    const neg1 = pluginFor(config).resolve('neg1.match')
    check('Match-body ForwardAgent is not adopted (intentional subset)', neg1.agentForward === false, String(neg1.agentForward))
    // A host defined ONLY by a Match block: no literal Host block, so the
    // plugin has no identity source and refuses it; ssh -G resolves it.
    const onlyMatch = fixture('golden-match-only.conf', [
      'Match host matchonly',
      '  HostName 192.0.2.34',
      '  Port 2704',
      '',
    ].join('\n'))
    const sshOnly = runSsh(onlyMatch, 'matchonly')
    check('ssh -G resolves a Match-only host', sshOnly.ok && sshOnly.props.hostname?.[0] === '192.0.2.34',
      JSON.stringify(sshOnly.ok ? sshOnly.props.hostname : sshOnly.error))
    let matchOnlyError
    try {
      pluginFor(onlyMatch).resolve('matchonly')
    } catch (error) {
      matchOnlyError = error instanceof Error ? error.message : String(error)
    }
    check('the plugin refuses a Match-only host (intentional: no literal block)', typeof matchOnlyError === 'string' && matchOnlyError.includes('unknown SSH host'),
      JSON.stringify(matchOnlyError))
  }

  // -----------------------------------------------------------------------
  console.log('\n[5] ProxyJump: forms, none, in-block first-wins, cancel idiom, refusal guards')
  {
    const config = fixture('golden-jump.conf', [
      'Host hub1',
      '  HostName 192.0.2.21',
      '',
      'Host hub2',
      '  HostName 192.0.2.22',
      '',
      'Host pj-single',
      '  HostName 192.0.2.23',
      '  ProxyJump hub1',
      '',
      'Host pj-user',
      '  HostName 192.0.2.24',
      '  ProxyJump admin@192.0.2.25:2203',
      '',
      'Host pj-chain',
      '  HostName 192.0.2.26',
      '  ProxyJump hub1,hub2',
      '',
      'Host pj-none',
      '  HostName 192.0.2.27',
      '  ProxyJump none',
      '',
      'Host pj-cancel',
      '  HostName 192.0.2.28',
      '  ProxyJump pj-single',
      '  ProxyJump none',
      '',
      'Host direct-catch',
      '  HostName 192.0.2.29',
      '  ProxyJump none',
      '',
      'Host catch-user',
      '  HostName 192.0.2.30',
      '',
      'Host *',
      '  ProxyJump hub1',
      '',
    ].join('\n'))
    goldenCompare('proxyjump-single', config, 'pj-single', ['hostname', 'proxyjump'])
    goldenCompare('proxyjump-user-port', config, 'pj-user', ['hostname', 'proxyjump'])
    goldenCompare('proxyjump-chain', config, 'pj-chain', ['hostname', 'proxyjump'])
    goldenCompare('proxyjump-none', config, 'pj-none', ['hostname', 'proxyjump'])
    goldenCompare('proxyjump-inblock-first-wins', config, 'pj-cancel', ['hostname', 'proxyjump'])
    goldenCompare('proxyjump-none-cancels-catchall', config, 'direct-catch', ['hostname', 'proxyjump'])
    goldenCompare('proxyjump-wildcard-adopted', config, 'catch-user', ['hostname', 'proxyjump'])
    // `hub1` ends up jumping through itself via the catch-all. `ssh -G` only
    // PRINTS that; the plugin refuses the chain at resolve time (self-reference
    // cannot terminate). Intentional safety guard, asserted as such.
    let hubError
    try {
      pluginFor(config).resolve('hub1')
    } catch (error) {
      hubError = error instanceof Error ? error.message : String(error)
    }
    check('a self-referential chain (via Host *) is refused (intentional guard)',
      typeof hubError === 'string' && hubError.includes('lists itself'), JSON.stringify(hubError))
    const sshHub = runSsh(config, 'hub1')
    check('ssh -G merely prints the self-referential chain', sshHub.ok && sshHub.props.proxyjump?.[0] === 'hub1',
      JSON.stringify(sshHub.ok ? sshHub.props.proxyjump : sshHub.error))
    // Plugin leniency: `ProxyJump a, b` with a space after the comma is
    // REJECTED by OpenSSH config (whole file refused) but parses here. The
    // fixture files use the canonical comma form; this is a deliberate
    // normalization, documented in docs/hosts.md.
    const spaced = parseJumpChain('hub1, hub2')
    check('`a, b` (space after comma) still parses as two hops', spaced.kind === 'chain' && spaced.hops.length === 2,
      JSON.stringify(spaced))
  }

  // -----------------------------------------------------------------------
  console.log('\n[6] ProxyCommand is refused; Match exec / deferred criteria')
  {
    const config = fixture('golden-refuse.conf', [
      'Host pc-host',
      '  HostName 192.0.2.31',
      '  ProxyCommand nc -X connect %h %p',
      '',
    ].join('\n'))
    let pcError
    try {
      pluginFor(config).resolve('pc-host')
    } catch (error) {
      pcError = error instanceof Error ? error.message : String(error)
    }
    check('ProxyCommand is refused with a naming error (intentional)',
      typeof pcError === 'string' && pcError.includes('ProxyCommand'), JSON.stringify(pcError))

    const execConfig = fixture('golden-match-exec.conf', [
      'Match exec true',
      '  ProxyJump hub-x',
      '',
      'Host exec-host',
      '  HostName 192.0.2.32',
      '',
      'Match user deferred-user',
      '  ProxyJump hub-y',
      '',
      'Host def-host',
      '  HostName 192.0.2.33',
      '',
    ].join('\n'))
    // `Match exec` is NOT compared against ssh -G on purpose: `exec true`
    // succeeds for EVERY alias in OpenSSH (its ProxyJump would leak into the
    // whole fixture), and evaluating it at all would RUN a local command —
    // exactly what the plugin refuses to do. The hostname is still compared
    // (the Match body contributes no identity on either side of interest), and
    // the plugin's own proxy answer is asserted: the block selects nobody.
    const execResolved = pluginFor(execConfig).resolve('exec-host')
    check('Match exec is refused, so its ProxyJump is not adopted', execResolved.jump?.kind === 'direct',
      JSON.stringify(execResolved.jump))
    goldenCompare('match-exec-hostname', execConfig, 'exec-host', ['hostname'])
    // `Match user` is undecidable without a connection and selects nobody —
    // the safe default. In its OWN fixture (so the refused exec block cannot
    // leak into it): ssh -G evaluates it against the local username (never
    // `deferred-user`), so both answers agree; compared.
    const deferredConfig = fixture('golden-match-deferred.conf', [
      'Match user deferred-user',
      '  ProxyJump hub-y',
      '',
      'Host def-host',
      '  HostName 192.0.2.33',
      '',
    ].join('\n'))
    goldenCompare('match-deferred', deferredConfig, 'def-host', ['hostname', 'proxyjump'])
  }

  // -----------------------------------------------------------------------
  console.log('\n[7] Include cycle: OpenSSH refuses the file, the plugin records and continues')
  {
    // Deliberate difference: OpenSSH exits 255 with "Too many recursive
    // configuration includes"; the plugin records a `cycle` problem and reads
    // the first file completely. The plugin's report mechanism is the design
    // (problems land in the listing / audit), so the divergence is documented,
    // and BOTH halves are asserted.
    const main = fixture('cyc-main.conf', `Host cyc\n  HostName 192.0.2.35\nInclude ${slash(fixture('cyc-child.conf', `Include ${slash(join(dir, 'cyc-main.conf'))}\n`))}\n`)
    const sshCyc = runSsh(main, 'cyc')
    check('OpenSSH refuses a config with an include cycle', sshCyc.ok === false, JSON.stringify(sshCyc.ok ? 'ssh -G unexpectedly succeeded' : sshCyc.error))
    const outcome = readConfigWithIncludes(main)
    check('the plugin reads the rest of the file and reports the cycle',
      /Host cyc/u.test(outcome.text) && outcome.problems.some(problem => problem.kind === 'cycle'),
      JSON.stringify(outcome.problems))
  }

  // -----------------------------------------------------------------------
  console.log('\n[8] fixture hygiene')
  {
    check('fixture hosts use only the 192.0.2.0/24 documentation range',
      written.every(({ text }) => !/192\.0\.\d+\.\d+/u.test(text) || !/192\.0\.(?!2\.)/u.test(text.replace(/192\.0\.2\.\d+/gu, ''))))
    check('no fixture carries a real-looking key path (all placeholders under /tmp or ~)',
      written.every(({ text }) => !/IdentityFile\s+(?!\/tmp\/dsh-golden-fake-|~\/dsh-golden-fake-)/u.test(text)))
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
if (failures > 0) process.exit(1)
