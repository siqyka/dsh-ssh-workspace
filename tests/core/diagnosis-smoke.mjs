/**
 * The verdict behind the status dot.
 *
 * The report is a FACT SHEET — nine sections of what happened and not one line
 * saying whether that is good or bad (`buildSupportBundle` assembles and never
 * judges). `diagnose` is the judgement half — both now live in `lib/report/report.js`,
 * and the judgement's whole claim is that it
 * can be WRONG in only two directions, both of which must be caught here:
 *
 *  - too LOUD: a normal startup reported as a problem (a `broken` patch is
 *    load-bearing, a `pending` one has not registered yet, a connection the
 *    background loop is already retrying is transient). A dot that goes red
 *    on every healthy start is a dot nobody reads.
 *  - too QUIET: a real problem folded into `ok` — which is the failure mode the
 *    whole module exists to prevent, because it is indistinguishable from
 *    "nothing to report".
 *
 * The third claim is separability: `unknown` is neither. An unreachable host
 * is not a host missing every tool it owns, and "I could not look" must not
 * render as either green or red.
 *
 * Run: node tests/core/diagnosis-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const { diagnose, renderDiagnosis, STATE, DIAGNOSIS_VERSION } = await import(
  pathToFileURL(path.join(pluginRoot, 'src/report/report.js')).href
)
const { buildSupportBundle, maskAlias } = await import(
  pathToFileURL(path.join(pluginRoot, 'src/report/report.js')).href
)

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== diagnosis smoke ===\n')

// ---------------------------------------------------------------------------
console.log('[a healthy startup is green]')

{
  // Everything a real, working deployment reports on every start. Every one of
  // these is NORMAL, and any of them turning the dot red would make the dot
  // worthless.
  const report = diagnose({
    pluginVersion: '0.2.7',
    upstreamWorkarounds: [
      { id: 'UPSTREAM-1', probe: 'broken', detail: 'still load-bearing' },
      { id: 'PATCH-fs', probe: 'already', detail: 'relaxed in another context' },
      { id: 'PATCH-x', probe: 'pending', detail: 'not registered yet' },
      { id: 'PATCH-y', probe: 'disabled', detail: 'the operator skipped it' },
    ],
    connections: [{ alias: 'box', state: 'connected', inFlight: 0, generation: 1 }],
    capabilities: [{ alias: 'box', tools: { rg: true, git: true, inotifywait: true, sha256sum: true, tar: true, rsync: true, tput: true }, environment: { shell: '/bin/bash', locale: 'en_US.UTF-8', diskFreeKb: 900000, inotifyWatches: 20000 } }],
  })
  check('a normal startup is ok', report.state === STATE.ok, JSON.stringify(report.findings))
  check('...with no findings at all', report.findings.length === 0, JSON.stringify(report.findings))
  check('...and a zero count', report.error === 0 && report.warn === 0 && report.unknown === 0, `${report.error}/${report.warn}/${report.unknown}`)
  check('the text says so plainly', renderDiagnosis(report).startsWith('verdict: ok'), renderDiagnosis(report))
}

{
  // A connection that dropped and is being retried is TRANSIENT: the panel
  // says "reconnecting in 8s". The dot must not contradict the panel.
  const report = diagnose({
    pluginVersion: '1',
    connections: [{ alias: 'box', state: 'broken', inFlight: 0, generation: 2 }],
    reconnecting: [{ alias: 'box', phase: 'waiting', attempts: 3, lastError: 'ECONNREFUSED' }],
  })
  check('a connection being retried is not a standing problem', report.state === STATE.ok, JSON.stringify(report.findings))
}

// ---------------------------------------------------------------------------
console.log('\n[a real problem is red, and says which one]')

{
  const report = diagnose({ pluginVersion: '1', upstreamWorkarounds: [{ id: 'UPSTREAM-9', probe: 'fixed', detail: 'the Host no longer needs it' }] })
  check('an obsolete patch is a finding', report.state === STATE.warn, JSON.stringify(report))
  check('...naming the patch', report.findings[0].id === 'upstream:UPSTREAM-9', report.findings[0].id)
  check('...and telling the user to delete it', /delete/u.test(report.findings[0].detail), report.findings[0].detail)
}

{
  const report = diagnose({ pluginVersion: '1', unpinnedHostKeys: [{ alias: 'dev-server', keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc' }] })
  check('an unpinned host key is a finding', report.state === STATE.warn, JSON.stringify(report))
  check('...carrying the fingerprint a reader needs', report.findings[0].detail.includes('SHA256:abc'), report.findings[0].detail)
  // The alias travels as its own FIELD, never inside the sentence: the report
  // masks the field, so a sentence that already embedded it could not be
  // masked without a second rule.
  check('...and keeping the alias out of the sentence', !report.findings[0].detail.includes('dev-server'), report.findings[0].detail)
  check('...while the alias is available as a field', report.findings[0].alias === 'dev-server', report.findings[0].alias)
  check('...telling the user the first connection was refused and how to confirm',
    report.findings[0].detail.includes('the first connection was refused') &&
      report.findings[0].detail.includes('remote-workspace panel') &&
      report.findings[0].detail.includes('「待确认指纹」') &&
      report.findings[0].detail.includes('verify and confirm this fingerprint'),
    report.findings[0].detail)
  check('...without claiming the key was accepted',
    !/accepted/u.test(report.findings[0].detail), report.findings[0].detail)
}

{
  const report = diagnose({ pluginVersion: '1', hostsSkipped: [{ alias: 'bastion', reason: 'configured with a jump host' }] })
  check('a host that cannot be used is a finding', report.state === STATE.warn, JSON.stringify(report))
  check('...quoting the reason', report.findings[0].detail.includes('jump host'), report.findings[0].detail)
  const store = diagnose({ pluginVersion: '1', storeError: 'permission denied' })
  check('an unreadable host store is an error finding', store.state === STATE.error && store.findings[0].id === 'host-store' && store.error === 1, JSON.stringify(store))
}

{
  const report = diagnose({
    pluginVersion: '1',
    connections: [{ alias: 'box', state: 'broken', inFlight: 0, generation: 3 }],
  })
  check('a broken connection nothing is retrying is a finding', report.state === STATE.warn, JSON.stringify(report))
  const gaveUp = diagnose({ pluginVersion: '1', reconnecting: [{ alias: 'box', phase: 'gave-up', stopReason: 'fatal', attempts: 40, lastError: 'auth failed' }] })
  check('a stopped retry loop is a finding', gaveUp.state === STATE.warn, JSON.stringify(gaveUp))
  check('...quoting the last error', gaveUp.findings[0].detail.includes('auth failed'), gaveUp.findings[0].detail)
}

{
  const report = diagnose({ pluginVersion: '1', forwardRows: [{ alias: 'box', localHost: '127.0.0.1', localPort: 5173, remotePort: 5173, error: 'local port 5173 is already in use' }] })
  check('a saved forward that failed to open is a finding', report.state === STATE.warn, JSON.stringify(report))
  const healthy = diagnose({ pluginVersion: '1', forwardRows: [{ alias: 'box', localHost: '127.0.0.1', localPort: 5173, remotePort: 5173, enabled: true }] })
  check('...and a forward without an error is not', healthy.state === STATE.ok, JSON.stringify(healthy.findings))
}

{
  // The self-check is ADVISORY. A host without `rg` still works exactly as
  // documented — glob/grep degrade, every other tool runs — and the user often
  // cannot change that host's tool set at all. Folding it into `findings` made
  // the dot red on a healthy machine, which is the "too loud" failure this
  // suite exists to catch: a light that goes red for a normal configuration
  // stops being read, and then it can no longer carry the facts that matter.
  const report = diagnose({
    pluginVersion: '1',
    capabilities: [{ alias: 'box', tools: { rg: false, git: true }, environment: { shell: '/bin/bash', locale: 'en_US.UTF-8', diskFreeKb: 900000, inotifyWatches: 20000 } }],
  })
  check('a missing tool does NOT change the verdict', report.state === STATE.ok, JSON.stringify({ state: report.state, findings: report.findings }))
  check('...it is reported as a note instead', report.notes.length > 0, JSON.stringify(report.notes))
  check('...naming the tool and its consequence', /rg/u.test(report.notes[0].detail) && /glob/u.test(report.notes[0].detail), report.notes[0].detail)
  check('...and it is not counted in the tallies', report.error === 0 && report.warn === 0 && report.unknown === 0, `${report.error}/${report.warn}/${report.unknown}`)
  check('...nor listed among the findings', report.findings.length === 0, JSON.stringify(report.findings))

  // A non-POSIX shell / a non-UTF-8 locale are consequences the user should
  // know about, but they are properties of the host, not defects in this
  // session — so they are notes too.
  const env = diagnose({
    pluginVersion: '1',
    capabilities: [{ alias: 'box', tools: {}, environment: { shell: '/bin/fish', locale: 'de_DE.ISO-8859-1', diskFreeKb: 20 * 1024, inotifyWatches: 512 } }],
  })
  check('an environment warning does not change the verdict either', env.state === STATE.ok, JSON.stringify({ state: env.state, findings: env.findings }))
  check('...one note per warning, not one merged row',
    env.notes.filter(f => f.id.startsWith('env:')).length >= 3,
    JSON.stringify(env.notes.map(f => f.id)))
  check('...and the tool rows are notes too', env.notes.some(f => f.id.startsWith('tool:')), JSON.stringify(env.notes.map(f => f.id)))

  // The two lists must stay distinct: a caller that renders findings and
  // forgets notes loses advisory context, but a caller that renders notes as
  // findings would silently drive the dot red again.
  const mixed = diagnose({
    pluginVersion: '1',
    capabilities: [{ alias: 'box', tools: { rg: false }, environment: {} }],
    unpinnedHostKeys: [{ alias: 'box', keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc' }],
  })
  check('a real problem still turns the dot red beside the notes', mixed.state === STATE.warn, JSON.stringify(mixed))
  check('...counting only the real problem', mixed.warn === 1, String(mixed.warn))
  check('...while the note is preserved', mixed.notes.length > 0, JSON.stringify(mixed.notes))
  check('...and the two lists do not overlap', !mixed.findings.some(f => mixed.notes.some(n => n.id === f.id)),
    JSON.stringify([mixed.findings.map(f => f.id), mixed.notes.map(f => f.id)]))
}

{
  const report = diagnose({
    pluginVersion: '1',
    commands: [
      { alias: 'box', command: 'ls', exitCode: 0, timedOut: false },
      // A non-zero exit is the correct answer to some questions (`grep`
      // finding nothing exits 1), so it is NOT a finding.
      { alias: 'box', command: 'grep -q x file', exitCode: 1, timedOut: false },
      { alias: 'box', command: 'sleep 100', exitCode: null, timedOut: true },
      { alias: 'box', command: 'rm -rf /srv/x', outcomeUnknown: true },
      // A refusal is a policy decision, not a malfunction: the plugin did what
      // it was told.
      { alias: 'box', command: 'rm -rf /', refused: true },
    ],
  })
  // Counting the command findings, not grepping their prose: an implementation
  // that flagged every non-zero exit would print the SAME sentence, so a
  // `detail.includes('grep')` check cannot see the regression. Five commands
  // are supplied; exactly two of them are findings (timed out, outcome
  // unknown).
  const commandFindings = report.findings.filter(f => f.id === 'command').length
  check('exactly the two undeterminate commands are findings', commandFindings === 2, String(commandFindings))
  check('a non-zero exit is not a finding', !report.findings.some(f => f.detail.includes('grep')), JSON.stringify(report.findings.map(f => f.detail)))
  check('a refusal is not a finding', !report.findings.some(f => /refused|not run/u.test(f.detail)), JSON.stringify(report.findings.map(f => f.detail)))
  check('a timed-out command is a finding', report.findings.some(f => /timed out/u.test(f.detail)), JSON.stringify(report.findings.map(f => f.detail)))
  check('a command cut off mid-flight is a finding', report.findings.some(f => /may or may not have run/u.test(f.detail)), JSON.stringify(report.findings.map(f => f.detail)))
}

{
  // The audit ring outlives the process that wrote it, so a timeout from
  // yesterday is history, not a current problem: the dot used to stay red until
  // three hundred newer rows pushed it out.
  const now = Date.now()
  const row = (seq, ageMs) => ({ seq, at: now - ageMs, alias: 'box', command: 'sleep 1', exitCode: null, timedOut: true, durationMs: 1500 })
  const mixed = diagnose({ pluginVersion: '1', commands: [row(8, 5 * 60 * 1000), row(9, 26 * 60 * 60 * 1000)] })
  const timeouts = mixed.findings.filter(f => f.id === 'command')
  check('a timeout inside the window is a finding', timeouts.length === 1, JSON.stringify(mixed.findings))
  check('...naming the row and how long it ran', timeouts[0] !== undefined && timeouts[0].detail.includes('#8') && timeouts[0].detail.includes('1500 ms'), JSON.stringify(timeouts))
  const stale = diagnose({ pluginVersion: '1', commands: [row(9, 26 * 60 * 60 * 1000)] })
  check('a timeout from yesterday no longer turns the dot', stale.state === STATE.ok && stale.findings.length === 0, JSON.stringify(stale))
  const undated = diagnose({ pluginVersion: '1', commands: [{ alias: 'box', command: 'sleep 1', timedOut: true }] })
  check('a row without a timestamp is judged as current', undated.findings.length === 1, JSON.stringify(undated.findings))

  // Repeated incidents are one problem with a count: two identical sentences
  // made the dot say "2 need attention" for a single thing to look at, and the
  // detail now carries the row numbers so the audit list can be searched.
  const twice = diagnose({ pluginVersion: '1', commands: [row(8, 60 * 1000), row(9, 120 * 1000)] })
  const timeoutFindings = twice.findings.filter(f => f.id === 'command')
  check('two timeouts in the window aggregate into one finding', timeoutFindings.length === 1, JSON.stringify(twice.findings))
  check('...counting the incidents and naming both rows', timeoutFindings[0] !== undefined && /2 times/u.test(timeoutFindings[0].detail) && timeoutFindings[0].detail.includes('#8, #9'), JSON.stringify(timeoutFindings))
  check('...and the verdict counts the problem, not the rows', twice.warn === 1, String(twice.warn))
  const cutOff = diagnose({
    pluginVersion: '1',
    commands: [
      { seq: 3, at: now - 60 * 1000, alias: 'box', command: 'ls', outcomeUnknown: true },
      { seq: 4, at: now - 30 * 1000, alias: 'box', command: 'ls', outcomeUnknown: true },
      { seq: 5, at: now - 30 * 1000, alias: 'other', command: 'ls', outcomeUnknown: true },
    ],
  })
  check('cut-off commands aggregate per host, not across hosts', cutOff.findings.filter(f => f.id === 'command').length === 2, JSON.stringify(cutOff.findings))
  check('...with the row numbers on each', cutOff.findings.every(f => f.detail.includes('(')), JSON.stringify(cutOff.findings))
}

// ---------------------------------------------------------------------------
console.log('\n[unknown is neither green nor red]')

{
  // An unreachable host is a real "I could not judge": the probe failed, so
  // nothing about that host is known. That is a finding — it is a fact about
  // THIS session's ability to act on the host, unlike "the host lacks rg",
  // which is a property of the host. The two must not collapse into one list.
  const report = diagnose({ pluginVersion: '1', connections: [], reconnecting: [{ alias: 'box', phase: 'gave-up', stopReason: 'exhausted', attempts: 2 }] })
  check('a host that cannot be reached at all is a finding', report.state === STATE.warn, JSON.stringify(report))

  // The self-check's own "could not determine" rows stay advisory: an
  // unprobed host is not evidence that anything is wrong with the plugin.
  const probed = diagnose({ pluginVersion: '1', capabilities: [{ alias: 'box', tools: {}, environment: {} }] })
  check('an unprobed host is not, by itself, a verdict', probed.state === STATE.ok, JSON.stringify(probed.findings))
  check('...its rows are notes', probed.notes.length > 0, JSON.stringify(probed.notes))
  check('...every one of them undetermined, never missing',
    probed.notes.every(f => f.state === STATE.unknown) && !probed.notes.some(f => /is missing/u.test(f.detail)),
    JSON.stringify(probed.notes.map(f => f.detail)))
}

{
  // The aggregate rule: an actionable fact beats a could-not-judge. A red dot
  // that says "and also I could not judge something" is still a red dot.
  const report = diagnose({
    pluginVersion: '1',
    unpinnedHostKeys: [{ alias: 'box', keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc' }],
    upstreamWorkarounds: [{ id: 'U', probe: 'unprobeable', detail: '' }],
  })
  check('a definite problem wins over an undetermined one', report.state === STATE.warn, JSON.stringify(report))
  check('...while both counts stay visible', report.warn > 0 && report.unknown > 0, `${report.warn}/${report.unknown}`)
}

{
  const report = diagnose({ pluginVersion: '' })
  check('an unreadable plugin version is unknown', report.state === STATE.unknown, JSON.stringify(report))
}

// ---------------------------------------------------------------------------
console.log('\n[the report carries the verdict, and it agrees with the sections]')

{
  const input = {
    pluginVersion: '0.2.7',
    unpinnedHostKeys: [{ alias: 'dev-server', keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc' }],
    upstreamWorkarounds: [{ id: 'UPSTREAM-9', probe: 'fixed', detail: 'the Host no longer needs it' }],
  }
  const bundle = buildSupportBundle(input)
  check('the bundle opens with a diagnosis section', /^## diagnosis$/mu.test(bundle), bundle.slice(0, 200))
  check('...before the versions', bundle.indexOf('\n## diagnosis\n') < bundle.indexOf('\n## versions\n'), bundle.slice(0, 400))
  check('...declaring its own shape version', bundle.includes(`diagnosisVersion: ${DIAGNOSIS_VERSION}`), String(DIAGNOSIS_VERSION))
  check('...stating the verdict', /verdict: needs attention/u.test(bundle), bundle.split('\n').find(line => line.startsWith('verdict')) ?? '')
  check('...naming both findings', bundle.includes('UPSTREAM-9') && bundle.includes('NOT PINNED'), bundle)
  // The alias must be MASKED in the verdict line, exactly as in every other
  // section: one masking rule for one string, or the report stops correlating.
  check('the alias in a finding is masked', !bundle.includes('dev-server'), bundle.split('\n').filter(line => line.includes('PINNED')).join(' | '))
  check('...with the masked form present', bundle.includes(maskAlias('dev-server')), maskAlias('dev-server'))
}

{
  // The verdict is DERIVED, never asserted: if the sections say nothing is
  // wrong, the verdict cannot claim otherwise. This is the property that keeps
  // the dot and the paste from telling two stories.
  const clean = buildSupportBundle({ pluginVersion: '0.2.7', hosts: [], mounted: [], connections: [], capabilities: [] })
  check('an empty input produces an ok verdict', /verdict: ok/u.test(clean), clean.split('\n').find(line => line.startsWith('verdict')) ?? '')
  const dirty = buildSupportBundle({ pluginVersion: '0.2.7', hostsSkipped: [{ alias: 'b', reason: 'jump host' }] })
  check('...and a skipped host alone turns it red', /verdict: needs attention/u.test(dirty), dirty.split('\n').find(line => line.startsWith('verdict')) ?? '')

  // The self-check rides along in the same report but under its own heading,
  // marked advisory. A pasted report that listed "rg is missing" next to
  // "a host key is unpinned" would make the two look equally urgent.
  const withNotes = buildSupportBundle({
    pluginVersion: '0.2.7',
    capabilities: [{ alias: 'box', tools: { rg: false }, environment: { shell: '/bin/bash', locale: 'en_US.UTF-8', diskFreeKb: 900000, inotifyWatches: 20000 } }],
  })
  check('a missing tool alone leaves the report verdict green', /verdict: ok/u.test(withNotes),
    withNotes.split('\n').find(line => line.startsWith('verdict')) ?? '')
  check('...while the report still says the tool is missing', withNotes.includes('rg is missing'), withNotes)
  check('...under an advisory heading, not among the findings',
    withNotes.includes('advisory (not counted in the verdict):'), withNotes)
  check('...and no WARN line is produced for it',
    !/^WARN tool:rg/mu.test(withNotes),
    withNotes.split('\n').filter(line => line.includes('tool:rg')).join(' | '))

  // The counter-check: a REAL problem in the same report still goes red, so the
  // advisory section cannot be silencing anything.
  const mixed = buildSupportBundle({
    pluginVersion: '0.2.7',
    capabilities: [{ alias: 'box', tools: { rg: false }, environment: {} }],
    unpinnedHostKeys: [{ alias: 'box', keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc' }],
  })
  check('a real problem beside a note still reads red', /verdict: needs attention/u.test(mixed),
    mixed.split('\n').find(line => line.startsWith('verdict')) ?? '')
  check('...and both are present, each in its own place',
    /^WARN host-key/mu.test(mixed) && mixed.includes('advisory (not counted in the verdict):'),
    mixed)
}

// ---------------------------------------------------------------------------
console.log('\n[the report gained the facts it used to omit]')

{
  const bundle = buildSupportBundle({
    pluginVersion: '0.2.7',
    hostsSkipped: [{ alias: 'bastion', reason: 'configured with a jump host' }],
    storeError: 'permission denied',
    unpinnedHostKeys: [{ alias: 'dev-server', keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc' }],
    connections: [{ alias: 'box', state: 'connected', inFlight: 0, generation: 3 }],
    forwardRows: [{ alias: 'box', localHost: '127.0.0.1', localPort: 5173, remotePort: 5173, error: 'port in use' }],
  })
  check('a skipped host appears instead of vanishing', /skipped:/u.test(bundle), bundle)
  check('...with its reason', bundle.includes('jump host'), bundle)
  check('...and its alias masked', !bundle.includes('bastion'), bundle)
  check('an unreadable store is stated', bundle.includes('store error:'), bundle)
  check('host keys have their own section', /^## host keys$/mu.test(bundle), bundle.slice(0, 600))
  check('...saying NOT PINNED', bundle.includes('NOT PINNED'), bundle)
  check('...and telling the user to confirm the fingerprint',
    bundle.includes('awaits confirmation') &&
      bundle.includes('remote-workspace panel') &&
      bundle.includes('「待确认指纹」') &&
      bundle.includes('confirm the fingerprint'),
    bundle.split('\n').filter(line => line.includes('NOT PINNED')).join(' | '))
  check('a generation above 1 explains itself', /generation 3/u.test(bundle), bundle.split('\n').filter(line => line.includes('connected')).join(' | '))
  check('a failed saved forward is listed', /is NOT open/u.test(bundle), bundle)
  // The old one-liner merged "no patches" with "I could not look"; the new
  // wording must not claim nothing was installed.
  check('an empty patch list does not claim "none installed"', !/none installed/u.test(bundle), bundle)
}

// ---------------------------------------------------------------------------
console.log('\n[the verdict survives bad input]')

{
  for (const input of [undefined, null, {}, { capabilities: [null] }, { connections: [{}] }, { commands: [{}] }, { upstreamWorkarounds: [{}] }]) {
    let threw = false
    try { diagnose(input) } catch { threw = true }
    check(`diagnose(${JSON.stringify(input)}) does not throw`, !threw)
  }
  const junk = diagnose({ capabilities: [{}], commands: [{}], connections: [{}] })
  check('a malformed probe reads as unknown, not absent', junk.state === STATE.unknown, JSON.stringify(junk))
  check('...and a malformed command is not invented as a failure', !junk.findings.some(f => f.id === 'command'), JSON.stringify(junk.findings.map(f => f.id)))
}

// ---------------------------------------------------------------------------
console.log('\n[one backend severity table for every finding family]')

{
  check('the diagnosis shape version is 2', DIAGNOSIS_VERSION === 2, String(DIAGNOSIS_VERSION))
  const cases = [
    ['dependency:ssh2', { dependencyFailures: [{ id: 'dependency:ssh2', detail: 'ssh2 missing' }] }, 'dependency:ssh2', STATE.error],
    ['peer package', { dependencyFailures: [{ id: 'peer:@deepseek-ai/dsh-fs', detail: 'dsh-fs missing' }] }, 'peer:@deepseek-ai/dsh-fs', STATE.error],
    ['failed seam', { seams: [{ id: 'fs', state: 'failed', detail: 'renamed' }] }, 'seam:fs', STATE.error],
    ['host store', { storeError: 'permission denied' }, 'host-store', STATE.error],
    ['connection', { connections: [{ alias: 'box', state: 'broken' }] }, 'connection', STATE.warn],
    ['reconnect fatal', { reconnecting: [{ alias: 'box', phase: 'gave-up', stopReason: 'fatal', attempts: 1, lastError: 'bad key' }] }, 'reconnect', STATE.warn],
    ['reconnect exhausted', { reconnecting: [{ alias: 'box', phase: 'gave-up', stopReason: 'exhausted', attempts: 3, lastError: 'timeout' }] }, 'reconnect', STATE.warn],
    ['forward', { forwardRows: [{ alias: 'box', error: 'port in use' }] }, 'forward', STATE.warn],
    ['host-key', { unpinnedHostKeys: [{ alias: 'box', keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc' }] }, 'host-key', STATE.warn],
    ['obsolete upstream patch', { upstreamWorkarounds: [{ id: 'U', probe: 'fixed', detail: '' }] }, 'upstream:U', STATE.warn],
    ['workspace ownership', { ownership: { pending: 1, indexRebuilt: 'reindexed' } }, 'workspace-ownership', STATE.warn],
    ['skipped host', { hostsSkipped: [{ alias: 'box', reason: 'unsupported' }] }, 'host-skipped', STATE.warn],
    ['command', { commands: [{ alias: 'box', timedOut: true }] }, 'command', STATE.warn],
    ['version', { pluginVersion: '' }, 'version', STATE.unknown],
    ['unprobeable upstream patch', { upstreamWorkarounds: [{ id: 'U', probe: 'unprobeable', detail: '' }] }, 'upstream:U', STATE.unknown],
  ]
  for (const [label, input, id, state] of cases) {
    const report = diagnose({ pluginVersion: '1', ...input })
    const finding = report.findings.find(entry => entry.id === id)
    check(`${label} → ${state}`, finding?.state === state, JSON.stringify(report))
  }

  const unwanted = diagnose({ pluginVersion: '1', reconnecting: [{ alias: 'box', phase: 'gave-up', stopReason: 'unwanted', attempts: 2, lastError: 'stopped' }] })
  check('reconnect unwanted produces no finding', unwanted.findings.every(entry => entry.id !== 'reconnect'), JSON.stringify(unwanted))
  const legacy = diagnose({ pluginVersion: '1', reconnecting: [{ alias: 'box', phase: 'gave-up', attempts: 2 }] })
  check('reconnect gave-up without a stop reason produces no finding', legacy.findings.every(entry => entry.id !== 'reconnect'), JSON.stringify(legacy))

  const advisory = diagnose({
    pluginVersion: '1',
    capabilities: [{ alias: 'box', tools: { rg: false }, environment: {} }],
  })
  check('missing optional tools stay advisory notes, never findings',
    advisory.state === STATE.ok && advisory.findings.length === 0 &&
      advisory.notes.length > 0 &&
      advisory.notes.every(note => note.state === STATE.warn || note.state === STATE.unknown),
    JSON.stringify(advisory))

  const combined = diagnose({
    pluginVersion: '1',
    dependencyFailures: [{ id: 'dependency:ssh2', detail: 'ssh2 missing' }],
    seams: [{ id: 'fs', state: 'failed', detail: 'renamed' }],
    unpinnedHostKeys: [{ alias: 'box', keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc' }],
    upstreamWorkarounds: [{ id: 'U', probe: 'unprobeable', detail: '' }],
  })
  check('error wins over warn and unknown', combined.state === STATE.error && combined.error === 2 && combined.warn === 1 && combined.unknown === 1, JSON.stringify(combined))
  const text = renderDiagnosis(combined)
  check('the text verdict uses broken and all three counts',
    text.includes('verdict: broken — 2 errors, 1 need attention, 1 could not be judged'), text)
  check('the text prefixes each state distinctly',
    /^ERROR dependency:ssh2/mu.test(text) && /^ERROR seam:fs/mu.test(text) &&
      /^WARN host-key/mu.test(text) && /^UNKNOWN upstream:U/mu.test(text), text)
  check('host-key plus failed seam leaves host-key WARN and seam ERROR',
    combined.findings.find(entry => entry.id === 'host-key')?.state === STATE.warn &&
      combined.findings.find(entry => entry.id === 'seam:fs')?.state === STATE.error,
    JSON.stringify(combined.findings))
  const bundleInput = { pluginVersion: '1', dependencyFailures: [{ id: 'dependency:ssh2', detail: 'ssh2 missing' }] }
  const bundle = buildSupportBundle(bundleInput)
  check('the bundle carries diagnosisVersion: 2 and dependency ERROR',
    bundle.includes('diagnosisVersion: 2') && /^ERROR dependency:ssh2/mu.test(bundle) &&
      bundle.includes('verdict: broken'), bundle.slice(0, 500))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
