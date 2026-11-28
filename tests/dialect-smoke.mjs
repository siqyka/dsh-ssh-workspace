/**
 * The remote dialect: PowerShell for a Windows OpenSSH host, byte-identical
 * POSIX everywhere else.
 *
 * The failure this suite exists to prevent is silent in both directions:
 *
 * - a POSIX host that starts receiving `pwsh -EncodedCommand` would lose every
 *   command (no `pwsh`), and only the model's error would show it;
 * - a Windows host that keeps receiving `cd 'C:\…' && cmd` fails with a shell
 *   syntax error that reads as "the plugin is broken".
 *
 * So the POSIX strings are asserted EXACTLY (they are what shipped before), the
 * Windows invocation is asserted to round-trip through base64, and the three
 * integration points are driven rather than grepped where that is possible.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { POSIX, WINDOWS, dialectFor, isPosix, windowsTerminalCommand } from '../lib/core/dialect.js'
import { shellQuote } from '../lib/core/shared.js'
import { selfCheck, renderSelfCheck } from '../lib/report/capabilities.js'
import { SSH_WORKSPACE_GUIDANCE } from '../lib/index.js'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

const { RemoteTerminalRouter } = await import(pathToFileURL(path.join(pluginRoot, 'lib/patch/patch-terminal.js')).href)
const { fakePtyEngine } = await import(pathToFileURL(path.join(pluginRoot, 'tests/support/fake-channel-engine.mjs')).href)

// ---------------------------------------------------------------------------
// 1. POSIX: the exact strings that shipped before
// ---------------------------------------------------------------------------
console.log('\n[1] the POSIX dialect is unchanged')
{
  const env = { DSH_SESSION_ID: 's-1', '1BAD': 'x', 'has-dash': 'y' }
  const script = POSIX.shellCommand({ command: 'ls -la', workdir: '/home/dev/a b', env })
  check('environment re-exports, workdir change, then the command',
    script === `export DSH_SESSION_ID='s-1'; cd '/home/dev/a b' && ls -la`, script)
  check('an invalid variable name is dropped, not escaped', !script.includes('NOT_VALID_NAME'), script)
  check('no workdir means no cd', POSIX.shellCommand({ command: 'pwd', env: {} }) === 'pwd')

  const quoted = POSIX.quotePath("/home/it's here")
  check('a quote is closed, escaped, and reopened', quoted === "'/home/it'\\''s here'", quoted)
  check('the shared shell quoter is what POSIX uses', quoted === shellQuote("/home/it's here"))
  check('POSIX asks with command -v', POSIX.existsTool('rg') === 'command -v rg >/dev/null 2>&1')
  check('POSIX is POSIX', POSIX.isPosix === true && isPosix({ os: 'posix' }) === true)
}

// ---------------------------------------------------------------------------
// 2. Windows: PowerShell syntax, single quotes, no wildcards
// ---------------------------------------------------------------------------
console.log('\n[2] the Windows dialect is PowerShell')
{
  const script = WINDOWS.shellScript({
    command: 'Get-ChildItem | Select-Object Name',
    workdir: 'C:\\Users\\dev\\My Proj',
    env: { DSH_SESSION_ID: "s'1" },
  })
  check('the workdir is set with -LiteralPath (no wildcard expansion)',
    script.includes("Set-Location -LiteralPath 'C:\\Users\\dev\\My Proj'"), script)
  check('environment variables are $env: assignments with doubled quotes',
    script.includes("$env:DSH_SESSION_ID = 's''1'"), script)
  check('the caller command is the last line, verbatim', script.endsWith('Get-ChildItem | Select-Object Name'), script)
  check('there is no POSIX export or cd', !/export |cd '/u.test(script), script)

  const quoted = WINDOWS.quotePath("C:\\it's here")
  check('a PowerShell quote is doubled inside single quotes', quoted === "'C:\\it''s here'", quoted)
  check('single quotes keep `$` literal, so no interpolation',
    WINDOWS.quotePath('C:\\$Recycle.Bin') === "'C:\\$Recycle.Bin'")
  check('Windows asks with Get-Command',
    WINDOWS.existsTool('rg') === 'if (Get-Command rg -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }')
  check('Windows is not POSIX', WINDOWS.isPosix === false && isPosix({ os: 'windows' }) === false)
}

// ---------------------------------------------------------------------------
// 3. The invocation survives both possible default shells
// ---------------------------------------------------------------------------
console.log('\n[3] the encoded invocation')
{
  const script = WINDOWS.shellScript({ command: 'Get-Location', workdir: 'C:\\a b' })
  const command = WINDOWS.shellCommand({ command: 'Get-Location', workdir: 'C:\\a b' })
  check('it starts pwsh with the three flags', command.startsWith('pwsh -NoLogo -NonInteractive -EncodedCommand '), command.slice(0, 60))
  check('nothing but base64 follows the flag', /^[A-Za-z0-9+/=]+$/u.test(command.split(' ').at(-1)), command.split(' ').at(-1)?.slice(0, 20))

  const encoded = command.split(' ').at(-1)
  const decoded = Buffer.from(encoded, 'base64').toString('utf16le')
  check('the payload decodes back to the exact script (UTF-16LE)', decoded === script, JSON.stringify(decoded))
  check('no quote character reaches the remote shell',
    !/['"]/u.test(encoded), encoded)
}

// ---------------------------------------------------------------------------
// 4. The dialect follows the probe, and only `windows` changes anything
// ---------------------------------------------------------------------------
console.log('\n[4] dialect selection')
{
  check('a windows host gets Windows', dialectFor({ os: 'windows' }) === WINDOWS)
  check('a posix host gets POSIX', dialectFor({ os: 'posix' }) === POSIX)
  check('an UNPROBED host keeps POSIX (existing Linux users must not break)', dialectFor(undefined) === POSIX)
  check('an unknown OS keeps POSIX', dialectFor({ os: 'unknown' }) === POSIX)
  check('a missing environment keeps POSIX', dialectFor({}) === POSIX)
}

// ---------------------------------------------------------------------------
// 5. The terminal starts pwsh on Windows, without a POSIX `cd`
// ---------------------------------------------------------------------------
console.log('\n[5] the terminal')
{
  const { engine, opens } = fakePtyEngine()
  const windowsEngine = { ...engine, environmentOf: () => ({ os: 'windows' }) }
  const router = new RemoteTerminalRouter({ engine: windowsEngine })
  await router.spawnTerminal({
    cwd: 'ssh://win/C:/Users/dev/proj',
    argv: ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\pwsh.exe', '-NoLogo'],
    rows: 24,
    cols: 80,
  })
  const command = opens[0]?.command ?? ''
  check('a Windows host starts pwsh', command === windowsTerminalCommand() && command === 'exec pwsh -NoLogo', command)
  check('...and sends no POSIX cd prefix', !command.includes('cd ') && !command.includes(' sh -l'), command)

  const posix = fakePtyEngine()
  const posixRouter = new RemoteTerminalRouter({ engine: { ...posix.engine, environmentOf: () => ({ os: 'posix' }) } })
  await posixRouter.spawnTerminal({ cwd: 'ssh://alpha/home/dev/proj', argv: ['bash'], rows: 24, cols: 80 })
  check('a POSIX host still gets its cd + sh -l',
    /^cd '\/home\/dev\/proj' && (exec sh -l|if command -v bash)/u.test(posix.opens[0]?.command ?? ''),
    posix.opens[0]?.command)
}

// ---------------------------------------------------------------------------
// 6. The other two integration points say what they do
// ---------------------------------------------------------------------------
console.log('\n[6] the integration points')
{
  const shellSource = readFileSync(path.join(pluginRoot, 'lib/patch/patch-shell.js'), 'utf8')
  check('the shell seam builds its script through the dialect',
    /dialectFor\(environment\)\.shellCommand/u.test(shellSource), 'patch-shell.js')
  check('...reading the probed environment for the host',
    /environmentOf\?\.\(parts\.alias\)/u.test(shellSource), 'patch-shell.js')

  const entriesSource = readFileSync(path.join(pluginRoot, 'lib/routes/entries.js'), 'utf8')
  check('the picker skips its POSIX `ls` fast path on Windows',
    /environmentOf\?\.\(alias\)\?\.os === 'windows'\) return null/u.test(entriesSource), 'entries.js')

  const engineSource = readFileSync(path.join(pluginRoot, 'lib/engine/engine.js'), 'utf8')
  check('the probe asks the OS question exactly once per host',
    /osQueries\.get\(alias\)/u.test(engineSource) && /osQueries\.set\(alias, verdict\)/u.test(engineSource))
  check('...and a reconnect clears the cached verdict',
    /osQueries\.delete\(alias\)/u.test(engineSource))
  check('the probe script reports uname', /dsh-env:os:/u.test(engineSource))
}

// ---------------------------------------------------------------------------
// 7. Windows is reported as unsupported, not as missing
// ---------------------------------------------------------------------------
console.log('\n[7] the self-check')
{
  const windows = selfCheck({}, { os: 'windows' })
  check('every row is unsupported on Windows',
    windows.rows.length > 0 && windows.rows.every(row => row.state === 'unsupported'),
    JSON.stringify(windows.rows.map(row => row.state)))
  check('...with an install hint for none of them (installing cannot help)',
    windows.rows.every(row => row.install === undefined))
  check('...and nothing is listed as missing', windows.missing.length === 0, JSON.stringify(windows.missing))
  const text = renderSelfCheck(windows)
  check('the text says UNSUPPORTED, not MISSING or UNKNOWN',
    text.includes('UNSUPPORTED rg') && !text.includes('MISSING rg') && !text.includes('UNKNOWN rg'), text.split('\n')[0])

  const posix = selfCheck({}, { os: 'posix' })
  check('a POSIX host with an unanswered probe still says UNKNOWN',
    posix.rows.every(row => row.state === 'unknown'), JSON.stringify(posix.rows.map(row => row.state)))
}

// ---------------------------------------------------------------------------
// 8. The model-facing guidance explains the difference
// ---------------------------------------------------------------------------
console.log('\n[8] the guidance')
{
  check('it names the PowerShell dialect', SSH_WORKSPACE_GUIDANCE.includes('PowerShell'))
  check('it says which features are not offered there',
    /glob \/ grep（rg）.*git.*inotifywait/su.test(SSH_WORKSPACE_GUIDANCE))
  check('it says the OS comes from status', SSH_WORKSPACE_GUIDANCE.includes('environment.os'))
  check('the POSIX paragraph survives, so Linux users read what they read before',
    SSH_WORKSPACE_GUIDANCE.includes('以 POSIX shell（bash/sh）语义执行'))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
if (failures > 0) process.exitCode = 1
