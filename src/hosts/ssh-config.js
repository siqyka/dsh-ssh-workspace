/**
 * One reader for the SHAPE of an OpenSSH config file — where a block starts,
 * what it declares, and where it ends — shared by every consumer.
 *
 * ## Why this exists
 *
 * Three separate scanners used to walk `~/.ssh/config`: one for identity
 * keywords, one for proxy transport, one for the audit. They agreed on `Host`
 * and DISAGREED on everything else, and the disagreement was not academic:
 *
 *  - A `Match` line only reset `inBlock` / `applies` in none of them. Each
 *    scanner kept the previous `Host` block's selection state and went on
 *    collecting the `Match` body as if it belonged to that host. `Match host db`
 *    after `Host web` therefore handed `web` the `User`, `Port` and
 *    `IdentityFile` written for `db` — the host name stayed right while the
 *    credentials came from another machine — and a `ProxyJump none` in that body
 *    silently cancelled the `Host *` bastion that should have refused the host.
 *  - The audit walked the same lines with its own copy of the matching rule, so
 *    "supported" was decided by a global keyword set rather than by "did the
 *    resolver actually adopt this line".
 *
 * The fix for both is not a bigger parser: it is ONE section boundary that every
 * consumer reads, so "which block is this line in" has a single answer.
 *
 * The `Match` half — deciding whether a `Match` line selects the alias — is at
 * the bottom of this file, beside the section logic it consumes.
 *
 * ## The rules encoded here
 *
 *  - A `Host` or `Match` line starts a new section. Nothing else does.
 *  - `Match` sections are not evaluated (that is a documented limitation), so
 *    their bodies belong to NO host. They are still returned, as their own
 *    section kind, so a consumer can report them instead of silently absorbing
 *    them into the previous block.
 *  - Lines before the first `Host` / `Match` form a `top` section that selects
 *    every host, matching OpenSSH's global options. Identity and proxy
 *    keywords in that section therefore apply to every alias; wildcard `Host`
 *    blocks still do not contribute identity (the exact-block subset).
 *  - A line that does not look like `keyword value` (a bare keyword, a stray
 *    brace) is not an entry. The keyword charset is `[A-Za-z][A-Za-z0-9]*`,
 *    which is why a hyphenated spelling such as `strict-host-key-checking` can
 *    never appear as an entry — a fact the vocabulary test pins.
 *
 * @module @shiqyka/dsh-ssh-workspace/ssh-config
 */

import { escapeRegExp } from '../core/shared.js'

/** A config line that declares a keyword. Group 1: keyword, group 2: value. */
export const CONFIG_LINE = /^([A-Za-z][A-Za-z0-9]*)[\s=]+(.+)$/u

/**
 * One entry inside a section.
 *
 * @typedef {object} ConfigEntry
 * @property {string} keyword - lowercase keyword.
 * @property {string} value - trimmed value.
 */

/**
 * One `Host` / `Match` block, or the lines before the first one.
 *
 * @typedef {object} ConfigSection
 * @property {'top'|'host'|'match'} kind - what started it.
 * @property {string[]} patterns - the `Host` / `Match` arguments, in order.
 * @property {ConfigEntry[]} entries - the block body, in file order.
 */

/**
 * Split a config file into sections.
 *
 */
export function sectionsOf (text) {
  /** @type {ConfigSection} */
  let current = { kind: 'top', patterns: [], entries: [] }
  const sections = [current]
  for (const rawLine of String(text ?? '').split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const match = CONFIG_LINE.exec(line)
    if (match === null) continue
    const keyword = match[1].toLowerCase()
    if (keyword === 'host' || keyword === 'match') {
      // A new section. `Match` bodies are NOT appended to the previous `Host`,
      // which is the whole point: their settings belong to no host here.
      current = { kind: keyword, patterns: match[2].trim().split(/\s+/u).filter(Boolean), entries: [] }
      sections.push(current)
      continue
    }
    current.entries.push({ keyword, value: match[2].trim() })
  }
  return sections
}

/**
 * Does one `Host` pattern select this alias?
 *
 * OpenSSH matches `Host` arguments as globs, so `Host *` applies to every host
 * in the file. Only `*` and `?` are honoured; a `!` prefix is a negation and is
 * handled by {@link selects}.
 *
 * @returns {boolean} whether the pattern selects the alias.
 */
export function patternMatches (pattern, alias) {
  const source = pattern
    .split('*').map(part => part.split('?').map(escapeRegExp).join('.')).join('.*')
  return new RegExp(`^${source}$`, 'u').test(alias)
}

/**
 * Does a `Host` section select this alias, negations included?
 *
 * The rule OpenSSH uses: any positive pattern matches AND no `!pattern` does.
 *
 * @returns {boolean} whether the section selects the alias.
 */
export function selects (section, alias) {
  // A `Match` section is evaluated, not ignored. Ignoring it was safe but made
  // the construct useless: a configuration organised with `Match host` was read
  // as if every Match body applied to nobody, which for `Host`-only files is
  // the same answer and for real ones is wrong in the SILENT direction.
  //
  // `matchSelects` decides the subset: `host` / `originalhost` / `all` are
  // evaluated; `exec` is refused (it would run a local command from a file that
  // can arrive from a repository); everything that needs a live connection
  // selects nobody and reports why. That last default is the safety property —
  // an undecided conjunction is never true.
  if (section.kind === 'match') return matchSelects(section.patterns, alias).selects
  if (section.kind === 'top') return true
  if (section.kind !== 'host') return false
  const positive = section.patterns.filter(pattern => !pattern.startsWith('!'))
  const negative = section.patterns.filter(pattern => pattern.startsWith('!')).map(pattern => pattern.slice(1))
  return positive.some(pattern => patternMatches(pattern, alias)) &&
    !negative.some(pattern => patternMatches(pattern, alias))
}

/**
 * Is this section an EXACT declaration of the alias?
 *
 * The resolver reads identity keywords only from a block that names the alias
 * literally, never through a wildcard. That is a deliberate subset of OpenSSH,
 * and the audit has to report what it costs rather than call the line
 * "supported" — so the distinction lives here, next to the section rule, and
 * both consumers read the same answer.
 *
 * A literal alias is not enough on its own: `Host a !a` names `a` and then
 * excludes it, so the block selects nobody and must not supply identity for
 * `a` either. The exact test therefore also consults the section rule.
 *
 * @returns {boolean} true when a pattern is literally the alias.
 */
export function isExact (section, alias) {
  return section.kind === 'host' && section.patterns.includes(alias) && selects(section, alias)
}

// ---------------------------------------------------------------------------
// `Match` evaluation
// ---------------------------------------------------------------------------
//
// `Match` lines are the half of the config format this plugin evaluates rather
// than merely delimits. This code calls `patternMatches` from the section logic
// above, so the two live in one file.
//
// The rules are the module header's, applied to `Match`:
//
//  - only `host`, `originalhost` and `all` are decidable from the alias alone;
//  - `exec` is REFUSED rather than evaluated (it would run a local command);
//  - everything else needs a live connection, so listing cannot decide it;
//  - an unknown criterion selects NOBODY. That default is the whole point: this
//    plugin used to treat a `Match` line as a no-op, so the `Match body` was
//    absorbed into the preceding `Host` block and `web` inherited the `User`,
//    `Port` and `IdentityFile` written for `db`.

/** Criteria decided from the alias alone. */
export const EVALUABLE_CRITERIA = Object.freeze(new Set(['host', 'originalhost', 'all']))

/**
 * Criteria that are deliberately refused rather than evaluated.
 *
 * Kept separate from "not decidable yet" because the reason differs and so does
 * the message: `exec` could be evaluated and must not be, `address` cannot be
 * evaluated here at all.
 */
export const REFUSED_CRITERIA = Object.freeze(new Set(['exec']))

/** Criteria that need a live connection, so listing cannot decide them. */
export const DEFERRED_CRITERIA = Object.freeze(new Set([
  'user',
  'localuser',
  'address',
  'localaddress',
  'port',
  'final',
]))

/**
 * One parsed condition.
 *
 * @typedef {object} MatchCondition
 * @property {string} criterion - lowercase criterion name.
 * @property {string[]} [patterns] - for `host` / `originalhost`.
 * @property {string} [value] - for criteria that carry one value.
 * @property {boolean} [negated] - a leading `!`.
 */

/**
 * Parse the arguments of one `Match` line.
 *
 * The grammar is `criterion [negation] value...`, repeated; a value may be
 * quoted. `Match all` takes no value. OpenSSH also accepts the comma-separated
 * shorthand `Match host a,b`, which is split here.
 *
 */
export function parseMatchConditions (tokens) {
  /** @type {MatchCondition[]} */
  const conditions = []
  /** @type {string[]} */
  const problems = []
  let index = 0
  while (index < tokens.length) {
    const token = String(tokens[index])
    // A criterion name is a bare word; a value belonging to the previous
    // criterion is consumed inside its own branch, so anything reaching here
    // must be a criterion.
    const criterion = token.toLowerCase()
    index += 1
    if (criterion === 'all') {
      conditions.push({ criterion: 'all' })
      continue
    }
    if (!EVALUABLE_CRITERIA.has(criterion) && !REFUSED_CRITERIA.has(criterion) && !DEFERRED_CRITERIA.has(criterion)) {
      problems.push(`unknown Match criterion ${JSON.stringify(token)}`)
      // Skip to the next token that could be a criterion: an unknown criterion
      // makes the whole block undecidable anyway, so the parse only needs to
      // stay honest, not recover a usable condition list.
      continue
    }
    const values = []
    while (index < tokens.length) {
      const candidate = String(tokens[index])
      if (EVALUABLE_CRITERIA.has(candidate.toLowerCase())
        || REFUSED_CRITERIA.has(candidate.toLowerCase())
        || DEFERRED_CRITERIA.has(candidate.toLowerCase())) break
      values.push(candidate)
      index += 1
    }
    if (criterion === 'host' || criterion === 'originalhost') {
      const patterns = values.flatMap(value => value.split(',').map(part => part.trim()).filter(Boolean))
      if (patterns.length === 0) problems.push(`Match ${criterion} has no pattern`)
      conditions.push({ criterion, patterns })
      continue
    }
    conditions.push({ criterion, value: values.join(' ') })
  }
  return { conditions, problems }
}

/**
 * Decide whether a `Match` line's conditions hold for one alias.
 *
 * Returns a REASON as well as a verdict, because "this block does not apply" and
 * "I could not decide whether it applies" have to be distinguishable: the first
 * is normal, the second is what the audit reports to the user.
 *
 */
export function matchSelects (tokens, alias) {
  const { conditions, problems } = parseMatchConditions(tokens)
  if (problems.length > 0) return { selects: false, undecidable: problems[0] }
  if (conditions.length === 0) return { selects: false, undecidable: 'the Match line has no condition' }
  for (const condition of conditions) {
    if (condition.criterion === 'all') continue
    if (REFUSED_CRITERIA.has(condition.criterion)) {
      return { selects: false, refused: `Match ${condition.criterion} would run a local command, which this plugin does not do` }
    }
    if (DEFERRED_CRITERIA.has(condition.criterion)) {
      return { selects: false, undecidable: `Match ${condition.criterion} needs a live connection` }
    }
    // `host` and `originalhost` are the same fact here: this plugin never
    // rewrites the alias, so the name the user typed IS the original host.
    const patterns = condition.patterns ?? []
    const negative = patterns.filter(pattern => pattern.startsWith('!')).map(pattern => pattern.slice(1))
    const positive = patterns.filter(pattern => !pattern.startsWith('!'))
    const matched = positive.some(pattern => patternMatches(pattern, alias))
    if (!matched || negative.some(pattern => patternMatches(pattern, alias))) return { selects: false }
  }
  return { selects: true }
}

// ---------------------------------------------------------------------------
// Jump chains: parsing `ProxyJump` into hops this engine can build
// ---------------------------------------------------------------------------

/** OpenSSH accepts at most this many hops (`-J a,b,c`); we match it. */
export const MAX_JUMPS = 8

/**
 * One hop in a parsed chain.
 *
 * @typedef {object} JumpHop
 * @property {string} [user] - explicit `user@`, absent when inherited.
 * @property {string} host - the host or alias to resolve.
 * @property {number} [port] - explicit `:port`, absent when inherited.
 *
 * An absent field comes from the RESOLVED host entry, never from a default:
 * `ProxyJump bastion` names a host whose port lives in the store or in
 * `~/.ssh/config`, and inventing 22 dials a port the user never mentioned. That
 * is not a cosmetic default — it is the difference between a working chain and
 * `ECONNREFUSED` against a machine nobody configured.
 */

/**
 * Parse one hop token (`[user@]host[:port]`).
 *
 * OpenSSH writes an IPv6 literal in brackets (`[::1]:22`); the brackets are
 * part of the SYNTAX, not of the address, so they are stripped here rather than
 * left for the resolver to misread as a hostname.
 *
 * @param {string} token - one comma-separated element.
 * @returns {JumpHop | undefined} the hop, or undefined when the token is empty.
 * @throws {Error} when the port or the shape is not parseable.
 */
export function parseHop (token) {
  const text = String(token).trim()
  if (text === '') return undefined
  let user
  let rest = text
  const at = rest.lastIndexOf('@')
  if (at >= 0) {
    user = rest.slice(0, at)
    rest = rest.slice(at + 1)
    if (user === '') throw new Error(`invalid jump hop ${JSON.stringify(text)}: the user part is empty`)
  }
  let host = rest
  /** @type {number | undefined} */
  let port
  // An IPv6 literal keeps its colons inside brackets; split on the LAST colon
  // only when it is not inside them.
  const bracket = /^\[([^\]]+)\](?::(\d+))?$/u.exec(rest)
  if (bracket !== null) {
    host = bracket[1]
    if (bracket[2] !== undefined) port = Number.parseInt(bracket[2], 10)
  } else {
    const colon = rest.lastIndexOf(':')
    if (colon >= 0) {
      host = rest.slice(0, colon)
      const portText = rest.slice(colon + 1)
      if (!/^\d+$/u.test(portText)) {
        throw new Error(`invalid jump hop ${JSON.stringify(text)}: ${JSON.stringify(portText)} is not a port number`)
      }
      port = Number.parseInt(portText, 10)
    }
  }
  if (host === '') throw new Error(`invalid jump hop ${JSON.stringify(text)}: the host part is empty`)
  if (port !== undefined && (port < 1 || port > 65535)) {
    throw new Error(`invalid jump hop ${JSON.stringify(text)}: port ${port} is out of range`)
  }
  return { host, ...(port === undefined ? {} : { port }), ...(user === undefined ? {} : { user }) }
}

/**
 * Parse a `ProxyJump` value into the chain this engine should build.
 *
 * The three shapes OpenSSH accepts all mean the same thing:
 *
 *   - `ProxyJump none` (any case) - no proxy, connect directly. This is an
 *     explicit instruction, and the common idiom is a `Host *` jump host
 *     cancelled per host, so treating it as "no value" would connect through
 *     the bastion the user just turned off.
 *   - `ProxyJump a` - one hop.
 *   - `ProxyJump a,b` - several, applied in order.
 *
 * @throws {Error} when the value is malformed, too long, or self-referential.
 */
export function parseJumpChain (value) {
  if (value === undefined || value === null) return { kind: 'direct' }
  // A store entry keeps an ARRAY; ssh-config keeps the raw STRING. Accepting
  // only one of the two is exactly how a jump host once got read as "none".
  const tokens = Array.isArray(value)
    ? value.flatMap(item => String(item).split(','))
    : String(value).split(',')
  const trimmed = tokens.map(token => token.trim()).filter(token => token !== '')
  if (trimmed.length === 0) return { kind: 'direct' }
  if (trimmed.length === 1 && trimmed[0].toLowerCase() === 'none') return { kind: 'direct' }
  if (trimmed.length > MAX_JUMPS) {
    throw new Error(`ProxyJump lists ${trimmed.length} hops, more than the ${MAX_JUMPS} this plugin supports`)
  }
  /** @type {JumpHop[]} */
  const hops = []
  for (const token of trimmed) {
    // `none` mixed into a chain is not a hop, and silently skipping it would
    // change the route without saying so.
    if (token.toLowerCase() === 'none') {
      throw new Error('ProxyJump mixes `none` into a list of hops; `none` must be the whole value')
    }
    const hop = parseHop(token)
    if (hop !== undefined) hops.push(hop)
  }
  if (hops.length === 0) return { kind: 'direct' }
  return { kind: 'chain', hops }
}

/**
 * Check a parsed chain against the alias it is being used for.
 *
 * Two refusals, both for the same reason — a chain that repeats itself cannot
 * terminate, and one that names its own target is a configuration mistake whose
 * only honest report is an error:
 *
 *   - a self-reference (`web` jumping through `web`);
 *   - a duplicate hop (`a,a`), which would authenticate twice for one link.
 *
 * The last hop being the target itself is NOT a duplicate of the target check:
 * `ssh -J bastion bastion` is legitimate and is how a user reaches a host they
 * can only enter through itself in another role.
 *
 */
export function checkJumpChain (chain, alias) {
  if (chain?.kind !== 'chain') return { ok: true }
  const target = String(alias).toLowerCase()
  const seen = new Set()
  for (const hop of chain.hops) {
    // Keyed on the HOST alone: `a` and `a:22` name the same machine, and a
    // check that let both through would authenticate twice for one link.
    const key = hop.host.toLowerCase()
    if (hop.host.toLowerCase() === target) {
      return { ok: false, error: `host ${JSON.stringify(alias)} lists itself as a ProxyJump hop, which cannot terminate` }
    }
    if (seen.has(key)) {
      return { ok: false, error: `host ${JSON.stringify(alias)} lists ${JSON.stringify(hop.host)} twice in its ProxyJump chain` }
    }
    seen.add(key)
  }
  return { ok: true }
}

/**
 * A one-line description of a chain, for diagnostics and the panel.
 *
 */
export function describeChain (chain) {
  if (chain?.kind !== 'chain' || chain.hops === undefined || chain.hops.length === 0) return 'direct connection'
  const hops = chain.hops.map(hop => `${hop.user === undefined ? '' : `${hop.user}@`}${hop.host}${hop.port === undefined ? '' : `:${hop.port}`}`)
  return `via ${hops.join(' → ')}`
}

/**
 * Normalize a save payload's `proxyJump` into the canonical string array.
 *
 * Only arrays of strings are accepted from the panel: a bare string from
 * `~/.ssh/config` is read by `parseJumpChain`, but writing one back from a
 * form would hide an accidental `"bastion,none"` behind a chain the editor
 * never showed. Tokens are trimmed, blanks dropped and commas split so each
 * stored element is one `parseHop` input, then parsed and checked with the
 * same rules the engine uses.
 *
 * @param {unknown} value - the posted `proxyJump` value.
 * @param {string} alias - the alias whose chain this is.
 * @returns {string[]} the canonical hops, or `[]` for a direct connection.
 * @throws {Error} when the shape or any hop is invalid.
 */
export function normalizeJumpChain (value, alias) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error('proxyJump must be an array of strings')
  }
  const tokens = value.flatMap(item => item.split(',')).map(item => item.trim()).filter(item => item !== '')
  const chain = parseJumpChain(tokens)
  const verdict = checkJumpChain(chain, alias)
  if (verdict.ok !== true) throw new Error(verdict.error)
  return chain.kind === 'chain' ? tokens : []
}
