/**
 * The leaf helpers every other module can reach for.
 *
 * Each was extracted because three or four modules had its own copy, so a bug
 * could only be fixed once. They share a file because they are the same kind of
 * thing: stateless, dependency-free, single-expression, called from 3+ modules.
 *
 * ## The boundary, which is the only way this becomes a junk drawer
 *
 * **Only stateless, dependency-free, single-expression functions that three or
 * more modules already call.** A helper that is used by one module stays in
 * that module; a helper that needs a `ctx`, a logger, a clock or a config
 * object is not a leaf and does not belong here. If a candidate fails the
 * second condition it stays where it is, even when it looks generic.
 *
 * @module @shiqyka/dsh-ssh-workspace/shared
 */

/**
 * Escape a literal for embedding in a RegExp source.
 *
 * Three modules had this, character for character, because three places build
 * a pattern out of user-controlled text: the `Include` glob expander, the
 * shell's completion marker, and the `Host` / `Match` pattern matcher. The
 * character class below is the standard one — every character that means
 * something to a RegExp parser outside a character class, plus the backslash.
 *
 * The `u` flag is on the class so that the pattern itself is validated as a
 * Unicode pattern; it does not change which characters are matched, and it
 * cannot, because the class is ASCII-only.
 *
 */
export function escapeRegExp (value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * A positive finite number, or the fallback.
 *
 * Every tuning value in this plugin comes from a JSON config file the user
 * edits by hand, so every one of them can be absent, a string, `null`, `NaN`
 * (which JSON cannot express but a JavaScript caller can), or negative. The
 * rule everywhere is the same: a value that is not usable falls back to the
 * documented default rather than being clamped into range, because clamping
 * turns a typo into a silently different policy.
 *
 * Delays and timeouts use this. Zero is rejected on purpose: a zero base delay
 * means "retry immediately", which for a reconnect loop is a busy-wait against
 * a server that just refused us.
 *
 * Two callers had byte-identical copies of this — the reconnect scheduler and
 * the watcher's retry policy — which is one copy too many for a rule that
 * decides how hard the plugin hammers a failing host.
 *
 * @param {number} fallback - used when the value is not a positive finite number.
 */
export function positive (value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * The one POSIX single-quoting implementation.
 *
 * Every remote command this plugin builds is assembled by string concatenation
 * and then handed to a shell on the far side of an SSH connection, so a value
 * that is not quoted is not "a path", it is shell source. This was implemented
 * four times before (in `engine.js`, `shell.js`, `patch-terminal.js` and, in
 * effect, wherever a caller inlined the same expression); a single copy means a
 * quoting bug can only be fixed once.
 *
 * The rule: wrap in single quotes, and close-reopen around each embedded single
 * quote. Single quotes are the only POSIX quoting form with no escape character
 * at all, which is why the literal `'` has to be spelled `'\''` — that is
 * `'…'` + `\'` + `'…'`, three tokens that the shell concatenates back into one
 * word. Nothing inside the quotes is interpreted: `$`, backticks, `\`, `;`,
 * newlines and globs are all literal.
 *
 */
export function shellQuote (value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

/**
 * Whether a string is a safe SSH host-key algorithm name.
 *
 * OpenSSH presents more than the classic `ssh-ed25519` / `ssh-rsa` names:
 * certificates end in `-cert-v01@openssh.com` and FIDO keys are
 * `sk-ssh-ed25519@openssh.com` or `sk-ecdsa-sha2-nistp256@openssh.com`, so an
 * alphabet without `@`, `.` or `+` refuses the very keys servers use today.
 * The characters here are the ones algorithm names use, while whitespace,
 * control characters, `/` and `..` are rejected so the value can be used in
 * diagnostics and stored safely without becoming a path or a format string.
 *
 * @param {unknown} value - the key type as presented by the server.
 * @returns {boolean} true when it is a safe, bounded algorithm name.
 */
export function isValidHostKeyType (value) {
  return typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9@._+-]{0,127}$/u.test(value) &&
    !value.includes('..')
}
