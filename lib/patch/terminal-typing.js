const TYPED_LINE_CHARS = 400;
const ENTER = /* @__PURE__ */ new Set(["\r", "\n"]);
const BACKSPACE = /* @__PURE__ */ new Set(["", "\b"]);
const KILL_LINE = "";
const INTERRUPT = "";
const ESCAPE = "\x1B";
class TerminalTyping {
  /**
   * @param {object} options
   * @param {(line: string) => void} options.onCommit - called with one finished line.
   */
  constructor(options) {
    this.onCommit = options?.onCommit;
    this.buffer = "";
    this.escape = 0;
  }
  /**
   * Feed one chunk of input bytes.
   *
   * @param {Buffer|string} chunk - raw terminal input.
   */
  feed(chunk) {
    try {
      const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk ?? "");
      for (const char of text) this.#char(char);
    } catch {
    }
  }
  #char(char) {
    if (this.escape !== 0) {
      if (this.escape === 1) {
        if (char === "\x1B") return;
        if (char === "[" || char === "O") {
          this.escape = 2;
          return;
        }
        if (char === "]") {
          this.escape = 3;
          return;
        }
        this.escape = 0;
        return;
      }
      if (this.escape === 2) {
        const code2 = char.charCodeAt(0);
        if (code2 >= 64 && code2 <= 126) this.escape = 0;
        return;
      }
      if (char === "\x07") {
        this.escape = 0;
        return;
      }
      if (char === "\x1B") {
        this.escape = 1;
        return;
      }
      return;
    }
    if (char === ESCAPE) {
      this.escape = 1;
      return;
    }
    if (ENTER.has(char)) {
      const line = this.buffer.trim();
      this.buffer = "";
      if (line !== "" && typeof this.onCommit === "function") {
        try {
          this.onCommit(line.slice(0, TYPED_LINE_CHARS));
        } catch {
        }
      }
      return;
    }
    if (BACKSPACE.has(char)) {
      this.buffer = this.buffer.slice(0, -1);
      return;
    }
    if (char === KILL_LINE || char === INTERRUPT) {
      this.buffer = "";
      return;
    }
    const code = char.charCodeAt(0);
    if (code < 32) return;
    if (this.buffer.length < TYPED_LINE_CHARS) this.buffer += char;
  }
  /** Drop the pending line (the terminal ended). */
  reset() {
    this.buffer = "";
    this.escape = 0;
  }
}
export {
  TYPED_LINE_CHARS,
  TerminalTyping
};
