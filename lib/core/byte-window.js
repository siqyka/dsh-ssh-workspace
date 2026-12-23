class ByteWindow {
  /**
   * @param {number | undefined} maxBytes - retained-byte cap.
   */
  constructor(maxBytes) {
    this.cap = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : Infinity;
    this.chunks = [];
    this.bytes = 0;
    this.total = 0;
    this.dropped = false;
    this.sealed = false;
    this.joined = void 0;
  }
  /** Append a chunk, evicting whole chunks from the head once over cap. */
  push(chunk) {
    if (this.sealed) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
    if (buffer.length === 0) return;
    this.chunks.push(buffer);
    this.bytes += buffer.length;
    this.total += buffer.length;
    while (this.bytes > this.cap && this.chunks.length > 1) {
      const evicted = this.chunks.shift();
      this.bytes -= evicted.length;
      this.dropped = true;
    }
    this.joined = void 0;
  }
  /**
   * The retained window as one buffer.
   *
   * `readFrom` and `finalize` both need the whole window, and a `tail -f`-style
   * consumer reads it far more often than output arrives. Concatenating on
   * every call made each read O(total retained) for a buffer that had not
   * changed in between; the join is cached and invalidated by {@link push}.
   */
  #joined() {
    if (this.joined === void 0) this.joined = Buffer.concat(this.chunks);
    return this.joined;
  }
  /**
   * Read from a byte offset without consuming.
   *
   * @param {number} fromByte - logical byte offset into the stream.
   */
  readFrom(fromByte) {
    const start = Number.isFinite(fromByte) ? Math.max(0, Math.min(fromByte, this.total)) : 0;
    const windowStart = this.total - this.bytes;
    const sliceFrom = Math.max(start, windowStart) - windowStart;
    const buffer = this.#joined();
    return {
      text: buffer.subarray(sliceFrom).toString("utf8"),
      nextOffset: this.total,
      lossy: start < windowStart
    };
  }
  /** The foreground projection of this stream. */
  finalize() {
    return { text: this.#joined().toString("utf8"), truncated: this.dropped };
  }
  /** Stop accepting further output. */
  seal() {
    this.sealed = true;
  }
}
export {
  ByteWindow
};
