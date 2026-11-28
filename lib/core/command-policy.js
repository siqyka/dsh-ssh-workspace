/**
 * The allowlist side of the command-confirmation policy.
 *
 * ## What this is, and what it is not
 *
 * This module answers one question — "does this command text match one of the
 * structured rules an operator wrote down?" — and it answers it *conservatively*.
 * It is NOT a shell parser and must never be mistaken for a sandbox: a command
 * that matches here still runs with the remote user's full rights, and the
 * confirmation policy around it is a prompt, not a boundary.
 *
 * The conservatism is the point. A rule like `git status` must not become
 * "anything starting with git status", so:
 *
 *  - the text is split on `;`, `&&`, `||`, `|`, `&` and newlines, and **every**
 *    segment must match. `git status; rm -rf x` therefore never matches;
 *  - anything this tokenizer cannot read without guessing (command substitution,
 *    redirection, variable expansion, unterminated quotes) is **unparseable**,
 *    which means "no match";
 *  - interpreters and their friends (`sh -c`, `bash`, `python`, `xargs`, …) are
 *    never allowed to match, because their ARGUMENT is the real command;
 *  - prefix commands (`env`, `nice`, `time`, `nohup`) are stripped recursively,
 *    so `env git status` is judged as `git status` — and `env sh -c …` is
 *    judged as `sh`, which is refused;
 *  - a program written as a path (`/tmp/git`, `./git`) never matches, because
 *    matching by basename would let a user run "a program it named git".
 *
 * The subcommand is compared on `argv[1]`, so `git status --short` matches
 * `git status` while `git statusx` does not.
 *
 * @module @shiqyka/dsh-ssh-workspace/command-policy
 */

/** Programs whose argument is the real command: never allowlistable. */
export const INTERPRETERS = Object.freeze(new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh',
  'python', 'python2', 'python3', 'perl', 'ruby', 'php', 'node', 'nodejs', 'deno', 'bun',
  'awk', 'gawk', 'sed',
  'eval', 'exec', 'command', 'builtin', 'source', '.',
  'xargs', 'parallel', 'find',
  'busybox', 'npx', 'pnpm', 'yarn',
  'powershell', 'pwsh', 'cmd', 'cmd.exe',
]))

/**
 * Prefix commands that wrap the real command.
 *
 * They are stripped before judging, because the wrapper is not what the rule is
 * about. `sudo` is deliberately NOT here: privilege escalation stays visible.
 */
export const PREFIX_COMMANDS = Object.freeze(new Set(['env', 'nice', 'time', 'nohup']))

/** How many wrappers may sit in front of a command before this gives up. */
const MAX_PREFIX_DEPTH = 4

/** How many segments one command line may have. */
const MAX_SEGMENTS = 64

/** A rule's program/subcommand grammar (no paths, no shell metacharacters). */
const WORD_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u

/** The longest program or subcommand this accepts. */
const MAX_WORD = 64

/**
 * Split one command line into segments of arguments.
 *
 * The scanner is deliberately small: it understands quotes (so `"a;b"` is one
 * word) and NOTHING else. A construct it would have to interpret is reported as
 * unparseable instead of being guessed at.
 *
 * @returns {{ok: true, segments: string[][]}|{ok: false, reason: string}}
 */
export function tokenizeCommand (text) {
  const source = String(text ?? '')
  if (source.trim() === '') return { ok: false, reason: 'the command is empty' }
  const segments = []
  let segment = []
  let word = ''
  let quoted = false
  let quote = ''
  let started = false

  const flushWord = () => {
    if (started) segment.push(word)
    word = ''
    started = false
  }
  const flushSegment = () => {
    flushWord()
    if (segment.length > 0) segments.push(segment)
    segment = []
  }

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '\n') return { ok: false, reason: 'a newline inside quotes cannot be judged' }
      if (char === quote) {
        quoted = false
        quote = ''
        continue
      }
      if (quote === '"' && (char === '$' || char === '`')) {
        return { ok: false, reason: 'a variable or command substitution inside quotes cannot be judged' }
      }
      word += char
      started = true
      continue
    }
    if (char === '\\') {
      const next = source[index + 1]
      if (next === undefined) return { ok: false, reason: 'a trailing backslash cannot be judged' }
      word += next
      started = true
      index += 1
      continue
    }
    if (char === '\'' || char === '"') {
      quoted = true
      quote = char
      started = true
      continue
    }
    if (char === '$' || char === '`') {
      return { ok: false, reason: 'a variable or command substitution cannot be judged' }
    }
    if (char === '<' || char === '>') {
      return { ok: false, reason: 'a redirection cannot be judged' }
    }
    if (char === '|' || char === '&' || char === ';' || char === '\n') {
      // `||` and `&&` are two characters of the same separator; a single one
      // separates a background command. Either way the segments are judged
      // independently.
      flushSegment()
      if ((char === '|' || char === '&') && source[index + 1] === char) index += 1
      continue
    }
    if (char === ' ' || char === '\t') {
      flushWord()
      continue
    }
    word += char
    started = true
  }
  if (quoted) return { ok: false, reason: 'an unterminated quote cannot be judged' }
  flushSegment()
  if (segments.length === 0) return { ok: false, reason: 'the command is empty' }
  if (segments.length > MAX_SEGMENTS) return { ok: false, reason: 'the command has too many segments to judge' }
  return { ok: true, segments }
}

/**
 * Remove wrapper commands from the front of a segment.
 *
 * @returns {{ok: true, argv: string[]}|{ok: false, reason: string}}
 */
export function stripPrefixes (argv) {
  let current = argv.slice()
  for (let depth = 0; depth < MAX_PREFIX_DEPTH; depth += 1) {
    const head = current[0]?.toLowerCase()
    if (head === undefined) return { ok: false, reason: 'the segment is empty' }
    if (!PREFIX_COMMANDS.has(head)) return { ok: true, argv: current }
    current = current.slice(1)
    if (head === 'env') {
      // `env -i`, `env -u NAME`, `env NAME=VALUE …` — the assignments and flags
      // are not the command, so they are skipped rather than judged.
      while (current.length > 0) {
        const token = current[0]
        if (token === '-i' || token === '--ignore-environment') { current = current.slice(1); continue }
        if (token === '-u' || token === '--unset') {
          if (current.length < 2) return { ok: false, reason: 'env -u without a name cannot be judged' }
          current = current.slice(2)
          continue
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)) { current = current.slice(1); continue }
        break
      }
    } else if (head === 'nice') {
      while (current.length > 0 && (current[0] === '-n' || current[0].startsWith('--adjustment'))) {
        current = current[0] === '-n' ? current.slice(2) : current.slice(1)
      }
    }
  }
  return { ok: false, reason: 'the command is wrapped too many times to judge' }
}

/**
 * Read one operator-written rule.
 *
 * @param {string|{program?: string, subcommand?: string}} value - `"git status"`
 *   or `{ program, subcommand }`.
 * @returns {{ok: true, rule: {program: string, subcommand?: string}, key: string}|{ok: false, reason: string}}
 */
export function parseAllowRule (value) {
  let program
  let subcommand
  if (typeof value === 'string') {
    const words = value.trim().split(/\s+/u).filter(word => word !== '')
    if (words.length === 0) return { ok: false, reason: 'the rule is empty' }
    if (words.length > 2) return { ok: false, reason: 'a rule is "program" or "program subcommand", nothing more' }
    program = words[0]
    subcommand = words[1]
  } else if (value !== null && typeof value === 'object') {
    program = typeof value.program === 'string' ? value.program.trim() : undefined
    subcommand = value.subcommand === undefined ? undefined : String(value.subcommand).trim()
  } else {
    return { ok: false, reason: 'a rule must be a string or an object' }
  }
  if (typeof program !== 'string' || program === '') return { ok: false, reason: 'the rule names no program' }
  if (program.length > MAX_WORD) return { ok: false, reason: `the program name is longer than ${MAX_WORD} characters` }
  if (!WORD_PATTERN.test(program)) return { ok: false, reason: `"${program}" is not a plain program name (no paths, no shell syntax)` }
  if (INTERPRETERS.has(program.toLowerCase())) {
    return { ok: false, reason: `"${program}" runs another command, so allowlisting it would allow anything` }
  }
  if (PREFIX_COMMANDS.has(program.toLowerCase())) {
    return { ok: false, reason: `"${program}" is a wrapper; allowlist the command it runs instead` }
  }
  if (subcommand !== undefined) {
    if (subcommand === '') return { ok: false, reason: 'the rule names an empty subcommand' }
    if (subcommand.length > MAX_WORD) return { ok: false, reason: `the subcommand is longer than ${MAX_WORD} characters` }
    if (!WORD_PATTERN.test(subcommand)) return { ok: false, reason: `"${subcommand}" is not a plain subcommand` }
  }
  const normalizedProgram = program.toLowerCase()
  const normalizedSubcommand = subcommand === undefined ? undefined : subcommand.toLowerCase()
  return {
    ok: true,
    rule: normalizedSubcommand === undefined
      ? { program: normalizedProgram }
      : { program: normalizedProgram, subcommand: normalizedSubcommand },
    key: normalizedSubcommand === undefined ? normalizedProgram : `${normalizedProgram} ${normalizedSubcommand}`,
  }
}

/**
 * Normalize a stored allowlist, keeping the rules that are valid and reporting
 * the ones that are not.
 *
 * An invalid rule is DROPPED rather than allowed: the rule an operator meant is
 * unknown, and a policy that matches things its author did not write is worse
 * than one that does not match at all.
 *
 * @returns {{rules: Array<{program: string, subcommand?: string, key: string}>, rejected: Array<{entry: unknown, reason: string}>}}
 */
export function normalizeAllowlist (entries) {
  const rules = []
  const rejected = []
  const seen = new Set()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const parsed = parseAllowRule(entry)
    if (!parsed.ok) { rejected.push({ entry, reason: parsed.reason }); continue }
    if (seen.has(parsed.key)) continue
    seen.add(parsed.key)
    rules.push({ ...parsed.rule, key: parsed.key })
  }
  return { rules, rejected }
}

/**
 * Judge one command against an allowlist.
 *
 * @param {string} command - the command text as the caller wrote it.
 * @param {Array<{program: string, subcommand?: string, key: string}>} rules - normalized rules.
 * @returns {{allow: true, rule: string, keys: string[]}|{allow: false, reason: string, detail?: string, unknownSegment?: string}}
 */
export function matchAllowlist (command, rules) {
  if (!Array.isArray(rules) || rules.length === 0) {
    return { allow: false, reason: 'no allowlist rules are configured for this host' }
  }
  const tokenized = tokenizeCommand(command)
  if (!tokenized.ok) return { allow: false, reason: 'unparseable', detail: tokenized.reason }
  const keys = []
  for (const segment of tokenized.segments) {
    const stripped = stripPrefixes(segment)
    if (!stripped.ok) return { allow: false, reason: 'unparseable', detail: stripped.reason }
    const [rawProgram, ...rest] = stripped.argv
    if (rawProgram === undefined) return { allow: false, reason: 'unparseable', detail: 'an empty segment' }
    if (rawProgram.includes('/') || rawProgram.includes('\\')) {
      return { allow: false, reason: 'program-path', detail: `"${rawProgram}" names a path, not a program` }
    }
    const program = rawProgram.toLowerCase()
    if (INTERPRETERS.has(program)) {
      return { allow: false, reason: 'interpreter', detail: `"${rawProgram}" runs another command, so it is never allowlisted` }
    }
    const subcommand = rest[0] === undefined ? undefined : String(rest[0]).toLowerCase()
    const matched = rules.find(rule => rule.program === program &&
      (rule.subcommand === undefined || rule.subcommand === subcommand))
    if (matched === undefined) {
      return {
        allow: false,
        reason: 'no-match',
        detail: subcommand === undefined ? `"${program}" is not on this host's allowlist` : `"${program} ${subcommand}" is not on this host's allowlist`,
        unknownSegment: stripped.argv.join(' '),
      }
    }
    keys.push(matched.key)
  }
  return { allow: true, rule: keys.join(' ; '), keys }
}
