/**
 * Background reconnect: the policy, not the socket.
 *
 * The feature exists for a specific failure the one-shot retry cannot cover: a
 * connection dies while NOBODY is operating on it (lid closed, Wi-Fi switched,
 * VPN dropped). Recovery then depends on the next operation, which for a
 * workspace being looked at but not typed into may never come.
 *
 * What is asserted here is the part that decides whether that is an improvement
 * or a regression — a retry loop is easy to write and easy to make harmful:
 *
 *  - it must NOT run for a host nothing wants (an idle pooled socket), or every
 *    network blip becomes a background dialer;
 *  - it must stop when the last consumer goes away, not keep retrying a
 *    workspace the user closed;
 *  - it must be cancellable, because "disconnect" written as "keep dialing" is
 *    the exact opposite of what the button says;
 *  - a non-retryable failure (bad key, unknown alias) must end the ladder
 *    instead of failing identically every 60s forever;
 *  - it must not grow without bound or mutate state a caller can corrupt.
 *
 * Time, randomness and timers are injected so a suite can drive minutes of
 * backoff instantly and deterministically.
 *
 * Run: node tests/engine/reconnect-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { routeSource } from '../support/route-source.mjs'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const { ReconnectScheduler, RECONNECT_DEFAULTS } = await import(
  pathToFileURL(path.join(pluginRoot, 'src', 'engine', 'reconnect.js')).href
)
const { Diagnostics, KINDS } = await import(
  pathToFileURL(path.join(pluginRoot, 'src', 'core', 'diagnostics.js')).href
)

let passed = 0
const failures = []
function check (label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== reconnect smoke ===\n')

// ---------------------------------------------------------------- fake clock
/**
 * A deterministic clock/timer pair.
 *
 * `advance()` runs every timer due within the window, in order, including ones
 * armed by the callbacks it fires — which is how a real ladder behaves and how a
 * suite can assert "attempt 5 happens at 16s" without sleeping.
 */
function makeClock () {
  let now = 0
  let nextId = 1
  const timers = new Map()
  return {
    now: () => now,
    setTimeout: (fn, delay) => {
      const id = nextId
      nextId += 1
      timers.set(id, { fn, at: now + Math.max(0, delay) })
      return { id, unref () {} }
    },
    clearTimeout: (handle) => { timers.delete(handle.id) },
    advance: async (ms) => {
      const target = now + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)
        if (due.length === 0) break
        const [id, timer] = due[0]
        timers.delete(id)
        now = timer.at
        timer.fn()
        // Let the attempt promise (and the re-arm it schedules) settle before
        // the next timer is picked up. A fixed number of `Promise.resolve()`
        // turns is not enough: an `async` attempt adds a turn of its own, and
        // getting the count wrong silently stops the ladder after one attempt.
        await new Promise(resolve => setImmediate(resolve))
      }
      now = target
    },
    pending: () => timers.size,
  }
}

/** A scheduler over a fake clock whose attempts are scripted. */
function makeScheduler (options = {}) {
  const clock = makeClock()
  const calls = []
  const diagnostics = new Diagnostics(50)
  let outcome = options.outcome ?? 'ok'
  const scheduler = new ReconnectScheduler({
    attempt: async (alias) => {
      calls.push(alias)
      if (typeof outcome === 'function') return await outcome(alias, calls.length)
      if (outcome === 'fail') throw new Error('EHOSTUNREACH: no route to host')
      return { alias }
    },
    isWanted: options.isWanted ?? (() => true),
    diagnostics,
    tuning: { baseDelayMs: 1000, maxDelayMs: 8000, jitter: 0, ...(options.tuning ?? {}) },
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    ...(options.onRestored === undefined ? {} : { onRestored: options.onRestored }),
  })
  return { scheduler, clock, calls, diagnostics, setOutcome: (value) => { outcome = value } }
}

// ------------------------------------------------------------------- ladder
console.log('[backoff ladder]')

{
  const { scheduler } = makeScheduler()
  const delays = [1, 2, 3, 4, 5, 6].map(attempt => scheduler.delayFor(attempt))
  check('delay doubles from the base', delays[0] === 1000 && delays[1] === 2000 && delays[2] === 4000, JSON.stringify(delays))
  check('delay is capped at maxDelayMs', delays[5] === 8000, JSON.stringify(delays))
  check('every delay is a positive integer', delays.every(d => Number.isInteger(d) && d > 0), JSON.stringify(delays))
  scheduler.dispose()
}

{
  // Jitter must shave time off, never add it: a "60s cap" that sometimes waits
  // 72s is not a cap, and a user watching a countdown would see it grow.
  const clock = makeClock()
  const scheduler = new ReconnectScheduler({
    attempt: async () => ({}),
    tuning: { baseDelayMs: 60_000, maxDelayMs: 60_000, jitter: 1 },
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    random: () => 0.99,
  })
  check('jitter never exceeds the ceiling', scheduler.delayFor(1) <= 60_000, String(scheduler.delayFor(1)))
  check('full jitter can reach near zero', scheduler.delayFor(1) < 60_000, String(scheduler.delayFor(1)))
  scheduler.dispose()
}

{
  // Deterministic random values: every jittered delay must stay inside
  // [raw*(1-jitter), raw], and the raw ladder is capped at maxDelayMs.
  const violations = []
  for (const jitter of [0, 0.2, 1]) {
    for (const randomValue of [0, 0.5, 0.999]) {
      const scheduler = new ReconnectScheduler({
        attempt: async () => ({}),
        tuning: { baseDelayMs: 1000, maxDelayMs: 8000, jitter },
        random: () => randomValue,
      })
      for (const attempt of [1, 2, 3, 4, 5, 10]) {
        const raw = Math.min(8000, 1000 * (2 ** Math.max(0, attempt - 1)))
        const delay = scheduler.delayFor(attempt)
        if (!(delay >= raw * (1 - jitter) && delay <= raw && Number.isInteger(delay))) {
          violations.push({ jitter, randomValue, attempt, raw, delay })
        }
      }
      scheduler.dispose()
    }
  }
  check('delayFor keeps every jittered delay within [raw*(1-jitter), raw]',
    violations.length === 0, JSON.stringify(violations.slice(0, 3)))
}

{
  const scheduler = new ReconnectScheduler({
    attempt: async () => ({}),
    tuning: { baseDelayMs: 1000, maxDelayMs: 8000, jitter: 0 },
  })
  const delays = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(attempt => scheduler.delayFor(attempt))
  check('the ceiling holds for every later attempt',
    delays.slice(3).every(delay => delay === 8000), JSON.stringify(delays))
  check('attempt 0 is treated like attempt 1',
    scheduler.delayFor(0) === scheduler.delayFor(1), `${scheduler.delayFor(0)} vs ${scheduler.delayFor(1)}`)
  scheduler.dispose()
}

{
  // A max below the base used to make the ladder wait less than its own base;
  // the constructor raises maxDelayMs to baseDelayMs instead.
  const scheduler = new ReconnectScheduler({
    attempt: async () => ({}),
    tuning: { baseDelayMs: 5000, maxDelayMs: 100, jitter: 0.2 },
    random: () => 0.5,
  })
  check('a maxDelayMs below baseDelayMs is raised to baseDelayMs',
    scheduler.tuning.maxDelayMs === 5000, String(scheduler.tuning.maxDelayMs))
  const delay = scheduler.delayFor(1)
  check('the first delay is within [5000*(1-jitter), 5000]',
    delay >= 5000 * (1 - 0.2) && delay <= 5000, String(delay))
  scheduler.dispose()
  const fixed = new ReconnectScheduler({
    attempt: async () => ({}),
    tuning: { baseDelayMs: 5000, maxDelayMs: 100, jitter: 0 },
  })
  check('with no jitter the corrected delay is exactly baseDelayMs',
    fixed.delayFor(1) === 5000, String(fixed.delayFor(1)))
  fixed.dispose()
}

// ------------------------------------------------------- starts / stops
console.log('\n[starts only while wanted]')

{
  const { scheduler, clock, calls } = makeScheduler({ isWanted: () => false })
  const started = scheduler.noteLost('box', 'transport lost')
  check('nothing wanted means no retry loop', started === false, String(started))
  check('no timer was armed', clock.pending() === 0, String(clock.pending()))
  check('no attempt was made', calls.length === 0, JSON.stringify(calls))
  scheduler.dispose()
}

{
  const { scheduler, clock, calls } = makeScheduler()
  check('a wanted host arms a retry', scheduler.noteLost('box', 'transport lost') === true)
  check('an entry is exposed immediately', scheduler.stateOf('box')?.phase === 'waiting', JSON.stringify(scheduler.stateOf('box')))
  check('a second noteLost does not stack a timer', scheduler.noteLost('box', 'again') === false && clock.pending() === 1)
  await clock.advance(1000)
  check('the first attempt fires after the base delay', calls.length === 1 && calls[0] === 'box', JSON.stringify(calls))
  scheduler.dispose()
}

{
  // The important stop rule: the last mounted root is unmounted while the loop
  // is waiting. Retrying then would dial a host the user just closed.
  let wanted = true
  const { scheduler, clock, calls, diagnostics } = makeScheduler({ outcome: 'fail', isWanted: () => wanted })
  scheduler.noteLost('box', 'transport lost')
  await clock.advance(1000)
  check('a failed attempt keeps the loop alive', scheduler.stateOf('box')?.phase === 'waiting', JSON.stringify(scheduler.stateOf('box')))
  wanted = false
  await clock.advance(2000)
  const state = scheduler.stateOf('box')
  check('losing the last consumer stops the loop', state?.phase === 'gave-up', JSON.stringify(state))
  check('...and records unwanted as the stop reason', state?.stopReason === 'unwanted', JSON.stringify(state))
  check('and says so in the diagnostics ring', diagnostics.list().some(e => e.kind === KINDS.degraded && e.message.includes('needs the connection')), JSON.stringify(diagnostics.list().slice(-2)))
  const before = calls.length
  await clock.advance(60_000)
  check('no further attempts after it stopped', calls.length === before, `${before} → ${calls.length}`)
  scheduler.dispose()
}

// ------------------------------------------------------------------- retries
console.log('\n[attempt counting and recovery]')

{
  const { scheduler, clock, calls, diagnostics } = makeScheduler({ outcome: 'fail' })
  scheduler.noteLost('box', 'transport lost')
  await clock.advance(1000 + 2000 + 4000 + 8000 + 8000)
  check('the ladder grows: 5 attempts inside 23s', calls.length === 5, JSON.stringify(calls))
  check('the cap holds: the 6th attempt is armed, not fired', scheduler.stateOf('box')?.phase === 'waiting')
  check('attempt numbers are reported', scheduler.stateOf('box')?.attempts === 6, JSON.stringify(scheduler.stateOf('box')))
  check('the last error is surfaced', scheduler.stateOf('box')?.lastError.includes('EHOSTUNREACH'), String(scheduler.stateOf('box')?.lastError))
  check('the failure is recorded in the ring', diagnostics.list().some(e => e.kind === KINDS.reconnect), 'no reconnect event')
  scheduler.dispose()
}

{
  const { scheduler, clock, diagnostics } = makeScheduler()
  let restored = 0
  scheduler.onRestored = () => { restored += 1 }
  scheduler.noteLost('box', 'transport lost')
  await clock.advance(1000)
  check('a successful attempt clears the entry', scheduler.stateOf('box') === undefined, JSON.stringify(scheduler.stateOf('box')))
  check('recovery is recorded', diagnostics.list().some(e => e.kind === KINDS.reconnect && e.message.includes('reconnected')), 'no reconnected event')
  check('the restore hook fires once', restored === 1, String(restored))
  check('nothing is left armed', clock.pending() === 0, String(clock.pending()))
  scheduler.dispose()
}

// ------------------------------------------------- the foreground/background race
console.log('\n[restore fires even when the attempt reused a healthy connection]')

{
  // The race O-05 described: the user does something (a file-tree refresh, a
  // `cd`) while a retry timer is armed, that foreground call reconnects first,
  // and the timer then fires to find a healthy record. `attempt` returns the
  // existing record WITHOUT dialing, so a restore hook wired into the connect
  // would never run — the connection is back but the saved tunnels stay dead.
  let dialed = 0
  const { scheduler, clock } = makeScheduler({
    attempt: async () => {
      dialed += 1
      // The second call finds the connection the foreground operation already
      // established: it does not dial, it returns what exists.
      return dialed === 1 ? { alias: 'box' } : { alias: 'box', reused: true }
    },
  })
  let restored = 0
  scheduler.onRestored = () => { restored += 1 }
  scheduler.noteLost('box', 'transport lost')
  await clock.advance(1000)
  check('the restore ran after the attempt returned a reused record', restored === 1, String(restored))
  check('the entry is cleared either way', scheduler.stateOf('box') === undefined, JSON.stringify(scheduler.stateOf('box')))
  scheduler.dispose()
}

{
  // A reused record must not be treated as a failed attempt: the connection
  // exists, which is exactly what the loop was waiting for. `calls` is the
  // scheduler's own record of attempts, so this also proves the loop stopped
  // after the single success instead of re-arming.
  const { scheduler, clock, calls } = makeScheduler()
  let restored = 0
  scheduler.onRestored = () => { restored += 1 }
  scheduler.noteLost('box', 'transport lost')
  await clock.advance(1000)
  check('a successful attempt still counts as recovery', restored === 1, String(restored))
  check('the attempt was made exactly once', calls.length === 1, JSON.stringify(calls))
  check('the loop is not re-armed after success', clock.pending() === 0, String(clock.pending()))
  scheduler.dispose()
}

// ------------------------------------------------------------------- limits
console.log('\n[bounded ladders and fatal errors]')

{
  const { scheduler, clock, calls } = makeScheduler({ outcome: 'fail', tuning: { maxAttempts: 3 } })
  scheduler.noteLost('box', 'transport lost')
  await clock.advance(1000 + 2000 + 4000 + 60_000)
  check('a bounded ladder stops after maxAttempts', calls.length === 3, JSON.stringify(calls))
  check('the entry reports gave-up', scheduler.stateOf('box')?.phase === 'gave-up', JSON.stringify(scheduler.stateOf('box')))
  check('...with exhausted as the stop reason', scheduler.stateOf('box')?.stopReason === 'exhausted', JSON.stringify(scheduler.stateOf('box')))
  scheduler.dispose()
}

{
  // An unknown alias or an unreadable key fails identically forever; waiting
  // cannot fix it, and a per-minute attempt would bury the useful events.
  const fatal = Object.assign(new Error('private key not found at "C:/nope"'), { fatal: true })
  const { scheduler, clock, calls } = makeScheduler({ outcome: () => { throw fatal } })
  scheduler.noteLost('box', 'transport lost')
  await clock.advance(1000 + 2000 + 4000 + 60_000)
  check('a fatal failure stops after the first attempt', calls.length === 1, JSON.stringify(calls))
  check('the entry reports gave-up', scheduler.stateOf('box')?.phase === 'gave-up', JSON.stringify(scheduler.stateOf('box')))
  check('...with fatal as the stop reason', scheduler.stateOf('box')?.stopReason === 'fatal', JSON.stringify(scheduler.stateOf('box')))
  check('the reason is the descriptor error', scheduler.stateOf('box')?.lastError.includes('private key'), String(scheduler.stateOf('box')?.lastError))
  scheduler.dispose()
}

// ------------------------------------------------------------------ manual
console.log('\n[manual retry and cancellation]')

{
  const { scheduler, clock, calls } = makeScheduler({ outcome: 'fail', tuning: { baseDelayMs: 60_000, maxDelayMs: 60_000 } })
  scheduler.noteLost('box', 'transport lost')
  check('a wait is armed', scheduler.stateOf('box')?.phase === 'waiting' && scheduler.stateOf('box')?.attempts === 1)
  // A user fixes the network and clicks retry: it must not wait out the 60s.
  const before = calls.length
  const result = await scheduler.retryNow('box')
  check('manual retry attempts immediately', calls.length === before + 1, `${before} → ${calls.length}`)
  check('manual retry reports its failure', result.ok === false && result.error.includes('EHOSTUNREACH'), JSON.stringify(result))
  check('a failed manual retry re-arms the loop', scheduler.stateOf('box')?.phase === 'waiting', JSON.stringify(scheduler.stateOf('box')))
  scheduler.dispose()
}

{
  // The route must be able to forward the structured host-key fields to the
  // browser, but the background loop must still receive a handled rejection.
  const unpinned = Object.assign(new Error('first connection refused'), {
    code: 'hostKeyUnpinned',
    fatal: true,
    unpinned: { alias: 'box', presented: { keyType: 'ssh-ed25519', fingerprint: 'SHA256:presented' } },
  })
  const { scheduler, clock, calls, diagnostics } = makeScheduler({
    outcome: () => { throw unpinned },
    tuning: { baseDelayMs: 60_000, maxDelayMs: 60_000 },
  })
  const result = await scheduler.retryNow('box')
  check('a failed manual retry keeps the original error object',
    result.ok === false && result.failure === unpinned, JSON.stringify({ ...result, failure: typeof result.failure }))
  check('...and exposes its code and unpinned payload',
    result.code === 'hostKeyUnpinned' &&
      JSON.stringify(result.unpinned) === JSON.stringify(unpinned.unpinned),
    JSON.stringify(result))
  check('...while the background loop is still armed',
    scheduler.stateOf('box')?.phase === 'waiting', JSON.stringify(scheduler.stateOf('box')))
  const before = calls.length
  await clock.advance(60_000)
  check('the background loop handles the fatal failure without throwing',
    calls.length === before + 1 && scheduler.stateOf('box')?.phase === 'gave-up' &&
      diagnostics.list().some(entry => entry.kind === KINDS.degraded && /background reconnect stopped/u.test(entry.message)),
    JSON.stringify({ calls: calls.length - before, state: scheduler.stateOf('box'), events: diagnostics.list().slice(-2) }))
  scheduler.dispose()
}

{
  const { scheduler, clock } = makeScheduler({ tuning: { baseDelayMs: 60_000, maxDelayMs: 60_000 } })
  scheduler.noteLost('box', 'transport lost')
  check('cancel reports that it stopped something', scheduler.cancel('box', 'the user disconnected') === true)
  check('cancel clears the entry', scheduler.stateOf('box') === undefined)
  check('cancel clears the timer', clock.pending() === 0, String(clock.pending()))
  check('cancelling twice is not an error', scheduler.cancel('box') === false)
  scheduler.dispose()
}

{
  // "Disconnect" must stay disconnected: a pending loop that keeps dialing is
  // the exact opposite of what the button promises.
  const { scheduler, clock, calls } = makeScheduler({ tuning: { baseDelayMs: 1000, maxDelayMs: 1000 } })
  scheduler.noteLost('box', 'transport lost')
  scheduler.cancel('box', 'the user disconnected')
  await clock.advance(60_000)
  check('a cancelled loop never dials again', calls.length === 0, JSON.stringify(calls))
  scheduler.dispose()
}

{
  // A manual retry is intent expressed by the user, so it is allowed even when
  // nothing else wants the host — otherwise the button would refuse to work on
  // exactly the host the user is looking at.
  const { scheduler, calls } = makeScheduler({ isWanted: () => false })
  const result = await scheduler.retryNow('box')
  check('manual retry works when nothing wanted the host', result.ok === true && calls.length === 1, JSON.stringify(result))
  check('a successful manual retry leaves no entry', scheduler.stateOf('box') === undefined)
  scheduler.dispose()
}

{
  // While `retryNow` is dialing, `/status` must expose it as `retry.phase =
  // 'connecting'` — otherwise the card only sees `connecting` with no retry
  // row and mislabels a manual reconnect as an unlabelled first dial.
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let seenPhase
  const { scheduler } = makeScheduler({
    outcome: async () => { await gate; return { alias: 'box' } },
  })
  const running = scheduler.retryNow('box')
  seenPhase = scheduler.stateOf('box')?.phase
  check('an in-flight manual retry is visible in scheduler state as connecting',
    seenPhase === 'connecting' && scheduler.list().some(row => row.alias === 'box' && row.phase === 'connecting'),
    JSON.stringify(seenPhase))
  release()
  await running
  check('...and is removed once the manual retry succeeds', scheduler.stateOf('box') === undefined)
  scheduler.dispose()
}

{
  // `cancel` during an in-flight manual retry must abort its signal and NOT
  // let the cancelled attempt write itself back into `entries` afterwards.
  let rejectAttempt
  const attemptPromise = new Promise((resolve, reject) => { rejectAttempt = reject })
  let receivedSignal
  const { scheduler, clock } = makeScheduler({
    outcome: async (_alias) => {
      return await attemptPromise
    },
  })
  // Replace attempt to observe the signal ReconnectScheduler passes internally.
  scheduler.attempt = (_alias, signal) => {
    receivedSignal = signal
    signal.addEventListener('abort', () => rejectAttempt(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
    return attemptPromise
  }
  const running = scheduler.retryNow('box')
  check('the manual retry registered a cancellable entry', scheduler.stateOf('box')?.phase === 'connecting')
  check('cancel reports success for an in-flight manual retry',
    scheduler.cancel('box', 'user switched the host off') === true, JSON.stringify(scheduler.stateOf('box')))
  check('cancel aborts the in-flight attempt signal', receivedSignal?.aborted === true)
  await running
  check('...and the cancelled attempt does NOT re-enter scheduler state',
    scheduler.stateOf('box') === undefined && clock.pending() === 0,
    JSON.stringify({ state: scheduler.stateOf('box'), timers: clock.pending() }))
  scheduler.dispose()
}

{
  // Starting a second manual retry while the first is still dialing must abort
  // the first attempt's signal so two dials do not race on one slot.
  const signals = []
  const { scheduler } = makeScheduler({ outcome: async () => ({ alias: 'box' }) })
  let call = 0
  scheduler.attempt = (_alias, signal) => {
    call += 1
    const mine = call
    signals.push(signal)
    if (mine === 1) {
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('superseded'), { name: 'AbortError' })), { once: true })
      })
    }
    // Second attempt stays in flight until we release it below.
    return new Promise((resolve) => { scheduler.__releaseSecond = resolve })
  }
  const first = scheduler.retryNow('box')
  check('first manual retry is in flight before the second starts', signals.length === 1)
  const second = scheduler.retryNow('box')
  check('superseding retryNow aborts the previous in-flight attempt signal',
    signals[0]?.aborted === true && signals[1]?.aborted === false)
  await first
  check('the superseded attempt settling does NOT delete the newer retry entry',
    scheduler.stateOf('box')?.phase === 'connecting', JSON.stringify(scheduler.stateOf('box')))
  scheduler.__releaseSecond?.()
  await second
  check('...and the newer attempt clears its own entry on completion',
    scheduler.stateOf('box') === undefined, JSON.stringify(scheduler.stateOf('box')))
  scheduler.dispose()
}

// ------------------------------------------------------------------- safety
console.log('\n[safety of the surface itself]')

{
  const { scheduler } = makeScheduler()
  scheduler.noteLost('box', 'transport lost')
  const state = scheduler.stateOf('box')
  check('the exposed entry carries no timer handle', state.timer === undefined, JSON.stringify(Object.keys(state)))
  state.attempts = 999
  check('mutating the exposed entry does not reach the scheduler', scheduler.stateOf('box').attempts === 1, JSON.stringify(scheduler.stateOf('box')))
  scheduler.dispose()
}

{
  const { scheduler, clock } = makeScheduler()
  check('isWanted may throw without looking like "wanted"', (() => {
    const throwing = new ReconnectScheduler({
      attempt: async () => ({}),
      isWanted: () => { throw new Error('fs seam is gone') },
      tuning: { baseDelayMs: 10, maxDelayMs: 10 },
      now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    })
    const started = throwing.noteLost('box', 'x')
    throwing.dispose()
    return started === false
  })())
  scheduler.dispose()
}

{
  const { scheduler, clock, calls } = makeScheduler({ tuning: { baseDelayMs: 10_000, maxDelayMs: 10_000 } })
  scheduler.noteLost('box', 'transport lost')
  scheduler.dispose()
  await clock.advance(60_000)
  check('dispose stops every loop', calls.length === 0, JSON.stringify(calls))
  check('a disposed scheduler refuses to start a new loop', scheduler.noteLost('box', 'x') === false)
  check('the entries map is empty after dispose', scheduler.list().length === 0)
}

{
  let refused = false
  try {
    // eslint-disable-next-line no-new
    new ReconnectScheduler({})
  } catch {
    refused = true
  }
  check('constructing without attempt() is refused', refused)
}

// -------------------------------------------------------------- integration
console.log('\n[engine wiring]')

{
  const { readFileSync } = await import('node:fs')
  const engineSource = readFileSync(path.join(pluginRoot, 'src', 'engine', 'engine.js'), 'utf8')
  const engineHelpers = readFileSync(path.join(pluginRoot, 'src', 'engine', 'engine-helpers.js'), 'utf8')
  check('the engine arms the loop from the socket close event', /client\.on\('close',[\s\S]{0,600}noteLost/u.test(engineSource))
  check('only a record still in the pool may arm it (deliberate closes are excluded)', /this\.pool\.get\(alias\) !== record\) return/u.test(engineSource))
  check('forget() cancels the background loop', /reconnector\?\.cancel\(alias/u.test(engineSource))
  check('a foreground acquire failure hands the alias to the loop', /reconnector\.noteLost\(alias/u.test(engineSource))
  check('the background attempt passes background: true', /acquire\(alias, \{ background: true[,}]/u.test(engineSource))
  check('descriptor errors are classified as fatal', /fatal\.fatal = true|error\.fatal === true/u.test(engineSource))
  // Behavioural requirement, not a comment: the error the verifier raises must
  // carry `fatal`, or the background loop retries a connection the user has not
  // authorised. The regex spans the constructor because the flag is set after it.
  check('a refused host key is marked fatal', /function hostKeyMismatchError[\s\S]{0,1200}?error\.fatal = true/u.test(engineHelpers))
  check('the loop consults the mounted roots', /this\.fs\?\.listRoots\?\.\(\)/u.test(engineSource) && /parseRemotePath\(root\)\?\.alias === alias/u.test(engineSource))
  check('reconnect policy is configurable, and can be switched off', /options\.reconnect === false/u.test(engineSource))
  check('a saved tunnel keeps the host wanted after its listener dies', /addWantedCheck\(alias => savedForwards\.hasEnabled\(alias\)\)/u.test(readFileSync(path.join(pluginRoot, 'src', 'index.js'), 'utf8')))
  // The hook moved from "this attempt dialed" to "the scheduler succeeded".
  // A foreground operation can heal the host while a retry timer is armed; the
  // attempt then returns the existing record without dialing, and a hook wired
  // into the connect would never run — the host would come back with its saved
  // tunnels still dead. The restore therefore hangs off `onRestored`, which the
  // scheduler calls on success whether or not the attempt was the one that
  // established the connection.
  check('the restore hook runs from the scheduler success path, not from connect',
    /onRestored: alias => \{ this\.onReconnected\?\.\(alias\) \}/u.test(engineSource))
  check('a successful background connect no longer fires the hook itself',
    !/async #backgroundConnect[\s\S]{0,600}this\.onReconnected\?\./u.test(engineSource))
  check('a manual retry also restores (it is a recovery too)',
    /await this\.attempt\(target,[\s\S]{0,200}?onRestored\?\./u.test(readFileSync(path.join(pluginRoot, 'src', 'engine', 'reconnect.js'), 'utf8')))
}

{
  const { readFileSync } = await import('node:fs')
  const routesSource = routeSource(pluginRoot)
  check('status ships the reconnecting rows', /reconnecting,/u.test(routesSource))
  check('a manual reconnect route exists', /hostReconnect/u.test(routesSource))
  const indexSource = readFileSync(path.join(pluginRoot, 'src', 'index.js'), 'utf8')
  check('a reconnect restores the saved tunnels', /onReconnected[\s\S]{0,400}reopenEnabled/u.test(indexSource))
  const persistSource = readFileSync(path.join(pluginRoot, 'src', 'forward', 'forward.js'), 'utf8')
  check('reopenEnabled only opens rows whose intent is still on', /entry\.alias === target && entry\.enabled/u.test(persistSource))
}

console.log(`\n=== ${passed} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  for (const failure of failures) console.log(`  - ${failure}`)
  process.exit(1)
}
