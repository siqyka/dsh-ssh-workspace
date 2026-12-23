/**
 * A byte-counted tail window for remote command output.
 *
 * Callers hold LOGICAL BYTE offsets, not character offsets: a Chinese or emoji
 * chunk read as UTF-16 units would make the next incremental read slice at the
 * wrong place. The window keeps whole chunks, reports whether anything before
 * the retained window was evicted, and never lets the cached join go stale.
 *
 * It is deliberately dependency-free (no DOM, no clock) so the shell and
 * subprocess bridges share one implementation and one set of tests.
 *
 * @module @shiqyka/dsh-ssh-workspace/core/byte-window
 */

/**
 * OutputCollector-shaped byte tail: keeps at most `maxBytes` of the newest
 * output (dropping whole chunks from the head), answers `readFrom(fromByte)`
 * with the retained text plus a `lossy` flag, and mirrors `finalize`/`seal`.
 * An unbounded window (no declared `maxBytes`) never drops.
 */
export class ByteWindow {
  /**
   * @param {number | undefined} maxBytes - retained-byte cap.
   */
  constructor (maxBytes) {
    this.cap = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : Infinity
    this.chunks = []
    this.bytes = 0
    this.total = 0
    this.dropped = false
    this.sealed = false
    /**
     * Cached `Buffer.concat(this.chunks)`, rebuilt only after a `push` that
     * actually changed the retained window.
     *
     * @type {Buffer | undefined}
     */
    this.joined = undefined
  }

  /** Append a chunk, evicting whole chunks from the head once over cap. */
  push (chunk) {
    if (this.sealed) return
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
    if (buffer.length === 0) return
    this.chunks.push(buffer)
    this.bytes += buffer.length
    this.total += buffer.length
    while (this.bytes > this.cap && this.chunks.length > 1) {
      const evicted = this.chunks.shift()
      this.bytes -= evicted.length
      this.dropped = true
    }
    // The retained bytes changed, so the join is stale from here on.
    this.joined = undefined
  }

  /**
   * The retained window as one buffer.
   *
   * `readFrom` and `finalize` both need the whole window, and a `tail -f`-style
   * consumer reads it far more often than output arrives. Concatenating on
   * every call made each read O(total retained) for a buffer that had not
   * changed in between; the join is cached and invalidated by {@link push}.
   */
  #joined () {
    if (this.joined === undefined) this.joined = Buffer.concat(this.chunks)
    return this.joined
  }

  /**
   * Read from a byte offset without consuming.
   *
   * @param {number} fromByte - logical byte offset into the stream.
   */
  readFrom (fromByte) {
    const start = Number.isFinite(fromByte) ? Math.max(0, Math.min(fromByte, this.total)) : 0
    const windowStart = this.total - this.bytes
    const sliceFrom = Math.max(start, windowStart) - windowStart
    const buffer = this.#joined()
    return {
      text: buffer.subarray(sliceFrom).toString('utf8'),
      nextOffset: this.total,
      lossy: start < windowStart,
    }
  }

  /** The foreground projection of this stream. */
  finalize () {
    return { text: this.#joined().toString('utf8'), truncated: this.dropped }
  }

  /** Stop accepting further output. */
  seal () {
    this.sealed = true
  }
}
