/**
 * The plugin's own registry of remote work that is still running.
 *
 * ## Why this exists at all
 *
 * The plugin can leave three kinds of work running on a host: a background
 * `ssh_workspace_exec`, a persistent-shell run whose command backgrounded its
 * own children (`cmd &`), and a run that outlived its caller. Before this
 * module, none of them could be listed — "what is this host doing for me right
 * now" had no answer outside the log of what already finished.
 *
 * ## What it deliberately does NOT do
 *
 * It does not merge, wrap or proxy the HOST's own jobs registry (`ctx.jobs`).
 * That registry already owns background process handles, cancel buttons and
 * output rings; keeping a second view of the same truth here would go stale in
 * exactly the moments the panel is opened. This one lists only channels the
 * plugin itself opened, and says so in the UI.
 *
 * ## The three states that are not "done"
 *
 *   - `aborted`: the user terminated it, or the host was switched off. We know
 *     the channel was told to stop.
 *   - `unknown`: the transport went away while the command was running. The
 *     remote side may or may not have completed it — writing "stopped" here
 *     would be a promise this plugin cannot keep (its own exec contract says
 *     the same).
 *   - `running`: still in flight as far as the plugin knows.
 *
 * Entries are removed a minute after they end, so a panel opened later shows
 * what is live, not a scrollback of everything that ever ran. Retention is a
 * fixed constant, not a setting: it exists to let a `terminate` be observed, not
 * to be tuned.
 *
 * @module @shiqyka/dsh-ssh-workspace/engine/jobs
 */

import { redactCommand } from '../core/diagnostics.js'

/** How long (ms) a finished job stays listable, so its end state is observable. */
export const JOB_RETENTION_MS = 60_000

/** Bytes of output tail kept per job. Never written to disk. */
export const JOB_TAIL_BYTES = 8 * 1024

/** Upper bound on the stored command text; the panel truncates again for display. */
export const JOB_COMMAND_CHARS = 400

/** The kinds of channel this registry knows. */
export const JOB_KINDS = Object.freeze(['exec', 'background', 'shell-job'])

/** The states a job can be in, and the only spellings the panel translates. */
export const JOB_STATES = Object.freeze(['running', 'done', 'aborted', 'unknown'])

/**
 * Keep a trailing window of text, by bytes, without holding the whole stream.
 *
 * The reason for a byte window rather than a line ring: a command that never
 * prints a newline (`printf`, a progress bar, a curl that trickles) would leave
 * the ring empty forever, and the panel would say "no output" about a process
 * that is clearly printing.
 *
 * @param {string} previous - the current tail.
 * @param {string} chunk - newly arrived text.
 * @returns {string} the last JOB_TAIL_BYTES of their concatenation.
 */
export function tailWith (previous, chunk) {
  const combined = `${previous ?? ''}${chunk ?? ''}`
  if (combined.length <= JOB_TAIL_BYTES) return combined
  // Slice by characters, then step back to a boundary: a lone surrogate at the
  // cut would make JSON/HTML rendering produce a replacement character.
  let start = combined.length - JOB_TAIL_BYTES
  const code = combined.charCodeAt(start)
  if (code >= 0xDC00 && code <= 0xDFFF) start -= 1
  return combined.slice(start)
}

/**
 * One job, as the panel reads it. A plain object by design: `listFor()` returns
 * copies, so a caller cannot mutate the registry through what it was handed.
 */
export class RemoteJobRegistry {
  /**
   * @param {object} [options] - the registry's own knobs (tests shorten them).
   * @param {Function} [options.now] - clock, injected so retention is testable.
   * @param {number} [options.retentionMs] - how long an ended job stays listable.
   */
  constructor (options = {}) {
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.retentionMs = Number.isFinite(options.retentionMs) && options.retentionMs >= 0
      ? options.retentionMs
      : JOB_RETENTION_MS
    /** @type {Map<string, object>} id → entry */
    this.entries = new Map()
    this.sequence = 0
  }

  /**
   * Record one channel as running.
   *
   * @param {object} job - what the caller knows at start.
   * @param {string} job.alias - the host.
   * @param {'exec'|'background'|'shell-job'} job.kind - which surface opened it.
   * @param {string} job.command - the command as the caller wrote it (redacted here).
   * @param {Function} [job.abort] - how to cancel the channel.
   * @param {string} [job.id] - an id to reuse (tests).
   * @returns {string} the job id.
   */
  register (job) {
    this.#prune()
    this.sequence += 1
    const id = typeof job?.id === 'string' && job.id !== '' ? job.id : `job-${this.now().toString(36)}-${this.sequence}`
    this.entries.set(id, {
      id,
      alias: String(job?.alias ?? ''),
      kind: JOB_KINDS.includes(job?.kind) ? job.kind : 'exec',
      command: redactCommand(String(job?.command ?? '')).slice(0, JOB_COMMAND_CHARS),
      startedAt: this.now(),
      state: 'running',
      outputTail: '',
      abort: typeof job?.abort === 'function' ? job.abort : undefined,
      endedAt: undefined,
      exitCode: undefined,
      detail: undefined,
    })
    return id
  }

  /** Append output to a job's tail. Unknown ids are ignored (a late flush). */
  noteOutput (id, chunk) {
    const entry = this.entries.get(id)
    if (entry === undefined) return
    entry.outputTail = tailWith(entry.outputTail, chunk)
  }

  /**
   * Mark a job finished.
   *
   * A state other than `done` keeps whatever detail the caller passed, because
   * that sentence is the whole message: "connection lost, outcome unknown" is
   * not the same fact as "aborted", and the panel renders them differently.
   *
   * @param {string} id - the job.
   * @param {object} [end] - how it ended.
   */
  finish (id, end = {}) {
    const entry = this.entries.get(id)
    if (entry === undefined) return
    if (entry.state !== 'running') return
    entry.state = JOB_STATES.includes(end.state) && end.state !== 'running' ? end.state : 'done'
    entry.endedAt = this.now()
    if (Number.isFinite(end.exitCode)) entry.exitCode = end.exitCode
    if (typeof end.output === 'string' && end.output !== '') entry.outputTail = tailWith(entry.outputTail, end.output)
    if (typeof end.detail === 'string' && end.detail !== '') entry.detail = end.detail
    entry.abort = undefined
  }

  /**
   * The jobs for one host, or all of them, newest last.
   *
   * `alias === undefined` lists every host: the panel's section shows the whole
   * machine at a glance, while a per-host card would list one.
   */
  listFor (alias) {
    this.#prune()
    const rows = []
    for (const entry of this.entries.values()) {
      if (alias !== undefined && entry.alias !== alias) continue
      rows.push({
        id: entry.id,
        alias: entry.alias,
        kind: entry.kind,
        command: entry.command,
        startedAt: entry.startedAt,
        endedAt: entry.endedAt,
        state: entry.state,
        exitCode: entry.exitCode,
        detail: entry.detail,
        outputTail: entry.outputTail,
        // Terminating a finished job is meaningless, and a disabled button is
        // clearer than an error after the click.
        canTerminate: entry.state === 'running' && typeof entry.abort === 'function',
      })
    }
    return rows
  }

  /** One job by id, or undefined. */
  get (id) {
    this.#prune()
    return this.listFor().find(row => row.id === id)
  }

  /**
   * Ask one job to stop.
   *
   * The registry does not perform the kill itself: the channel owner knows how
   * its transport ends (an abort signal, a PTY write, a connection drop), and
   * duplicating that ladder here is how two implementations drift apart. The
   * owner's `abort` callback is the whole contract; the state is marked
   * optimistically so a panel that polls faster than the transport settles shows
   * "aborted" rather than "running" for a command the user already stopped.
   *
   * @returns {boolean} whether a running job was asked to stop.
   */
  terminate (id) {
    const entry = this.entries.get(id)
    if (entry === undefined || entry.state !== 'running' || typeof entry.abort !== 'function') return false
    try {
      entry.abort()
    } catch {
      // A transport that is already gone refuses to abort; the state below is
      // still the right answer, and the settle path will overwrite it with the
      // truth if the abort did not take.
    }
    entry.state = 'aborted'
    entry.endedAt = this.now()
    entry.detail = 'terminated by the user'
    entry.abort = undefined
    return true
  }

  /**
   * Mark every job for one host with a terminal state.
   *
   * Used when the host is switched off (`aborted`: the plugin did it) and when
   * its connection is dropped (`unknown`: nobody knows what the remote side
   * finished). Keeping that distinction in one place is why the caller passes it
   * rather than this method guessing.
   */
  abortAlias (alias, state, detail) {
    let changed = 0
    for (const entry of this.entries.values()) {
      if (entry.alias !== alias || entry.state !== 'running') continue
      entry.state = state === 'unknown' ? 'unknown' : 'aborted'
      entry.endedAt = this.now()
      if (typeof detail === 'string' && detail !== '') entry.detail = detail
      entry.abort = undefined
      changed += 1
    }
    return changed
  }

  /** Drop every job for one host (a forgotten host, or a test cleanup). */
  clearAlias (alias) {
    let removed = 0
    for (const [id, entry] of this.entries) {
      if (entry.alias !== alias) continue
      this.entries.delete(id)
      removed += 1
    }
    return removed
  }

  /** How many entries are held right now (tests and diagnostics). */
  get size () {
    this.#prune()
    return this.entries.size
  }

  /** Remove entries that ended longer than the retention window ago. */
  #prune () {
    const cutoff = this.now() - this.retentionMs
    for (const [id, entry] of this.entries) {
      if (entry.state === 'running') continue
      if (entry.endedAt !== undefined && entry.endedAt <= cutoff) this.entries.delete(id)
    }
  }
}
