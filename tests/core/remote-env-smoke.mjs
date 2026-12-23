/**
 * What the two remote-execution bridges are allowed to re-export.
 *
 * A remote shell script is not a local spawn: every forwarded variable becomes
 * an `export` line inside a command string, which means it is also written into
 * the command audit, into diagnostics, and into any support bundle built from
 * them. P16 replaced "every valid name" with an allowlist, and both the shell
 * and the subprocess bridge read it from one module so the two channels cannot
 * drift apart.
 *
 * The interesting assertions are the refusals. A suite that only checked
 * `DSH_SESSION_ID` passes through would stay green with the old
 * "any valid name" behaviour intact, so most of what follows is a name that
 * must NOT cross.
 *
 * Run: node tests/core/remote-env-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== remote env smoke ===\n')

const { isRemoteEnvName, remoteEnvEntries } = await import(
  pathToFileURL(path.join(pluginRoot, 'src/core/remote-env.js')).href
)

// ---------------------------------------------------------------------------
console.log('[1] the names that cross')
// ---------------------------------------------------------------------------
check('session metadata crosses', isRemoteEnvName('DSH_SESSION_ID') === true)
check('the three prefixes cross',
  isRemoteEnvName('DSH_ANYTHING') === true &&
  isRemoteEnvName('GIT_AUTHOR_NAME') === true &&
  isRemoteEnvName('LC_ALL') === true)
check('the locale names cross',
  isRemoteEnvName('LANG') === true && isRemoteEnvName('LANGUAGE') === true)
check('the terminal hints cross',
  ['TERM', 'COLORTERM', 'NO_COLOR', 'FORCE_COLOR', 'CLICOLOR', 'CLICOLOR_FORCE']
    .every(name => isRemoteEnvName(name) === true))

// ---------------------------------------------------------------------------
console.log('[2] the names that do not')
// ---------------------------------------------------------------------------
// The point of the change: an ambient credential must never become remote
// process state or audit text.
check('a token is refused', isRemoteEnvName('GITHUB_TOKEN') === false)
check('an API key is refused', isRemoteEnvName('OPENAI_API_KEY') === false)
check('a password variable is refused', isRemoteEnvName('SSH_PASSWORD') === false)
check('the process PATH is refused', isRemoteEnvName('PATH') === false)
check('a bare home is refused', isRemoteEnvName('HOME') === false)
check('a prefix must be a whole prefix, not a substring',
  isRemoteEnvName('MY_DSH_SESSION') === false)
check('lowercase is a different name', isRemoteEnvName('dsh_session_id') === false)
check('a name starting with a digit is refused', isRemoteEnvName('1PASSWORD') === false)
check('an empty name is refused', isRemoteEnvName('') === false)
check('a name with a dash is refused', isRemoteEnvName('DSH-SESSION') === false)
check('a non-string is refused',
  isRemoteEnvName(undefined) === false && isRemoteEnvName(42) === false)

// ---------------------------------------------------------------------------
console.log('[3] collecting from one or more sources')
// ---------------------------------------------------------------------------
{
  const entries = remoteEnvEntries({ DSH_SESSION_ID: 's1', GITHUB_TOKEN: 'secret', TERM: 'xterm' })
  check('only the allowed names are collected', entries.length === 2, JSON.stringify(entries))
  check('...and the refused one is nowhere in the result',
    !entries.some(([key]) => key === 'GITHUB_TOKEN'))
  check('...while the values are handed over untouched',
    entries.some(([key, value]) => key === 'DSH_SESSION_ID' && value === 's1'))
}
{
  // Node's local spawn treats `undefined` as "leave unset". A remote
  // `export KEY='undefined'` would change what the command does, so the
  // difference has to be honoured here rather than stringified later.
  const entries = remoteEnvEntries({ DSH_A: 'a', DSH_B: undefined })
  check('an undefined value is omitted, not stringified',
    entries.length === 1 && entries[0][0] === 'DSH_A', JSON.stringify(entries))
}
{
  const entries = remoteEnvEntries({ DSH_A: 'first', LC_ALL: 'C' }, { DSH_A: 'second' })
  check('a later source wins and is not duplicated',
    entries.filter(([key]) => key === 'DSH_A').length === 2 &&
    entries.at(-1)[1] === 'second', JSON.stringify(entries))
}
check('a missing source is skipped rather than throwing',
  remoteEnvEntries(undefined, null, 42, { DSH_X: '1' }).length === 1)
check('no sources yields no entries', remoteEnvEntries().length === 0)
check('only undefined values yields no entries',
  JSON.stringify(remoteEnvEntries({ DSH_A: undefined })) === '[]')

// ---------------------------------------------------------------------------
console.log('[4] both bridges read this one policy')
// ---------------------------------------------------------------------------
// The allowlist is a shared module on purpose: a bridge that kept its own copy
// would drift the moment one of them learned a new prefix, and the drift would
// be invisible until someone noticed a variable missing (or a secret present).
import { readFileSync } from 'node:fs'
const shellSource = readFileSync(path.join(pluginRoot, 'src/patch/patch-shell.js'), 'utf8')
const subprocessSource = readFileSync(path.join(pluginRoot, 'src/patch/patch-subprocess.js'), 'utf8')
check('the shell bridge imports the policy',
  /import \{ remoteEnvEntries \} from '\.\.\/core\/remote-env\.js'/u.test(shellSource))
check('the subprocess bridge imports the policy',
  /import \{ remoteEnvEntries \} from '\.\.\/core\/remote-env\.js'/u.test(subprocessSource))
check('the shell bridge exports only what the policy allowed',
  /remoteEnvEntries\(spec\.env, spec\.dshEnv\)/u.test(shellSource))
check('the subprocess bridge exports only what the policy allowed',
  /remoteEnvEntries\(spec\.env\)/u.test(subprocessSource))
// A local copy of the rule is the failure mode this module exists to prevent.
check('neither bridge re-implements the prefix list',
  !/['"]DSH_['"]\s*,/u.test(shellSource) && !/['"]DSH_['"]\s*,/u.test(subprocessSource))

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
