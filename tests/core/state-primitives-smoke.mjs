/**
 * The two primitives every state file sits on: an atomic replace and a lock.
 *
 * Both were rebuilt in FF/22 because both failed in the same shape — quietly
 * doing LESS than they claimed. `writeFileAtomic` is the staging-write-plus-
 * rename that guarantees a reader sees the old document or the new one;
 * `withFileLock` is the cross-process guard that had to become fail-closed
 * (P24) after it treated "I could not open the lock" as "I hold the lock".
 *
 * The assertions here are about the failure paths, because the success paths of
 * both primitives are one line long and impossible to get wrong:
 *
 *  - a staging file must never be left behind, on any outcome;
 *  - the staging name must not be guessable, or a pre-created file at that path
 *    becomes the write target;
 *  - a lock must be released only by the holder, must not be taken over when it
 *    is stale, and must report that state so an operator can act on it.
 *
 * Run: node tests/core/state-primitives-smoke.mjs
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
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

console.log('\n=== state primitives smoke ===\n')

const { writeFileAtomic } = await import(
  pathToFileURL(path.join(pluginRoot, 'src/core/atomic-write.js')).href
)
const { LOCK_STALE_MS, LOCK_WAIT_MS, LockError, withFileLock } = await import(
  pathToFileURL(path.join(pluginRoot, 'src/core/file-lock.js')).href
)

const scratch = mkdtempSync(path.join(tmpdir(), 'dsh-sshwsp-primitives-'))
const leftovers = dir => readdirSync(dir).filter(name => name.includes('.tmp-'))

try {
  // -------------------------------------------------------------------------
  console.log('[1] writeFileAtomic publishes by rename')
  // -------------------------------------------------------------------------
  {
    const file = path.join(scratch, 'doc.json')
    writeFileAtomic(file, '{"version":1}\n')
    check('the document appears with the text it was given',
      readFileSync(file, 'utf8') === '{"version":1}\n')
    check('no staging file is left beside it', leftovers(scratch).length === 0,
      JSON.stringify(leftovers(scratch)))

    writeFileAtomic(file, '{"version":2}\n')
    check('a second write replaces the first',
      readFileSync(file, 'utf8') === '{"version":2}\n')
    check('...still leaving no staging file', leftovers(scratch).length === 0,
      JSON.stringify(leftovers(scratch)))
  }

  // -------------------------------------------------------------------------
  console.log('[2] the staging name is not guessable')
  // -------------------------------------------------------------------------
  {
    // A deterministic `doc.json.tmp` would let a pre-created file or link at
    // that path become the write target. The name carries random bytes, so two
    // writes in the same millisecond cannot collide either.
    const dir = path.join(scratch, 'staging')
    mkdirSync(dir)
    const file = path.join(dir, 'state.json')
    const seen = new Set()
    for (let round = 0; round < 12; round += 1) {
      writeFileAtomic(file, `round ${round}\n`)
      // Nothing to observe after the fact (the staging name is gone), so the
      // observable property is the absence of a fixed name and the presence of
      // a random one DURING the write — checked below by pre-creating it.
      seen.add(readFileSync(file, 'utf8'))
    }
    check('every round published its own text', seen.size === 12, String(seen.size))
    check('a fixed staging name is not left as a landing spot',
      !existsSync(`${file}.tmp`) && !existsSync(`${file}.tmp-`),
      JSON.stringify(readdirSync(dir)))
  }
  {
    // The real property: a squatter at the OLD predictable name must be neither
    // written through nor deleted by a write that chose a random name.
    const dir = path.join(scratch, 'squat')
    mkdirSync(dir)
    const file = path.join(dir, 'state.json')
    const squatter = `${file}.tmp`
    writeFileSync(squatter, 'squatter\n')
    writeFileAtomic(file, 'mine\n')
    check('the write published to the destination', readFileSync(file, 'utf8') === 'mine\n')
    check('the squatter file was not used as the staging target',
      readFileSync(squatter, 'utf8') === 'squatter\n')
  }

  // -------------------------------------------------------------------------
  console.log('[3] a failed write leaves neither a staging file nor a new file')
  // -------------------------------------------------------------------------
  {
    // A directory where the destination should be makes the RENAME fail after
    // the staging write succeeded — the case where a naive implementation
    // leaves the temp file behind and reports an error the caller cannot clean.
    const dir = path.join(scratch, 'blocked')
    mkdirSync(dir)
    const blocker = path.join(dir, 'taken')
    mkdirSync(blocker)
    let error
    try {
      writeFileAtomic(blocker, 'text\n')
    } catch (caught) {
      error = caught
    }
    check('a rename onto a directory fails', error !== undefined, String(error))
    check('...and no staging file survives it', leftovers(dir).length === 0,
      JSON.stringify(leftovers(dir)))
    check('...and the directory is still a directory', statSync(blocker).isDirectory())
  }

  // -------------------------------------------------------------------------
  console.log('[4] the mode is applied and defaults to owner-only')
  // -------------------------------------------------------------------------
  if (process.platform !== 'win32') {
    const file = path.join(scratch, 'mode.json')
    writeFileAtomic(file, '{}\n')
    check('the default mode is 0600', (statSync(file).mode & 0o777) === 0o600,
      (statSync(file).mode & 0o777).toString(8))

    writeFileAtomic(file, '{}\n', { mode: 0o644 })
    check('an explicit mode is applied', (statSync(file).mode & 0o777) === 0o644,
      (statSync(file).mode & 0o777).toString(8))

    writeFileSync(file, '{}\n')
    writeFileAtomic(file, '{"again":true}\n')
    check('an existing file is tightened back to the default',
      (statSync(file).mode & 0o777) === 0o600, (statSync(file).mode & 0o777).toString(8))
  }

  // -------------------------------------------------------------------------
  console.log('[5] the lock is taken, released, and not left behind')
  // -------------------------------------------------------------------------
  {
    const dir = path.join(scratch, 'lock-basic')
    mkdirSync(dir)
    const file = path.join(dir, 'hosts.json')
    let ran = false
    const result = withFileLock(file, () => { ran = true; return 'value' })
    check('the critical section runs', ran === true)
    check('its return value is handed back', result === 'value')
    check('no lock file survives', !existsSync(`${file}.lock`))
  }

  // -------------------------------------------------------------------------
  console.log('[6] a lock that cannot be taken is a refusal (fail closed)')
  // -------------------------------------------------------------------------
  {
    // P24's whole point: the old implementation treated "I could not create the
    // lock" as "I hold it" and wrote anyway. The section must NOT run.
    const dir = path.join(scratch, 'lock-held')
    mkdirSync(dir)
    const file = path.join(dir, 'hosts.json')
    writeFileSync(`${file}.lock`, 'someone-else')
    let ran = false
    let error
    try {
      withFileLock(file, () => { ran = true }, { waitMs: 30 })
    } catch (caught) {
      error = caught
    }
    check('a held lock refuses the write', error instanceof LockError, String(error))
    check('...the section never ran', ran === false)
    check('...the code is LOCKED', error?.code === 'LOCKED', String(error?.code))
    check('...the message names the file to inspect',
      String(error?.message).includes(`${file}.lock`), String(error?.message))
    check('...and a live lock is left in place for its owner',
      readFileSync(`${file}.lock`, 'utf8') === 'someone-else')
  }

  // -------------------------------------------------------------------------
  console.log('[7] a stale lock is reported, not taken over')
  // -------------------------------------------------------------------------
  {
    // Without an atomic compare-and-delete, two contenders can both decide a
    // lock is stale and the slower one then deletes the winner's fresh lock.
    // The documented behaviour is therefore: refuse, and say it is stale.
    const dir = path.join(scratch, 'lock-stale')
    mkdirSync(dir)
    const file = path.join(dir, 'hosts.json')
    const lockPath = `${file}.lock`
    writeFileSync(lockPath, 'crashed-process')
    const old = new Date(Date.now() - LOCK_STALE_MS - 5_000)
    utimesSync(lockPath, old, old)

    let ran = false
    let error
    try {
      withFileLock(file, () => { ran = true }, { waitMs: 20 })
    } catch (caught) {
      error = caught
    }
    check('a stale lock refuses rather than taking over', error instanceof LockError, String(error))
    check('...the section never ran', ran === false)
    check('...the message says the lock is stale', /stale/u.test(String(error?.message)),
      String(error?.message))
    check('...and tells the operator to verify and remove it',
      /verify no other DSH instance/u.test(String(error?.message)), String(error?.message))
    check('...and the stale lock is left for that operator', existsSync(lockPath))

    // Removing it by hand unblocks the next write — the documented escape hatch.
    rmSync(lockPath)
    check('removing the lock by hand lets the next write through',
      withFileLock(file, () => 'ok') === 'ok')
  }

  // -------------------------------------------------------------------------
  console.log('[8] a lock nobody can create is a refusal too')
  // -------------------------------------------------------------------------
  {
    // Not EEXIST: the parent directory does not exist, so `open(..., 'wx')`
    // fails with ENOENT. This used to fall into the "keep going" branch.
    const file = path.join(scratch, 'missing-dir', 'hosts.json')
    let ran = false
    let error
    try {
      withFileLock(file, () => { ran = true }, { waitMs: 20 })
    } catch (caught) {
      error = caught
    }
    check('an uncreatable lock refuses the write', error instanceof LockError, String(error))
    check('...the section never ran', ran === false)
    check('...and the message carries the underlying reason',
      /cannot lock the/u.test(String(error?.message)), String(error?.message))
  }

  // -------------------------------------------------------------------------
  console.log('[9] only the holder deletes the lock')
  // -------------------------------------------------------------------------
  {
    // A holder that lost its lock (an operator removed it, another process took
    // it) must not delete the NEW holder's file on the way out: the release
    // compares the owner token first.
    const dir = path.join(scratch, 'lock-ownership')
    mkdirSync(dir)
    const file = path.join(dir, 'hosts.json')
    const lockPath = `${file}.lock`
    withFileLock(file, () => {
      // Simulate the lock being stolen mid-section.
      writeFileSync(lockPath, 'a-different-owner')
    })
    check('a lock taken over mid-section is not deleted by the loser',
      existsSync(lockPath), 'the release removed a lock it did not own')
    rmSync(lockPath)
  }

  // -------------------------------------------------------------------------
  console.log('[10] a throwing section still releases')
  // -------------------------------------------------------------------------
  {
    const dir = path.join(scratch, 'lock-throw')
    mkdirSync(dir)
    const file = path.join(dir, 'hosts.json')
    let error
    try {
      withFileLock(file, () => { throw new Error('inside') })
    } catch (caught) {
      error = caught
    }
    check('the section error propagates', String(error?.message) === 'inside')
    check('...and the lock is released anyway', !existsSync(`${file}.lock`))
    check('...so the next write goes through',
      withFileLock(file, () => 'ok') === 'ok')
  }

  // -------------------------------------------------------------------------
  console.log('[11] the timing constants')
  // -------------------------------------------------------------------------
  check('a writer waits 2 s before refusing', LOCK_WAIT_MS === 2_000, String(LOCK_WAIT_MS))
  check('a lock is called stale after 10 s', LOCK_STALE_MS === 10_000, String(LOCK_STALE_MS))
  check('stale is well past wait, so waiting never looks stale',
    LOCK_STALE_MS > LOCK_WAIT_MS, `${LOCK_STALE_MS} vs ${LOCK_WAIT_MS}`)

  // -------------------------------------------------------------------------
  console.log('[12] the store actually goes through these primitives')
  // -------------------------------------------------------------------------
  // Both modules were written to be used. A suite that only drove them directly
  // would stay green while the store kept its own copy of the logic — which is
  // exactly the state FF/22 found.
  {
    const storeSource = readFileSync(path.join(pluginRoot, 'src/hosts/store.js'), 'utf8')
    const logSource = readFileSync(path.join(pluginRoot, 'src/engine/command-log.js'), 'utf8')
    check('the host store imports the lock',
      /from '\.\.\/core\/file-lock\.js'/u.test(storeSource))
    check('...and the atomic replace',
      /from '\.\.\/core\/atomic-write\.js'/u.test(storeSource))
    check('the command log imports the lock too',
      /from '\.\.\/core\/file-lock\.js'/u.test(logSource))
    check('...and writes atomically', /writeFileAtomic/u.test(logSource))
    // One implementation each: a second copy is how the two drift.
    check('the store does not implement its own rename-into-place',
      !/renameSync\(/u.test(storeSource), 'store.js calls renameSync directly')
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
