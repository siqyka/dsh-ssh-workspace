const CAPACITY = 40;
const SCHEMA_VERSION = 1;
const KINDS = Object.freeze({
  connect: "connect",
  disconnect: "disconnect",
  reconnect: "reconnect",
  degraded: "degraded",
  forward: "forward",
  /**
   * The fate of an upstream workaround (see patch-projection.js). Exists as its
   * own kind because it is the ONE signal whose whole purpose is to be noticed:
   * "upstream fixed it, delete the patch" is a message that must not be lost,
   * and `ctx.logger` cannot deliver it in this deployment.
   */
  upstream: "upstream",
  /**
   * The fate of one host SEAM the plugin takes over (`lib/patch-*.js`).
   *
   * Distinct from `upstream` on purpose: `upstream` answers "can this workaround
   * be deleted?", which is a question about the HOST having moved on. This one
   * answers "did the takeover actually happen?", which is a question about THIS
   * plugin — and the two failure modes look nothing alike. A seam that was
   * absent (`ctx.sandbox` is not mounted in an unsandboxed composition) is
   * ordinary; a seam whose install threw (the Host renamed the method we wrap)
   * silently disables a documented feature while `ctx.logger` swallows the
   * complaint, which is exactly the case worth an event.
   */
  seam: "seam",
  /**
   * The outcome of the session-ownership compensation (see `ownership.js`).
   *
   * Its own kind because it is neither a connection event nor a degradation:
   * `attachSession` succeeded, sessions that had been silently dropped from a
   * remote workspace's accounting are back in the sidebar. That is a REPAIR,
   * and repairs are invisible — nobody notices the sessions that returned only
   * because nothing was said. The failure half stays in `degraded`, where a
   * stranded session belongs.
   */
  ownership: "ownership",
  /**
   * One completed remote-skills discovery pass.
   *
   * Its own kind because the count is the only place a user can see that a
   * remote host's skills were found at all: the catalog is otherwise invisible
   * (the Host renders it, this plugin never does), and "0 skills from box" is a
   * very different answer from "the root does not exist" — both of which look
   * like an empty list everywhere else.
   */
  remoteSkills: "remote-skills",
  /**
   * A connect attempt died before a usable connection existed.
   *
   * Its own kind — not squeezed into `connect`, which means "a connection now
   * exists" — so the status surfaces show the failure as its own transition.
   * The message names the host and the classified kind (see
   * `engine/connect-errors.js`), which is what makes "this host keeps failing
   * with timeout" answerable from the bounded log alone.
   */
  connectFailed: "connect-failed",
  /**
   * One save from the browser's file editor.
   *
   * Its own kind because it is the only record that a PERSON, not an agent,
   * changed a file through this plugin. The message carries the path, the byte
   * count and the outcome; it never carries the text. A log that quoted the
   * file it wrote would put a second copy of every saved secret into the
   * support bundle.
   */
  write: "write",
  /**
   * One host-key trust decision: a pending fingerprint captured, a key pinned
   * or forgotten, or a trust refused because no matching pending row exists.
   * Normal decisions stay out of `degraded` so the warning vocabulary keeps
   * meaning "something is wrong".
   */
  hostKey: "host-key"
});
class Diagnostics {
  /** @param {number} [capacity] - entries to keep (tests use a small one). */
  constructor(capacity = CAPACITY) {
    this.entries = [];
    this.capacity = Number.isInteger(capacity) && capacity > 0 ? capacity : CAPACITY;
    this.sequence = 0;
  }
  /**
   * Append one event.
   *
   * Never throws: a diagnostic that can fail the operation it is describing is
   * worse than no diagnostic, and every call site is inside a failure path.
   *
   * @param {string} kind - one of {@link KINDS}.
   */
  record(kind, message, detail = {}) {
    try {
      this.sequence += 1;
      const entry = { seq: this.sequence, at: Date.now(), kind: String(kind), message: String(message) };
      if (typeof detail.alias === "string" && detail.alias !== "") entry.alias = detail.alias;
      this.entries.push(entry);
      if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity);
    } catch {
    }
  }
  /**
   * The retained entries, oldest first.
   *
   * @param {number} [limit] - return at most this many, keeping the newest.
   * @returns {Array<object>} copies, so a caller cannot mutate the log.
   */
  list(limit) {
    const all = this.entries.map((entry) => ({ ...entry }));
    if (typeof limit === "number" && limit > 0) return all.slice(-limit);
    return all;
  }
  /**
   * A portable snapshot a user can copy into a bug report.
   *
   * Deliberately plain text, and deliberately redacted: the ring holds aliases
   * and error strings, and an error string can carry a private-key path or a
   * full remote path. Nothing is uploaded anywhere — `SECURITY.md` is explicit
   * that this plugin does not phone home, and a "copy diagnostics" button must
   * not become the exception.
   *
   * @param {{limit?: number, redact?: boolean}} [options] - how much, and whether to redact.
   */
  exportText(options = {}) {
    const limit = typeof options.limit === "number" && options.limit > 0 ? options.limit : CAPACITY;
    const redact = options.redact !== false;
    const entries = this.list(limit);
    const lines = [
      `schemaVersion: ${SCHEMA_VERSION}`,
      `entries: ${entries.length} of ${this.sequence} recorded`,
      ""
    ];
    for (const entry of entries) {
      const where = entry.alias === void 0 ? "" : ` [${redact ? maskAlias(entry.alias) : entry.alias}]`;
      lines.push(`#${entry.seq} ${new Date(entry.at).toISOString()} ${entry.kind}${where}`);
      lines.push(`  ${redact ? maskText(entry.message) : entry.message}`);
    }
    return lines.join("\n");
  }
  /** Drop everything (tests and a manual "clear" action). */
  clear() {
    this.entries.length = 0;
  }
}
const KEY_FILE = /([\\/][^\s'"]*[\\/])(?:id_(?:rsa|ed25519|ecdsa|dsa)|[^\s/'"\\]*\.(?:pem|key|p12|pfx|ppk))(?![\w-])/giu;
function maskAlias(alias) {
  const text = String(alias ?? "");
  if (text === "") return "?";
  if (text.length <= 3) return "*".repeat(text.length);
  return `${text.slice(0, 2)}***${text.slice(-1)}`;
}
function maskPath(text) {
  return maskText(text);
}
function maskText(text) {
  let out = String(text ?? "");
  out = out.replace(/(\/home\/)[^\s/]+/gu, "$1<user>");
  out = out.replace(/(\/Users\/)[^\s/]+/gu, "$1<user>");
  out = out.replace(/([A-Za-z]:\\Users\\)[^\s\\]+/gu, "$1<user>");
  out = out.replace(/([A-Za-z0-9._-]+)@([A-Za-z0-9._-]+:\d+)/gu, "<user>@$2");
  out = out.replace(KEY_FILE, "$1<key>");
  out = out.replace(/(password|passphrase)(\s*[=:]\s*)[^\s,'"}]+/giu, "$1$2<redacted>");
  return out;
}
function maskLine(text) {
  return maskText(String(text ?? "").replace(/\r?\n/gu, " "));
}
function redactCommand(command) {
  let text = String(command ?? "");
  text = text.replace(
    /([A-Za-z0-9_-]*(?:password|passwd|passphrase|secret|token|api[_-]?key))(\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;|&]+)/giu,
    (_match, name, separator) => `${name}${separator}<redacted>`
  );
  text = text.replace(
    /(--?(?:password|passwd|passphrase|token|api-key|apikey)[=\s])(?:"[^"]*"|'[^']*'|[^\s;|&]+)/giu,
    (_match, flag) => `${flag}<redacted>`
  );
  text = text.replace(
    /(authorization\s*:\s*)(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]+/giu,
    (_match, header) => `${header}<redacted>`
  );
  text = text.replace(
    /(authorization\s*:\s*)(?:"[^"]*"|'[^']*'|[^\s;|&]+)/giu,
    (_match, header) => `${header}<redacted>`
  );
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gu, "Bearer <redacted>");
  text = text.replace(
    /([?&](?:token|access_token|api_key|apikey|key|signature|sig)=)[^&\s]+/giu,
    (_match, prefix) => `${prefix}<redacted>`
  );
  return maskText(text);
}
export {
  CAPACITY,
  Diagnostics,
  KINDS,
  SCHEMA_VERSION,
  maskAlias,
  maskLine,
  maskPath,
  maskText,
  redactCommand
};
