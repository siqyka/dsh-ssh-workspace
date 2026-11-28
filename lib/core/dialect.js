/**
 * The remote dialect: how a command is spelled for the shell a host actually
 * runs.
 *
 * ## Why the assumption needed a name
 *
 * Every remote command path in this plugin was written for `sh`: `export A=b;`,
 * `cd 'path' && cmd`, `command -v rg`. That is correct on Linux and the BSDs and
 * simply wrong on a Windows OpenSSH host, where the default shell is `cmd` or
 * PowerShell and none of those constructs exist. The failure was silent in the
 * worst way — `command -v` answered nothing, so a Windows host was reported as
 * missing every tool and told to `apt install ripgrep`.
 *
 * So the assumption is now a value with two implementations, chosen per host
 * from the probed OS. The scope is deliberately narrow (see FF/19): a POSIX
 * dialect unchanged, and a PowerShell dialect for the three things a Windows
 * user needs — mount, list, and a terminal that speaks PowerShell. Reading and
 * writing files goes over SFTP and never touches a shell at all.
 *
 * ## What is NOT here
 *
 * There is no `cmd.exe` dialect. `cmd` cannot express `Set-Location -LiteralPath`
 * safely for the paths that matter (spaces, quotes, `%` expansion), and shipping
 * a third nearly-the-same implementation to serve a default that enterprises
 * almost always change to PowerShell would be scope nobody asked for. A `cmd`
 * host is detected as Windows and then fails the same way it does today: the
 * probe reports `unknown`, the panel says so, and `pwsh` is started explicitly
 * for terminals.
 *
 * @module @shiqyka/dsh-ssh-workspace/dialect
 */

import { shellQuote } from './shared.js'

/** Variable names that are safe to pass through to both dialects. */
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/u

/**
 * PowerShell single-quote escaping: the only escape inside `'…'` is `''`.
 *
 * Single quotes are the right container here because PowerShell does NOT expand
 * variables or subexpressions inside them, so a path with `$` in it stays a
 * path. Double quotes would interpolate, which is how `C:\$Recycle.Bin` becomes
 * something else entirely.
 *
 * @param {string} value - the literal.
 * @returns {string} the quoted literal.
 */
function quotePowerShell (value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

/**
 * The POSIX dialect: exactly the strings this plugin sent before dialect
 * handling existed. Byte-identical on purpose — Linux hosts must not change.
 *
 * @type {Readonly<object>}
 */
export const POSIX = Object.freeze({
  name: 'posix',
  isPosix: true,
  /**
   * Quote one path for `sh`.
   *
   * @param {string} path - the literal path.
   * @returns {string} the quoted path.
   */
  quotePath: path => shellQuote(path),
  /**
   * Ask the host whether a tool exists.
   *
   * @param {string} tool - the executable name.
   * @returns {string} a shell expression that exits 0 when present.
   */
  existsTool: tool => `command -v ${tool} >/dev/null 2>&1`,
  /**
   * The script one execution spec runs: environment re-exports, the workdir
   * change, then the caller's command verbatim.
   *
   * @param {{command: string, workdir?: string, env?: Record<string, unknown>}} input - the spec.
   * @returns {string} the script handed to the remote login shell.
   */
  shellCommand ({ command, workdir, env }) {
    const assignments = []
    for (const [key, value] of Object.entries(env ?? {})) {
      if (!ENV_NAME_RE.test(key)) continue
      assignments.push(`export ${key}=${shellQuote(value)}`)
    }
    const prelude = assignments.length > 0 ? `${assignments.join('; ')}; ` : ''
    const cd = typeof workdir === 'string' && workdir !== '' ? `cd ${shellQuote(workdir)} && ` : ''
    return `${prelude}${cd}${command}`
  },
})

/**
 * The PowerShell dialect.
 *
 * The command is NOT pasted into a `pwsh -Command "…"` argument: it is encoded
 * to UTF-16LE base64 and passed with `-EncodedCommand`. Two reasons, both
 * observed rather than theoretical:
 *
 * - the remote default shell may be `cmd.exe`, which has no portable way to
 *   carry a multi-line string with both quote styles through its own parsing;
 * - `-Command` re-parses its argument, so a command containing `'` or `"` would
 *   need dialect-specific escaping layered on top of the DSL's own.
 *
 * Base64 has neither problem: the only characters that reach `cmd` are
 * `[A-Za-z0-9+/=]`.
 *
 * @type {Readonly<object>}
 */
export const WINDOWS = Object.freeze({
  name: 'windows',
  isPosix: false,
  /**
   * Quote one path for use as a PowerShell expression.
   *
   * @param {string} path - the literal path (either spelling).
   * @returns {string} the quoted literal.
   */
  quotePath: quotePowerShell,
  /**
   * Ask whether a program exists, the PowerShell way.
   *
   * @param {string} tool - the command name.
   * @returns {string} a PowerShell expression that exits 0 when present.
   */
  existsTool: tool => `if (Get-Command ${tool} -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }`,
  /**
   * The script one execution spec runs, in PowerShell syntax.
   *
   * Environment variables become `$env:NAME = '…'` for the CURRENT process only
   * (PowerShell has no `export`); the workdir change uses `-LiteralPath` so a
   * path with `[` or `]` is not treated as a wildcard.
   *
   * @param {{command: string, workdir?: string, env?: Record<string, unknown>}} input - the spec.
   * @returns {string} the PowerShell script.
   */
  shellScript ({ command, workdir, env }) {
    const lines = ["$ErrorActionPreference = 'Continue'"]
    for (const [key, value] of Object.entries(env ?? {})) {
      if (!ENV_NAME_RE.test(key)) continue
      lines.push(`$env:${key} = ${quotePowerShell(value)}`)
    }
    if (typeof workdir === 'string' && workdir !== '') {
      lines.push(`Set-Location -LiteralPath ${quotePowerShell(workdir)}`)
    }
    lines.push(command)
    return lines.join('\n')
  },
  /**
   * The one-line command handed to the remote shell for a PowerShell script.
   *
   * `-NoLogo` keeps the banner out of captured output (it would land in the
   * model's stdout and in every error excerpt); `-NonInteractive` keeps a prompt
   * from waiting forever on a stdin nobody types into.
   *
   * @param {string} script - a PowerShell script.
   * @returns {string} the shell command.
   */
  invoke (script) {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    return `pwsh -NoLogo -NonInteractive -EncodedCommand ${encoded}`
  },
  /**
   * @param {{command: string, workdir?: string, env?: Record<string, unknown>}} input - the spec.
   * @returns {string} the shell command.
   */
  shellCommand (input) {
    return WINDOWS.invoke(WINDOWS.shellScript(input))
  },
})

/**
 * The dialect a host speaks.
 *
 * `os === 'windows'` is the only value that switches behaviour. Everything else
 * — `posix`, `unknown`, or a host that was never probed — keeps the POSIX
 * spelling, which is byte-identical to what shipped before this module existed.
 * That asymmetry is deliberate: treating an UNPROBED host as Windows would break
 * every existing Linux user until their first probe finished.
 *
 * @param {{os?: string} | undefined} environment - the probed environment.
 * @returns {typeof POSIX | typeof WINDOWS} the dialect.
 */
export function dialectFor (environment) {
  return environment?.os === 'windows' ? WINDOWS : POSIX
}

/**
 * Whether a host's shell is the POSIX one.
 *
 * @param {{os?: string} | undefined} environment - the probed environment.
 * @returns {boolean} true for POSIX (and for not-yet-probed hosts).
 */
export function isPosix (environment) {
  return dialectFor(environment).isPosix
}

/**
 * The terminal command for a Windows host with no discovered shell.
 *
 * Terminals bypass `shellCommand` entirely (they start a PTY with an argv), so
 * this is the one extra spelling the dialect owns. Deliberately minimal: start
 * `pwsh`, let it print its own prompt.
 *
 * @returns {string} a POSIX-shaped line (the remote shell parses it; it is only
 *   WRONG on a command-shell default, where the terminal already fails today).
 */
export function windowsTerminalCommand () {
  return 'exec pwsh -NoLogo'
}
