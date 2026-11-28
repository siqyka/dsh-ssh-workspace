/**
 * The push-watch backends, and the chain that picks one.
 *
 * ## Why a chain instead of a boolean
 *
 * The watcher used to ask one question — "does this host have `inotifywait`?" —
 * and everything that answered no got the poller. `inotifywait` exists on Linux
 * and essentially nowhere else, so macOS and the BSDs were polling by default:
 * a few seconds behind, and blind to two rewrites of the same length inside one
 * mtime tick. That is a Linux assumption wearing a capability check.
 *
 * So the decision is a CHAIN, in preference order, and the first backend that
 * is both present and able to start wins. Adding a backend means adding a table
 * row, not another branch in `remote-watch.js`.
 *
 * ## What a backend is, and what it is not
 *
 * A backend here is deliberately a DATA description — how to ask for events, and
 * how to turn its byte stream into "something changed". The lifecycle (opening
 * the channel, proving it is live, reporting a later death) is the same for all
 * of them and stays in `remote-watch.js`; duplicating it per backend is how the
 * two copies drift.
 *
 * `parse` is the one behavioural difference that matters:
 *
 * - `inotifywait` prints one line per event. Its `--format 'dsh-change'` gives a
 *   literal marker, which is what lets a chunk be split without trusting any
 *   other part of the line.
 * - `fswatch -0` prints NUL-separated paths. Its records have no marker, so a
 *   complete record is exactly "a NUL arrived": anything after the last NUL is
 *   an event still in flight.
 *
 * ## Version skew
 *
 * `fswatch` gained `-0` / `--event` at different points across releases, and a
 * host can have an old one. This module does NOT try to detect that: it returns
 * a command, the channel start either succeeds or fails within the existing
 * setup grace, and a failure falls back to the poller silently — the same
 * semantics `inotifywait` already had. Guessing a version from a string would
 * be a second source of truth about the host.
 *
 * @module @shiqyka/dsh-ssh-workspace/watch-backends
 */

/**
 * One push backend.
 *
 * @typedef {object} WatchBackend
 * @property {string} name - as named in diagnostics.
 * @property {string} tool - the executable the probe asks about.
 * @property {(capabilities: Record<string, boolean|undefined>) => boolean} available -
 *   whether the probe says this host has the tool.
 * @property {(target: {quoted: string, isDirectory: boolean}) => string} command -
 *   the shell command that streams events for `target`.
 * @property {'marker'|'nul'} parse - how {@link takeWatchEvent} reads the stream.
 * @property {string} [marker] - the literal that delimits one event, for `marker`.
 */

/**
 * The chain, in preference order.
 *
 * `inotifywait` first even when a Linux host also has `fswatch`: it is the
 * backend that has been in production here longest, its event semantics are the
 * ones `watch-smoke` pins, and switching a working host to a different tool
 * would buy nothing.
 *
 * @type {ReadonlyArray<WatchBackend>}
 */
export const WATCH_BACKENDS = Object.freeze([
  {
    name: 'inotifywait',
    tool: 'inotifywait',
    available: capabilities => capabilities?.inotifywait === true,
    command: ({ quoted, isDirectory }) => {
      const flags = isDirectory ? '-m -r' : '-m'
      // `-r` only helps a directory; inotifywait rejects it on a file target.
      return `inotifywait ${flags} -e create,modify,delete,move,attrib --format 'dsh-change' ${quoted} 2>/dev/null`
    },
    parse: 'marker',
    marker: 'dsh-change',
  },
  {
    name: 'fswatch',
    tool: 'fswatch',
    available: capabilities => capabilities?.fswatch === true,
    command: ({ quoted, isDirectory }) => {
      // fswatch recurses into a directory by default and needs `--file` to watch
      // a single file. `-0` makes the record separator NUL so a path containing
      // a newline is still one record.
      const scope = isDirectory ? '' : '--file '
      return `fswatch -0 ${scope}--event created --event updated --event removed --event renamed ${quoted} 2>/dev/null`
    },
    parse: 'nul',
  },
])

/**
 * The first backend this host can actually use, or undefined for polling.
 *
 * Unknown (`undefined`) capabilities are NOT treated as present: a probe that
 * could not answer must not cause a channel spawn per watched target.
 *
 * @param {Record<string, boolean|undefined>} capabilities - the probe's answer.
 * @returns {WatchBackend|undefined} the chosen backend.
 */
export function chooseWatchBackend (capabilities) {
  return WATCH_BACKENDS.find(backend => backend.available(capabilities) === true)
}

/**
 * Consume one chunk of a push backend's stream.
 *
 * Returns whether at least one complete event arrived, plus whatever has to be
 * kept for the next chunk. A partial record is NOT an event: reporting on
 * something that has not been delimited yet is how a half-read path becomes a
 * refresh storm.
 *
 * For `marker` backends a chunk may hold several markers; they are one change as
 * far as a consumer is concerned, which is also what keeps a burst from
 * scheduling thousands of refreshes. The text after the last marker is kept —
 * a marker split across two chunks must not be reported twice.
 *
 * @param {WatchBackend} backend - the backend that produced the chunk.
 * @param {string} buffered - text kept from previous chunks plus this one.
 * @returns {{changed: boolean, rest: string}} whether to notify, and what to keep.
 */
export function takeWatchEvent (backend, buffered) {
  if (backend.parse === 'nul') {
    const last = buffered.lastIndexOf('\u0000')
    if (last < 0) return { changed: false, rest: buffered }
    // Every complete record is one event; a path may itself contain newlines.
    return { changed: true, rest: buffered.slice(last + 1) }
  }
  const marker = backend.marker ?? 'dsh-change'
  const last = buffered.lastIndexOf(marker)
  if (last < 0) return { changed: false, rest: buffered }
  let rest = buffered.slice(last + marker.length)
  // `inotifywait --format` terminates each event with a newline; it belongs to
  // the completed record, not to the next one. Leaving it in would accumulate
  // one stray character per event for as long as the channel lives.
  if (rest.startsWith('\r\n')) rest = rest.slice(2)
  else if (rest.startsWith('\n')) rest = rest.slice(1)
  return { changed: true, rest }
}

/**
 * The names of every backend, for documentation and tests.
 *
 * @returns {string[]} backend names in preference order.
 */
export function watchBackendNames () {
  return WATCH_BACKENDS.map(backend => backend.name)
}
