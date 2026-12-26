/**
 * store-secrets smoke suite: store-lock, secrets, recent-hosts merged.
 *
 * Every assertion from the original suites is kept; each source suite is its own
 * section below. Run: node tests/hosts/store-secrets-smoke.mjs
 */

import path from 'node:path'
import { HostStore } from '../../src/hosts/hosts.js'
import { HostConfigStore, SecretCodec, isEncrypted, keyPath } from '../../src/hosts/store.js'
import {
  createLinuxLibsecretVault,
  createMacKeychainVault,
  createSecretVault,
  createWindowsDpapiVault,
  VAULT_ERROR,
  VAULT_UNAVAILABLE,
} from '../../src/hosts/secret-vault.js'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

let totalPassed = 0
let totalFailures = 0

await (async () => {
// ---------------------------------------------------------------------------
// store-lock-smoke.mjs
// ---------------------------------------------------------------------------
/**
 * Behavioural check for 6.4: the store's cross-process write lock.
 *
 * `#writeDocument` is read-modify-write; two DSH instances editing the same
 * $DSH_HOME/dsh-ssh.json used to let the later rename silently discard the
 * other's section. The lock is a sibling `*.lock` created with `open(...,'wx')`,
 * which is atomic on POSIX and Windows alike.
 *
 */
const here = path.dirname(fileURLToPath(import.meta.url))

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

const entry = (alias) => ({ alias, host: `${alias}.example`, port: 22, user: 'u', auth: { kind: 'agent' } })
const readDoc = (file) => JSON.parse(readFileSync(file, 'utf8'))
const aliasesOf = (file) => readDoc(file).hosts.map(h => h.alias)

console.log('\n=== store lock smoke ===\n')

// --- basic write + lock hygiene -------------------------------------------
{
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-store-lock-'))
  const file = path.join(dir, 'dsh-ssh.json')
  try {
    const store = new HostConfigStore(file)
    store.save([entry('alpha')])
    check('a plain save persists the entries', JSON.stringify(aliasesOf(file)) === '["alpha"]', JSON.stringify(aliasesOf(file)))
    check('no lock file is left behind', !existsSync(`${file}.lock`))

    const second = new HostConfigStore(file)
    second.save([...second.load(), entry('beta')])
    check('a second writer merges onto what is already there',
      JSON.stringify(aliasesOf(file)) === '["alpha","beta"]', JSON.stringify(aliasesOf(file)))

    // A section this plugin does not own must survive a rewrite.
    const doc = readDoc(file)
    doc.foreignSection = { keep: true }
    writeFileSync(file, JSON.stringify(doc, null, 2))
    store.save([...store.load(), entry('gamma')])
    check('a foreign top-level section survives a rewrite',
      readDoc(file).foreignSection?.keep === true)

    // A stale lock is a REFUSAL, not a takeover. Without an atomic
    // compare-and-delete, two contenders can both decide a lock is stale and
    // the slower one then deletes the winner's fresh lock — so the protocol is
    // deliberately fail-closed and tells the operator which file to remove.
    writeFileSync(`${file}.lock`, 'stale')
    const old = new Date(Date.now() - 60_000)
    utimesSync(`${file}.lock`, old, old)
    let refused
    try {
      store.save([...store.load(), entry('delta')])
    } catch (error) {
      refused = error
    }
    check('a stale lock is refused, not silently taken over',
      refused?.code === 'STORE_UNREADABLE' && /stale lock/u.test(String(refused?.message)),
      String(refused?.message))
    check('...the refusal names the lock file to remove',
      String(refused?.message).includes(`${file}.lock`), String(refused?.message))
    check('...and the stale lock is left in place for the operator', existsSync(`${file}.lock`))
    rmSync(`${file}.lock`)
    store.save([...store.load(), entry('delta')])
    check('removing the lock by hand unblocks the next write',
      aliasesOf(file).includes('delta'), JSON.stringify(aliasesOf(file)))

    // A fresh lock is respected: a concurrent writer WAITS for it instead of
    // clobbering, and completes once the holder releases. `spawnSync` would
    // block this process and make "release while waiting" impossible, so the
    // child runs asynchronously and the release happens inside its wait window.
    writeFileSync(`${file}.lock`, 'held')
    const waitStart = Date.now()
    const child = spawn(process.execPath, [
      '-e',
      `import(${JSON.stringify(new URL('../../src/hosts/store.js', import.meta.url).href)}).then(m => {
         const s = new m.HostConfigStore(${JSON.stringify(file)});
         s.save([...s.load(), ${JSON.stringify(entry('waited'))}]);
       })`,
    ], { stdio: ['ignore', 'ignore', 'pipe'] })
    let childStderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { childStderr += chunk })
    const childExit = new Promise((resolve) => {
      child.on('exit', (code) => resolve(code ?? 1))
      child.on('error', () => resolve(1))
      setTimeout(() => resolve(child.kill() ? 1 : 1), 15_000).unref?.()
    })
    // Released just after the child has started waiting, still inside
    // LOCK_WAIT_MS (2 s), so the child must acquire and write.
    await new Promise(resolve => setTimeout(resolve, 600))
    rmSync(`${file}.lock`, { force: true })
    const waitElapsed = Date.now() - waitStart
    const childCode = await childExit
    check('a live lock makes the writer wait rather than clobber',
      waitElapsed >= 500, `${waitElapsed}ms`)
    check('the waiting writer still completed',
      childCode === 0 && aliasesOf(file).includes('waited'),
      `${childCode} ${childStderr.slice(0, 200)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// --- two processes editing concurrently must not lose either side ----------
{
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-store-race-'))
  const file = path.join(dir, 'dsh-ssh.json')
  try {
    new HostConfigStore(file).save([])
    const aliases = Array.from({ length: 6 }, (_, i) => `host${i}`)
    // mutateHosts reads and writes inside one locked section, which is what
    // makes concurrent add-a-host safe across processes.
    const script = `import(${JSON.stringify(new URL('../../src/hosts/store.js', import.meta.url).href)}).then(m => {
      const s = new m.HostConfigStore(${JSON.stringify(file)});
      for (let i = 0; i < 12; i += 1) {
        const alias = process.argv[1] + '-' + i;
        s.mutateHosts(entries => [...entries, { alias, host: alias + '.example', port: 22, user: 'u', auth: { kind: 'agent' } }]);
      }
    })`

    const { spawn } = await import('node:child_process')
    const running = aliases.map(alias => new Promise((resolve) => {
      const child = spawn(process.execPath, ['-e', script, alias], { stdio: ['ignore', 'ignore', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('close', (status) => resolve({ alias, status, stderr }))
    }))
    const results = await Promise.all(running)

    check('every concurrent writer exited cleanly',
      results.every(r => r.status === 0),
      results.filter(r => r.status !== 0).map(r => `${r.alias}: ${r.stderr.slice(0, 160)}`).join(' | '))

    const final = new Set(aliasesOf(file))
    const expected = aliases.length * 12
    check(`concurrent mutateHosts loses nothing (${final.size}/${expected})`,
      final.size === expected, `missing ${expected - final.size}`)
    check('no lock file is left behind after the race', !existsSync(`${file}.lock`))
    check('no staging temp files are left behind',
      readdirSync(dir).filter(n => n.includes('.tmp-')).length === 0,
      JSON.stringify(readdirSync(dir)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// --- save() is replace-semantics; document that the lock cannot rescue it ---
{
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-store-replace-'))
  const file = path.join(dir, 'dsh-ssh.json')
  try {
    writeFileSync(file, '{}')
    const a = new HostConfigStore(file)
    const b = new HostConfigStore(file)
    const aSnapshot = a.load()
    const bSnapshot = b.load()
    a.save([...aSnapshot, entry('a1')])
    b.save([...bSnapshot, entry('b1')])
    // Both writes are locked and atomic, but b's base predates a's commit.
    check('save() from a stale snapshot replaces rather than merges (documented behaviour)',
      JSON.stringify(aliasesOf(file)) === '["b1"]', JSON.stringify(aliasesOf(file)))

    // The same interleaving through mutateHosts keeps both.
    writeFileSync(file, '{}')
    const c = new HostConfigStore(file)
    const d = new HostConfigStore(file)
    c.mutateHosts(entries => [...entries, entry('c1')])
    d.mutateHosts(entries => [...entries, entry('d1')])
    check('the same interleaving via mutateHosts keeps both entries',
      JSON.stringify(aliasesOf(file)) === '["c1","d1"]', JSON.stringify(aliasesOf(file)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

  totalPassed += (typeof passed !== 'undefined' ? passed : (typeof passes !== 'undefined' ? passes : 0))
  totalFailures += (typeof failures !== 'undefined' ? (Array.isArray(failures) ? failures.length : failures) : 0)
})()

await (async () => {
// ---------------------------------------------------------------------------
// secrets-smoke.mjs
// ---------------------------------------------------------------------------
/**
 * Encrypted-secret checks: at-rest encryption of stored SSH secrets.
 *
 * The shared host store must never hold a password or key passphrase in
 * plaintext. This suite drives the store directly (no DSH tree, no SSH host):
 * it writes hosts with secrets, and inspects both the file on disk and what the
 * store hands back to the engine.
 *
 */
console.log('\n=== secrets smoke ===\n')

const home = mkdtempSync(path.join(tmpdir(), 'dsh-secrets-'))
process.env.DSH_HOME = home
const storeFile = path.join(home, 'dsh-ssh.json')
const sshConfig = path.join(home, 'ssh_config')
writeFileSync(sshConfig, '', 'utf8')

const read = () => readFileSync(storeFile, 'utf8')
const parsed = () => JSON.parse(read())

let failures = 0
let passes = 0
function check (label, ok, detail) {
  if (ok) {
    passes += 1
    console.log(`  PASS  ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

function entry (alias, auth) {
  return { alias, host: `${alias}.example.com`, port: 22, user: 'root', auth }
}

try {
  const store = new HostConfigStore(storeFile)
  check('the key file is only created on demand', !existsSync(keyPath()))

  // -- create: the password reaches the file only as ciphertext -------------
  store.create(entry('alpha', { kind: 'password', password: 'hunter2' }))
  const alpha = parsed().hosts.find(item => item.alias === 'alpha')
  check('password is not written in plaintext', !read().includes('hunter2'))
  check('entry auth carries no secret field', alpha.auth.password === undefined && alpha.auth.kind === 'password', JSON.stringify(alpha.auth))
  check('ciphertext is stored under the plugin-owned section', isEncrypted(parsed().secrets?.alpha?.password))
  check('secretFor decrypts back to the original value', store.secretFor('alpha')?.password === 'hunter2', JSON.stringify(store.secretFor('alpha')))
  check('the key file exists once a secret is stored', existsSync(keyPath()))

  // -- key file ------------------------------------------------------------
  const rawKey = Buffer.from(readFileSync(keyPath(), 'utf8').trim(), 'base64')
  check('key file holds a 32-byte key', rawKey.length === 32, `length=${rawKey.length}`)
  if (process.platform !== 'win32') {
    check('key file is owner-only (0600)', (statSync(keyPath()).mode & 0o777) === 0o600, `mode=${(statSync(keyPath()).mode & 0o777).toString(8)}`)
  }
  // chmod is best-effort on win32, so these mode assertions are skipped there
  // just like the key-file check above.
  const fileMode = (file) => statSync(file).mode & 0o777
  if (process.platform !== 'win32') {
    check('store file is owner-only (0600) after create',
      fileMode(storeFile) === 0o600, `mode=${fileMode(storeFile).toString(8)}`)
  }

  // -- blank field keeps the stored secret ---------------------------------
  store.update('alpha', entry('alpha', { kind: 'password', password: '' }))
  check('a blank password keeps the stored secret', store.secretFor('alpha')?.password === 'hunter2')
  store.update('alpha', entry('alpha', { kind: 'password', password: 'hunter3' }))
  check('a new password replaces the stored secret', store.secretFor('alpha')?.password === 'hunter3')
  check('the replaced value is never written in plaintext', !read().includes('hunter3'))
  if (process.platform !== 'win32') {
    check('store file stays owner-only (0600) after an update',
      fileMode(storeFile) === 0o600, `mode=${fileMode(storeFile).toString(8)}`)
  }

  // -- create without a password is still rejected -------------------------
  let refused = false
  try {
    store.create(entry('nopass', { kind: 'password', password: '' }))
  } catch (error) {
    refused = /a password is required/u.test(String(error.message))
  }
  check('password auth without a password is rejected', refused)

  // -- non-password auth stores no secret ----------------------------------
  store.create(entry('gamma', { kind: 'agent' }))
  check('agent auth stores no secret entry', parsed().secrets?.gamma === undefined)
  check('secretFor is undefined without a secret', store.secretFor('gamma') === undefined)

  // -- rename moves the secret, delete drops it ----------------------------
  store.update('alpha', entry('beta', { kind: 'password', password: '' }))
  check('rename moves the secret to the new alias', parsed().secrets?.alpha === undefined && store.secretFor('beta')?.password === 'hunter3')
  if (process.platform !== 'win32') {
    check('store file stays owner-only (0600) after a rename write',
      fileMode(storeFile) === 0o600, `mode=${fileMode(storeFile).toString(8)}`)
  }
  store.delete('beta')
  check('delete drops the stored secret', parsed().secrets?.beta === undefined && parsed().hosts.every(item => item.alias !== 'beta'))
  if (process.platform !== 'win32') {
    check('store file stays owner-only (0600) after a delete write',
      fileMode(storeFile) === 0o600, `mode=${fileMode(storeFile).toString(8)}`)
    check('key file stays owner-only (0600) after later store writes',
      fileMode(keyPath()) === 0o600, `mode=${fileMode(keyPath()).toString(8)}`)
  }

  // -- proxyJump normalization and write-time validation --------------------
  store.create({ ...entry('jumped', { kind: 'agent' }), proxyJump: ['  bastion ', ' deploy@inner:2222 ', ''] })
  check('create normalizes proxyJump into a trimmed string array',
    JSON.stringify(parsed().hosts.find(item => item.alias === 'jumped')?.proxyJump) ===
      JSON.stringify(['bastion', 'deploy@inner:2222']),
    JSON.stringify(parsed().hosts.find(item => item.alias === 'jumped')?.proxyJump))
  store.update('jumped', { proxyJump: ['none'] })
  check("['none'] clears the stored chain without writing 'none'",
    JSON.stringify(parsed().hosts.find(item => item.alias === 'jumped')?.proxyJump) === '[]',
    JSON.stringify(parsed().hosts.find(item => item.alias === 'jumped')?.proxyJump))
  store.update('jumped', { proxyJump: ['bastion'] })
  store.update('jumped', { description: 'note only' })
  check('an update without proxyJump keeps the stored chain',
    JSON.stringify(parsed().hosts.find(item => item.alias === 'jumped')?.proxyJump) === '["bastion"]',
    JSON.stringify(parsed().hosts.find(item => item.alias === 'jumped')?.proxyJump))
  // A hand-written string is readable; writing the entry back normalizes it.
  const legacyDoc = parsed()
  legacyDoc.hosts.find(item => item.alias === 'jumped').proxyJump = 'legacyA,legacyB'
  writeFileSync(storeFile, JSON.stringify(legacyDoc), 'utf8')
  store.update('jumped', { description: 'rewrite' })
  check('a legacy string chain is normalized to an array on write',
    JSON.stringify(parsed().hosts.find(item => item.alias === 'jumped')?.proxyJump) === '["legacyA","legacyB"]',
    JSON.stringify(parsed().hosts.find(item => item.alias === 'jumped')?.proxyJump))
  for (const [label, hops, pattern] of [
    ['non-array', 'bastion', /array of strings/u],
    ['self-reference', ['jumped'], /itself/u],
    ['duplicate', ['a', 'a:22'], /twice/u],
    ['none mixed', ['a', 'none'], /none/u],
    ['over the hop cap', Array.from({ length: 9 }, (_, i) => `h${i}`), /8/u],
  ]) {
    let refused
    try { store.update('jumped', { proxyJump: hops }) } catch (error) { refused = error }
    check(`the store refuses ${label} with STORE_INVALID before writing`,
      refused?.code === 'STORE_INVALID' && pattern.test(refused.message), `${refused?.code}: ${refused?.message}`)
  }
  check('a refused chain left the stored chain untouched',
    JSON.stringify(parsed().hosts.find(item => item.alias === 'jumped')?.proxyJump) === '["legacyA","legacyB"]',
    JSON.stringify(parsed().hosts.find(item => item.alias === 'jumped')?.proxyJump))

  // -- the engine-facing descriptor gets the decrypted value ---------------
  const hosts = new HostStore(sshConfig, store)
  store.create(entry('delta', { kind: 'password', password: 'open-sesame' }))
  check('resolve hands the decrypted password to the engine', hosts.resolve('delta').auth.password === 'open-sesame')

  // -- startup migration of legacy plaintext -------------------------------
  const legacy = {
    version: 1,
    hosts: [
      { alias: 'legacy', host: 'legacy.example.com', port: 22, user: 'root', auth: { kind: 'password', password: 'old-pass' } },
      { alias: 'legacykey', host: 'legacykey.example.com', port: 22, user: 'root', auth: { kind: 'key', keyPath: '/tmp/id_ed25519', passphrase: 'old-phrase' } },
      { alias: 'plain', host: 'plain.example.com', port: 22, user: 'root', auth: { kind: 'agent' } },
    ],
    knownHosts: { legacy: { fingerprint: 'SHA256:x' } },
  }
  writeFileSync(storeFile, `${JSON.stringify(legacy, null, 2)}\n`, 'utf8')
  const legacyStore = new HostConfigStore(storeFile)
  const migrated = legacyStore.encryptStoredSecrets()
  check('migration reports both hosts', migrated === 2, `migrated=${migrated}`)
  check('migration leaves no plaintext behind', !read().includes('old-pass') && !read().includes('old-phrase'))
  check('migration preserves the decrypted secrets', legacyStore.secretFor('legacy')?.password === 'old-pass' && legacyStore.secretFor('legacykey')?.passphrase === 'old-phrase')
  check('migration drops the secret from the entry', parsed().hosts.find(item => item.alias === 'legacy').auth.password === undefined)
  check('migration keeps the unknown sections', parsed().knownHosts?.legacy?.fingerprint === 'SHA256:x')
  const stamp = statSync(storeFile).mtimeMs
  check('a second migration is a no-op', legacyStore.encryptStoredSecrets() === 0 && statSync(storeFile).mtimeMs === stamp)

  // -- a different key cannot open the store -------------------------------
  const otherKey = path.join(home, 'other.key')
  writeFileSync(otherKey, `${Buffer.alloc(32, 7).toString('base64')}\n`, 'utf8')
  const foreign = new HostConfigStore(storeFile, new SecretCodec({ path: otherKey }))
  let foreignError
  try {
    foreign.secretFor('legacy')
  } catch (error) {
    foreignError = String(error.message)
  }
  check('a foreign key fails loudly', typeof foreignError === 'string' && /cannot read the stored secret for host/u.test(foreignError), foreignError)

  // -- a plaintext secret from ~/.ssh/config still resolves ----------------
  writeFileSync(sshConfig, 'Host fromconfig\n  HostName 10.0.0.9\n  User deploy\n  Password mine\n', 'utf8')
  check('ssh-config plaintext keeps working', new HostStore(sshConfig, store).resolve('fromconfig').auth.password === 'mine')
  check('ssh-config is never rewritten as ciphertext', readFileSync(sshConfig, 'utf8').includes('Password mine'))
  // The key file outlives every edit and the ssh-config fallback: only the
  // deletion of the last secret would let it go. It is named for that claim,
  // not repeated from the "on demand" assertion at the top — a duplicate label
  // makes two opposite conditions look like one passing test.
  check('the key file survives edits and the ssh-config fallback', existsSync(keyPath()))
} finally {
  rmSync(home, { recursive: true, force: true })
}

// -- migration from the legacy root paths ----------------------------------
//
// Older releases kept dsh-ssh.json / dsh-ssh.key directly under $DSH_HOME.
// The default store must read them there and write the document to the new
// private subdirectory on the first save, without losing hosts or secrets.
{
  const legacyHome = mkdtempSync(path.join(tmpdir(), 'dsh-migrate-'))
  process.env.DSH_HOME = legacyHome
  const legacyJson = path.join(legacyHome, 'dsh-ssh.json')
  const legacyKey = path.join(legacyHome, 'dsh-ssh.key')
  const newDir = path.join(legacyHome, 'dsh-ssh-workspace')
  const newJson = path.join(newDir, 'dsh-ssh.json')
  const newKey = path.join(newDir, 'dsh-ssh.key')
  const migratedEntry = { alias: 'legacy-host', host: 'legacy.example.com', port: 22, user: 'root', auth: { kind: 'password' } }
  // A real key so the ciphertext in the legacy document is decryptable.
  const codec = new SecretCodec({ path: legacyKey })
  const cipher = codec.encrypt('legacy-secret')
  writeFileSync(legacyJson, `${JSON.stringify({
    version: 1,
    hosts: [migratedEntry],
    secrets: { 'legacy-host': { password: cipher } },
    knownHosts: { 'legacy-host': { fingerprint: 'SHA256:x' } },
  }, null, 2)}\n`, 'utf8')
  // Ensure the legacy key exists (encrypt created it lazily).

  const store = new HostConfigStore()
  check('default store reads hosts from the legacy root path', store.find('legacy-host')?.host === 'legacy.example.com')
  check('default store decrypts a secret with the legacy key', store.secretFor('legacy-host')?.password === 'legacy-secret')
  check('default store creates no new file before a write', !existsSync(newJson))

  // A write must migrate the whole document into the private subdirectory.
  store.create({ alias: 'fresh', host: 'fresh.example.com', port: 22, user: 'root', auth: { kind: 'password', password: 'fresh-pass' } })
  check('first write creates the private subdirectory', existsSync(newDir))
  check('first write migrates the document to the new path', existsSync(newJson))
  check('migrated document keeps the legacy host', new HostConfigStore(newJson).find('legacy-host') !== undefined)
  check('migrated document keeps the new host', new HostConfigStore(newJson).find('fresh') !== undefined)
  check('migrated document keeps unknown sections', JSON.parse(readFileSync(newJson, 'utf8')).knownHosts?.['legacy-host']?.fingerprint === 'SHA256:x')
  check('migrated document keeps the legacy secret', store.secretFor('legacy-host')?.password === 'legacy-secret')
  // The legacy key stays the source of truth; no duplicate is generated.
  check('no duplicate key is generated during migration', !existsSync(newKey))

  // The refined guidance no longer names a store path at all: the panel and
  // the host tools own the file, so the model cannot follow a stale legacy
  // path that nothing updates. The assertion reads the guidance out of
  // `lib/index.js` as text (importing the entry point would drag the peer
  // tree in) and pins that the old path spelling is gone.
  const testsDir = path.dirname(fileURLToPath(import.meta.url))
  const indexSource = readFileSync(path.join(testsDir, '..', '..', 'src', 'index.js'), 'utf8')
  const guidance = indexSource.slice(
    indexSource.indexOf('export const SSH_WORKSPACE_GUIDANCE'),
    indexSource.indexOf('export const LOCAL_PASSTHROUGH_GUIDANCE'),
  )
  const named = [...guidance.matchAll(/\$DSH_HOME\/([\w./-]*dsh-ssh\.json)/gu)].map(match => match[1])
  check('the refined guidance names no store path that could go stale',
    named.length === 0 && !guidance.includes('dsh-ssh.json'),
    JSON.stringify(named))
  check('...and the migrated store is still the file a write creates',
    existsSync(newJson) && existsSync(legacyJson),
    `new=${existsSync(newJson)} legacy=${existsSync(legacyJson)}`)

  rmSync(legacyHome, { recursive: true, force: true })
}

  totalPassed += (typeof passed !== 'undefined' ? passed : (typeof passes !== 'undefined' ? passes : 0))
  totalFailures += (typeof failures !== 'undefined' ? (Array.isArray(failures) ? failures.length : failures) : 0)
})()

await (async () => {
// ---------------------------------------------------------------------------
// recent-hosts-smoke.mjs
// ---------------------------------------------------------------------------
/**
 * Recent-host ordering: which hosts climb the list, and which must not.
 *
 * The rule is narrow on purpose — "recently USED", where used means a connection
 * actually succeeded. A listing that reordered on mere inspection, or on a
 * failed attempt, would teach the user that the order means nothing.
 *
 */
const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')
const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'hosts', 'store.js')).href)
const { HostStore } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'hosts', 'hosts.js')).href)

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

const cleanups = []
function scratch () {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-recent-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A store over a real file, so `#withDocumentLock` is exercised. */
function storeWith (entries, configText = '') {
  const dir = scratch()
  const storeFile = path.join(dir, 'hosts.json')
  writeFileSync(storeFile, JSON.stringify({ version: 1, hosts: entries }, null, 2), 'utf8')
  const configPath = path.join(dir, 'ssh_config')
  writeFileSync(configPath, configText, 'utf8')
  const entryStore = new HostConfigStore(storeFile)
  return { store: new HostStore(configPath, entryStore), entryStore, dir, storeFile }
}

const entry = (alias) => ({ alias, host: `${alias}.example`, port: 22, user: 'tester', auth: { kind: 'agent' } })

console.log('\n=== recent hosts smoke ===\n')

// ---------------------------------------------------------------------------
// 1. Recording and reading back
// ---------------------------------------------------------------------------
console.log('[1] a used host is remembered')
{
  const { entryStore } = storeWith([entry('a')])
  check('nothing is recent to start with',
    Object.keys(entryStore.recentHosts()).length === 0, JSON.stringify(entryStore.recentHosts()))
  entryStore.noteHostUsed('a', 1000)
  check('a use is recorded', entryStore.recentHosts().a === 1000,
    JSON.stringify(entryStore.recentHosts()))
  entryStore.noteHostUsed('a', 2000)
  check('a later use replaces the earlier one', entryStore.recentHosts().a === 2000,
    JSON.stringify(entryStore.recentHosts()))
  check('an empty alias is ignored', (entryStore.noteHostUsed(''), true) && Object.keys(entryStore.recentHosts()).length === 1,
    JSON.stringify(entryStore.recentHosts()))
}

// ---------------------------------------------------------------------------
// 2. The cap
// ---------------------------------------------------------------------------
console.log('\n[2] the section stays bounded')
{
  const { entryStore } = storeWith([entry('a')])
  for (let index = 0; index < 150; index += 1) entryStore.noteHostUsed(`h${index}`, 1000 + index)
  const recent = entryStore.recentHosts()
  check('the map is capped at 100', Object.keys(recent).length === 100, String(Object.keys(recent).length))
  check('the OLDEST are the ones dropped', recent.h0 === undefined && recent.h149 !== undefined,
    JSON.stringify({ has0: recent.h0, has149: recent.h149 }))
}

// ---------------------------------------------------------------------------
// 3. Ordering in the listing
// ---------------------------------------------------------------------------
console.log('\n[3] the listing puts used hosts first')
{
  const { store, entryStore } = storeWith([entry('a'), entry('b'), entry('c')])
  check('file order before anything is used',
    store.listing().rows.map(row => row.alias).join(',') === 'a,b,c',
    JSON.stringify(store.listing().rows.map(row => row.alias)))

  entryStore.noteHostUsed('c', 1000)
  check('the used host moves to the top',
    store.listing().rows.map(row => row.alias).join(',') === 'c,a,b',
    JSON.stringify(store.listing().rows.map(row => row.alias)))

  entryStore.noteHostUsed('b', 2000)
  check('the most recent comes first',
    store.listing().rows.map(row => row.alias).join(',') === 'b,c,a',
    JSON.stringify(store.listing().rows.map(row => row.alias)))

  check('and the timestamp travels with the row',
    store.listing().rows.find(row => row.alias === 'b')?.lastUsedAt === 2000,
    JSON.stringify(store.listing().rows.find(row => row.alias === 'b')))
}

// ---------------------------------------------------------------------------
// 4. A host with NO store entry can be recent too
// ---------------------------------------------------------------------------
console.log('\n[4] an ssh-config host can be recent as well')
{
  // The reason `recent` is its own section rather than a field on an entry:
  // there is no entry to write to for a host that only exists in ~/.ssh/config.
  const { store, entryStore } = storeWith([entry('stored')], 'Host confonly\n  HostName c.example\n')
  entryStore.noteHostUsed('confonly', 5000)
  const order = store.listing().rows.map(row => row.alias)
  check('the config-only host is first', order[0] === 'confonly', JSON.stringify(order))
  check('and carries its timestamp',
    store.listing().rows.find(row => row.alias === 'confonly')?.lastUsedAt === 5000,
    JSON.stringify(store.listing().rows.find(row => row.alias === 'confonly')))
}

// ---------------------------------------------------------------------------
// 5. A stale alias does not corrupt the order
// ---------------------------------------------------------------------------
console.log('\n[5] a remembered alias that no longer exists is harmless')
{
  const { store, entryStore } = storeWith([entry('a'), entry('b')])
  entryStore.noteHostUsed('gone', 9999)
  const order = store.listing().rows.map(row => row.alias)
  check('a removed host is not resurrected as a row', !order.includes('gone'), JSON.stringify(order))
  check('the surviving order is unaffected', order.join(',') === 'a,b', JSON.stringify(order))
}

// ---------------------------------------------------------------------------
// 6. An unreadable store degrades, it does not throw
// ---------------------------------------------------------------------------
console.log('\n[6] a broken store does not break the listing')
{
  const dir = scratch()
  const storeFile = path.join(dir, 'hosts.json')
  writeFileSync(storeFile, '{ this is not json', 'utf8')
  const entryStore = new HostConfigStore(storeFile)
  check('recentHosts answers with an empty map', Object.keys(entryStore.recentHosts()).length === 0,
    JSON.stringify(entryStore.recentHosts()))
  check('noteHostUsed does not throw', (entryStore.noteHostUsed('x', 1), true))
}

// ---------------------------------------------------------------------------
// 7. Concurrent first use creates ONE key, and every ciphertext opens
// ---------------------------------------------------------------------------
console.log('\n[7] two processes creating the key at once still agree')
{
  // The failure this pins is silent and unrecoverable: if each process writes
  // its own key, the loser's ciphertext is decryptable only by the process that
  // wrote it. Nothing errors at write time — the secret is stored, the file
  // looks fine, and the value becomes garbage on the next start. An assertion
  // about "the key file exists" passes in both worlds, so the checks below
  // decrypt what each process produced.
  //
  // ROUNDS, not one race. A single barrier makes the six children enter
  // `#loadKey()` together, but which of them loses the `wx` and has to wait is
  // still up to the scheduler: measured against a build with the retry's helper
  // removed, one round caught it about a third of the time. A suite that fires
  // one round would therefore be a flaky assertion rather than a check — it
  // would pass two runs out of three and fail CI on the third for no reason a
  // reader could see. Independent rounds multiply the chance of reaching the
  // loser path (1 - 0.66^8 ≈ 96%) while keeping each round itself honest.
  const ROUNDS = 8
  const secrets = ['s0', 's1', 's2', 's3']
  const storeUrl = new URL('../../src/hosts/store.js', import.meta.url).href
  const { spawn } = await import('node:child_process')

  const cleanExits = []
  const encrypted = []
  const opened = []
  const strayKeys = []
  const barriers = []

  for (let round = 0; round < ROUNDS; round += 1) {
    const dir = mkdtempSync(path.join(tmpdir(), `dsh-key-race-${round}-`))
    const keyFile = path.join(dir, 'secret.key')
    const gate = path.join(dir, 'go')
    try {
      // Every child does all the slow work first — module load, codec
      // construction — announces it is ready, then waits for a file the parent
      // creates once all of them are ready. Only `#loadKey()` runs after the
      // release, so they enter "key missing → generate" together.
      const script = `(async () => {
        const fs = await import('node:fs');
        const m = await import(${JSON.stringify(storeUrl)});
        const codec = new m.SecretCodec({ path: ${JSON.stringify(keyFile)} });
        fs.writeFileSync(${JSON.stringify(path.join(dir, 'ready-'))} + process.pid, '');
        while (!fs.existsSync(${JSON.stringify(gate)})) {
          await new Promise(resolve => setTimeout(resolve, 1));
        }
        process.stdout.write(codec.encrypt(process.argv[1]) + '\\n');
      })()`

      const ready = new Set()
      const running = secrets.map(secret => new Promise((resolve) => {
        const child = spawn(process.execPath, ['-e', script, secret], { stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (chunk) => { stdout += chunk })
        child.stderr.setEncoding('utf8')
        child.stderr.on('data', (chunk) => { stderr += chunk })
        child.on('close', (status) => resolve({ secret, status, stdout, stderr }))
      }))

      const deadline = Date.now() + 15_000
      while (ready.size < secrets.length && Date.now() < deadline) {
        for (const name of readdirSync(dir)) {
          if (name.startsWith('ready-')) ready.add(name)
        }
        if (ready.size < secrets.length) await new Promise(resolve => setTimeout(resolve, 5))
      }
      barriers.push(ready.size === secrets.length)
      writeFileSync(gate, '', 'utf8')

      const results = await Promise.all(running)
      cleanExits.push(...results.map(result => result.status === 0
        ? true
        : `round ${round} ${result.secret} (exit ${result.status}):\n${result.stderr.trim()}`))
      encrypted.push(...results.map(result => isEncrypted(result.stdout.trim())
        ? true
        : `round ${round} ${result.secret}: "${result.stdout.trim().slice(0, 20)}"`))

      // THE assertion: one key per round, so a fresh codec opens everything
      // that round wrote.
      const reader = new SecretCodec({ path: keyFile })
      opened.push(...results.map(result => {
        try { return reader.decrypt(result.stdout.trim()) === result.secret ? true : `round ${round} wrong value` } catch (error) { return `round ${round} ${result.secret}: ${error.message}` }
      }))
      strayKeys.push(...readdirSync(dir).filter(name => name === 'secret.key').map(() => true))
      const keyBytes = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'base64')
      opened.push(keyBytes.length === 32 ? true : `round ${round} key is ${keyBytes.length} bytes`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const failuresOf = list => list.filter(entry => entry !== true)

  check(`every racer reached the barrier in all ${ROUNDS} rounds`,
    barriers.every(Boolean), `${barriers.filter(Boolean).length}/${ROUNDS}`)
  check('every concurrent first-use process exited cleanly',
    failuresOf(cleanExits).length === 0,
    failuresOf(cleanExits).slice(0, 4).join(' | '))
  check('every process produced ciphertext',
    failuresOf(encrypted).length === 0,
    failuresOf(encrypted).slice(0, 4).join(' | '))
  check('one key decrypts every ciphertext written during the race',
    failuresOf(opened).length === 0,
    failuresOf(opened).slice(0, 4).join(' | '))
  check('each race left exactly one key file',
    strayKeys.length === ROUNDS, `${strayKeys.length}/${ROUNDS}`)
}

// ---------------------------------------------------------------------------
// 8. A key file that exists but is still empty is waited out, not called corrupt
// ---------------------------------------------------------------------------
console.log('\n[8] a half-written key file is read after its write lands')
{
  // This is the deterministic form of the race above, and it pins the window
  // the multi-round test can only reach by luck. `wx` is an exclusive CREATE,
  // not an atomic PUBLISH: the file appears with zero bytes first and the
  // content follows. A process that runs `existsSync` inside that window used to
  // read zero bytes and report "does not hold a 32-byte key" — on the path that
  // never took the `wx` branch at all, so the retry written for the `EEXIST`
  // loser never ran. It looked exactly like a corrupt key file, which is the
  // one thing a user cannot diagnose from the message.
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-key-partial-'))
  const keyFile = path.join(dir, 'secret.key')
  const storeUrl = new URL('../../src/hosts/store.js', import.meta.url).href
  const keyText = `${Buffer.alloc(32, 9).toString('base64')}\n`
  try {
    // A: the write lands while the reader is waiting.
    writeFileSync(keyFile, '', 'utf8')
    const script = `(async () => {
      const m = await import(${JSON.stringify(storeUrl)});
      const codec = new m.SecretCodec({ path: ${JSON.stringify(keyFile)} });
      process.stdout.write(codec.encrypt(process.argv[1]) + '\\n');
    })()`
    const { spawn: spawnChild } = await import('node:child_process')
    const child = spawnChild(process.execPath, ['-e', script, 'late-write'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const closed = new Promise(resolve => child.on('close', resolve))

    // Long enough that the child has constructed the codec and entered the
    // retry loop, short enough to sit well inside the 500 ms budget.
    await new Promise(resolve => setTimeout(resolve, 60))
    writeFileSync(keyFile, keyText, 'utf8')

    const status = await closed
    check('the reader survives a key file that was empty when it looked',
      status === 0, `exit ${status}: ${stderr.trim().slice(0, 240)}`)
    check('...and produces ciphertext once the write lands',
      isEncrypted(stdout.trim()), JSON.stringify(stdout.trim().slice(0, 40)))
    const opened = (() => {
      try { return new SecretCodec({ path: keyFile }).decrypt(stdout.trim()) } catch (error) { return `!!${error.message}` }
    })()
    check('...that the completed file\'s key opens', opened === 'late-write', String(opened))

    // B: a genuinely short file still fails, and fails with the message a user
    // can act on. The wait must not turn corruption into a hang or a silent
    // re-generate — a fresh key would make every stored ciphertext garbage.
    const shortFile = path.join(dir, 'short.key')
    writeFileSync(shortFile, Buffer.alloc(10, 1).toString('base64'), 'utf8')
    let shortError
    const startedAt = Date.now()
    try { new SecretCodec({ path: shortFile }).encrypt('x') } catch (error) { shortError = String(error.message) }
    const waited = Date.now() - startedAt
    check('a file that stays short still reports corruption',
      typeof shortError === 'string' && /does not hold a 32-byte key/u.test(shortError), shortError)
    check('...after waiting rather than immediately',
      waited >= 100, `${waited} ms`)
    check('...but not for long enough to look hung',
      waited < 3_000, `${waited} ms`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

for (const cleanup of cleanups.reverse()) {
  try { cleanup() } catch { /* best effort */ }
}

  totalPassed += (typeof passed !== 'undefined' ? passed : (typeof passes !== 'undefined' ? passes : 0))
  totalFailures += (typeof failures !== 'undefined' ? (Array.isArray(failures) ? failures.length : failures) : 0)
})()

// ---------------------------------------------------------------------------
// credential-vault smoke: file default, OS migration, fail-closed, adapters
// ---------------------------------------------------------------------------
await (async () => {
console.log('\n=== credential vault smoke ===\n')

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

/** An in-memory OS vault; `fail` switches one operation into throwing. */
function memoryVault () {
  const map = new Map()
  const vault = {
    backend: 'test-vault',
    fail: {},
    availableResult: { ok: true, backend: 'test-vault' },
    has: () => map.has('key'),
    peek: () => map.get('key'),
    available () { return vault.availableResult },
    get () {
      if (vault.fail.get !== undefined) throw vault.fail.get
      const value = map.get('key')
      if (value === undefined) return undefined
      return vault.fail.wrongReadBack === true ? Buffer.alloc(32, 9) : Buffer.from(value)
    },
    set (key) {
      if (vault.fail.set !== undefined) throw vault.fail.set
      map.set('key', Buffer.from(key))
    },
    delete () {
      if (vault.fail.delete !== undefined) throw vault.fail.delete
      map.delete('key')
    },
  }
  return vault
}

const vaultHome = mkdtempSync(path.join(tmpdir(), 'dsh-vault-'))
const savedHome = process.env.DSH_HOME
process.env.DSH_HOME = vaultHome
const storeFile = path.join(vaultHome, 'dsh-ssh-workspace', 'dsh-ssh.json')
const docOf = () => JSON.parse(readFileSync(storeFile, 'utf8'))

try {
  // -- default file mode and a full enable / restart / disable cycle --------
  {
    const vault = memoryVault()
    const store = new HostConfigStore(undefined, new SecretCodec({ vault }))
    store.create({ alias: 'alpha', host: 'alpha.example.com', port: 22, user: 'u', auth: { kind: 'password', password: 'vault-secret-1' } })
    check('default mode still writes the key file', existsSync(keyPath()))
    const status0 = store.vaultStatus()
    check('default status reports file mode with a reachable backend',
      status0.mode === 'file' && status0.available === true && status0.backend === 'test-vault', JSON.stringify(status0))
    check('file mode still stores enc:v1 ciphertext', isEncrypted(docOf().secrets?.alpha?.password))
    const keyBefore = readFileSync(keyPath(), 'utf8').trim()
    const cipherBefore = docOf().secrets?.alpha?.password
    const enabled = store.enableVault()
    check('enable moves the key into the OS vault', vault.has() && vault.peek().toString('base64') === keyBefore)
    check('enable deletes the key file', !existsSync(keyPath()))
    check('enable records OS mode and the backend', docOf().vault?.mode === 'os' && docOf().vault?.backend === 'test-vault', JSON.stringify(docOf().vault))
    check('enable answers OS mode', enabled.mode === 'os' && enabled.available === true, JSON.stringify(enabled))
    check('enable leaves the ciphertext untouched', docOf().secrets?.alpha?.password === cipherBefore)
    check('stored secrets still decrypt after migration', store.secretFor('alpha')?.password === 'vault-secret-1')
    const restarted = new HostConfigStore(undefined, new SecretCodec({ vault }))
    check('a restarted store decrypts through the OS vault', restarted.secretFor('alpha')?.password === 'vault-secret-1')
    check('enable is idempotent', store.enableVault().mode === 'os' && !existsSync(keyPath()))
    const disabled = store.disableVault()
    check('disable writes the key back to its file', existsSync(keyPath()) && readFileSync(keyPath(), 'utf8').trim() === keyBefore)
    if (process.platform !== 'win32') {
      check('the restored key file is owner-only (0600)', (statSync(keyPath()).mode & 0o777) === 0o600, `mode=${(statSync(keyPath()).mode & 0o777).toString(8)}`)
    }
    check('disable removes the OS entry', !vault.has())
    check('disable records file mode', docOf().vault?.mode === 'file' && disabled.mode === 'file', JSON.stringify(docOf().vault))
    check('file mode decrypts after the round trip', new HostConfigStore(undefined, new SecretCodec({ vault })).secretFor('alpha')?.password === 'vault-secret-1')
    check('disable is idempotent', store.disableVault().mode === 'file')
  }

  // -- enable failure injection: every step leaves file mode and the key file --
  {
    const fresh = () => {
      rmSync(path.join(vaultHome, 'dsh-ssh-workspace'), { recursive: true, force: true })
      const store = new HostConfigStore(undefined, new SecretCodec({ vault: memoryVault() }))
      return store
    }
    {
      const store = fresh()
      store.create({ alias: 'beta', host: 'beta.example.com', port: 22, user: 'u', auth: { kind: 'password', password: 'keep-me' } })
      const vault = store.codec.vault
      const keyBefore = readFileSync(keyPath(), 'utf8')
      vault.fail.set = new Error('platform store refused the write')
      let error
      try { store.enableVault() } catch (caught) { error = caught }
      check('a failing vault.set reports the failure', error !== undefined && /platform store refused the write/u.test(error.message), error?.message)
      check('...keeps file mode', store.vaultStatus().mode === 'file' && docOf().vault?.mode !== 'os')
      check('...keeps the key file byte-identical', readFileSync(keyPath(), 'utf8') === keyBefore)
      check('...keeps the stored secret decryptable', store.secretFor('beta')?.password === 'keep-me')
    }
    {
      const store = fresh()
      store.create({ alias: 'beta', host: 'beta.example.com', port: 22, user: 'u', auth: { kind: 'password', password: 'keep-me' } })
      const vault = store.codec.vault
      vault.fail.wrongReadBack = true
      let error
      try { store.enableVault() } catch (caught) { error = caught }
      check('a mismatched read-back aborts the migration', error !== undefined && /different key/u.test(error.message), error?.message)
      check('...leaves file mode and the key file', store.vaultStatus().mode === 'file' && existsSync(keyPath()))
      check('...removes the unverified OS entry', !vault.has())
      check('...leaves the secret decryptable', store.secretFor('beta')?.password === 'keep-me')
    }
    {
      const store = fresh()
      store.create({ alias: 'beta', host: 'beta.example.com', port: 22, user: 'u', auth: { kind: 'password', password: 'keep-me' } })
      const vault = store.codec.vault
      vault.fail.get = new Error('vault offline')
      let error
      try { store.enableVault() } catch (caught) { error = caught }
      check('a read-back failure reports the vault as the failure point',
        error !== undefined && error.code === VAULT_UNAVAILABLE && /could not read the key back/u.test(error.message), `${error?.code}: ${error?.message}`)
      check('...leaves file mode, key file and decryption intact',
        store.vaultStatus().mode === 'file' && existsSync(keyPath()) && store.secretFor('beta')?.password === 'keep-me')
      check('...drops the unverified OS copy', !vault.has())
    }
    {
      const store = fresh()
      store.create({ alias: 'beta', host: 'beta.example.com', port: 22, user: 'u', auth: { kind: 'password', password: 'keep-me' } })
      const vault = store.codec.vault
      vault.availableResult = { ok: false, backend: 'test-vault', reason: 'no session bus' }
      let error
      try { store.enableVault() } catch (caught) { error = caught }
      check('an unavailable vault refuses the migration with VAULT_UNAVAILABLE',
        error !== undefined && error.code === VAULT_UNAVAILABLE && /no session bus/u.test(error.message), `${error?.code}: ${error?.message}`)
      check('...leaves file mode and the key file', store.vaultStatus().mode === 'file' && existsSync(keyPath()))
    }
    {
      const store = fresh()
      store.create({ alias: 'beta', host: 'beta.example.com', port: 22, user: 'u', auth: { kind: 'password', password: 'keep-me' } })
      const vault = store.codec.vault
      // A fresh lock file held by another process refuses the migration.
      writeFileSync(`${storeFile}.lock`, 'other-process')
      let error
      try { store.enableVault() } catch (caught) { error = caught }
      rmSync(`${storeFile}.lock`, { force: true })
      check('a held store lock refuses the migration with STORE_UNREADABLE',
        error !== undefined && error.code === 'STORE_UNREADABLE', `${error?.code}: ${error?.message}`)
      check('...leaves file mode, key file and the OS vault untouched',
        store.vaultStatus().mode === 'file' && existsSync(keyPath()) && !vault.has() && store.secretFor('beta')?.password === 'keep-me')
    }
  }

  // -- fail-closed when the OS vault loses the key ---------------------------
  {
    rmSync(path.join(vaultHome, 'dsh-ssh-workspace'), { recursive: true, force: true })
    const vault = memoryVault()
    const store = new HostConfigStore(undefined, new SecretCodec({ vault }))
    store.create({ alias: 'gamma', host: 'gamma.example.com', port: 22, user: 'u', auth: { kind: 'password', password: 'lost-key' } })
    store.enableVault()
    vault.delete()
    const cipherBefore = docOf().secrets?.gamma?.password
    const reloaded = new HostConfigStore(undefined, new SecretCodec({ vault }))
    let error
    try { reloaded.secretFor('gamma') } catch (caught) { error = caught }
    check('a missing OS key fails closed with VAULT_UNAVAILABLE',
      error !== undefined && error.code === VAULT_UNAVAILABLE && /OS credential vault/u.test(error.message), `${error?.code}: ${error?.message}`)
    check('...without regenerating a key file', !existsSync(keyPath()))
    check('...without clearing the stored ciphertext',
      isEncrypted(cipherBefore) && docOf().secrets?.gamma?.password === cipherBefore && docOf().vault?.mode === 'os')
    let writeError
    try {
      reloaded.create({ alias: 'fresh', host: 'fresh.example.com', port: 22, user: 'u', auth: { kind: 'password', password: 'new-secret' } })
    } catch (caught) { writeError = caught }
    check('...and a new secret write fails instead of minting a new key',
      writeError !== undefined && writeError.code === VAULT_UNAVAILABLE && !existsSync(keyPath()), `${writeError?.code}: ${writeError?.message}`)
    check('...leaving the document untouched', docOf().hosts.every(entry => entry.alias !== 'fresh') && docOf().secrets?.gamma?.password === cipherBefore)
  }

  // -- disable failure: an undeletable OS entry keeps OS mode ----------------
  {
    rmSync(path.join(vaultHome, 'dsh-ssh-workspace'), { recursive: true, force: true })
    const vault = memoryVault()
    const store = new HostConfigStore(undefined, new SecretCodec({ vault }))
    store.create({ alias: 'delta', host: 'delta.example.com', port: 22, user: 'u', auth: { kind: 'password', password: 'stay-in-vault' } })
    store.enableVault()
    vault.fail.delete = new Error('keychain is locked')
    let error
    try { store.disableVault() } catch (caught) { error = caught }
    check('a failing vault.delete reports that the store stays on the OS vault',
      error !== undefined && /keychain is locked/u.test(error.message) && /stays on the OS vault/u.test(error.message), error?.message)
    check('...keeps OS mode in the document', docOf().vault?.mode === 'os')
    check('...keeps the OS entry', vault.has())
    check('...removes the half-restored key file', !existsSync(keyPath()))
    check('...and decryption still works through the OS vault',
      new HostConfigStore(undefined, new SecretCodec({ vault })).secretFor('delta')?.password === 'stay-in-vault')
  }
} finally {
  if (savedHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = savedHome
  rmSync(vaultHome, { recursive: true, force: true })
}

// -- platform adapters through the injected runner ---------------------------
{
  const key = Buffer.from(Array.from({ length: 32 }, (_, index) => index + 1))
  const b64 = key.toString('base64')
  const hex = key.toString('hex')
  const clean = (text) => !String(text).includes(b64) && !String(text).includes(hex)

  // Windows DPAPI
  {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'dsh-vault-dpapi-'))
    const calls = []
    let mode = 'ok'
    const runner = (spec) => {
      calls.push(spec)
      if (mode === 'throw') throw Object.assign(new Error(`spawn failed for ${b64}`), { code: 'ENOENT' })
      if (mode === 'timeout') return { status: null, stdout: '', stderr: '', error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) }
      if (mode === 'fail') return { status: 1, stdout: b64, stderr: `refused ${b64}` }
      const script = spec.args[spec.args.length - 1]
      if (script === 'exit 0') return { status: 0, stdout: '', stderr: '' }
      if (script.includes('::Protect(')) return { status: 0, stdout: Buffer.from('protected-blob').toString('base64'), stderr: '' }
      return { status: 0, stdout: `${b64}\n`, stderr: '' }
    }
    try {
      const win = createWindowsDpapiVault({ dataDir, runner })
      check('the DPAPI probe succeeds when PowerShell answers', win.available().ok === true)
      win.set(key)
      const setCall = calls.at(-1)
      check('DPAPI set sends the key through stdin only', setCall.input.includes(b64) && setCall.args.every(clean))
      const blobPath = path.join(dataDir, 'vault', 'dpapi.bin')
      check('DPAPI stores a protected blob, never the key',
        existsSync(blobPath) && !readFileSync(blobPath, 'utf8').includes(b64))
      const got = win.get()
      check('DPAPI get returns the unprotected key bytes', Buffer.isBuffer(got) && got.equals(key))
      check('DPAPI get argv never carries the key', calls.at(-1).args.every(clean))
      mode = 'fail'
      let failError
      try { win.set(key) } catch (caught) { failError = caught }
      check('a non-zero DPAPI exit is a structured VAULT_ERROR', failError?.code === VAULT_ERROR)
      check('the DPAPI failure message never echoes stdout or the key', failError !== undefined && clean(failError.message), failError?.message)
      mode = 'timeout'
      let timeoutError
      try { win.get() } catch (caught) { timeoutError = caught }
      check('a timed-out DPAPI command reports the timeout', timeoutError !== undefined && /timed out/u.test(timeoutError.message))
      mode = 'throw'
      let throwError
      try { win.get() } catch (caught) { throwError = caught }
      check('a throwing runner is wrapped without its message leaking',
        throwError?.code === VAULT_ERROR && throwError !== undefined && clean(throwError.message), throwError?.message)
      win.delete()
      check('DPAPI delete removes the blob file', !existsSync(blobPath))
      check('platform selection picks the Windows adapter',
        createSecretVault({ platform: 'win32', runner: () => ({ status: 0, stdout: '', stderr: '' }), dataDir }).backend === 'windows-dpapi')
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  }

  // Linux libsecret
  {
    const calls = []
    let lookup = { status: 0, stdout: `${b64}\n`, stderr: '' }
    const runner = (spec) => {
      calls.push(spec)
      if (spec.command === 'sh') return { status: 0, stdout: '', stderr: '' }
      if (spec.args[0] === 'lookup') return lookup
      return { status: 0, stdout: '', stderr: '' }
    }
    const linux = createLinuxLibsecretVault({ runner })
    check('libsecret reports available when secret-tool resolves', linux.available().ok === true)
    linux.set(key)
    const storeCall = calls.at(-1)
    check('secret-tool store reads the key from stdin', storeCall.input.trim() === b64 && storeCall.args.every(clean))
    check('secret-tool lookup argv never carries the key',
      linux.get().equals(key) && calls.at(-1).args.every(clean) && calls.at(-1).args.includes('lookup'))
    linux.delete()
    check('secret-tool clear names the attribute, not the key', calls.at(-1).args.includes('clear') && calls.at(-1).args.every(clean))
    lookup = { status: 1, stdout: '', stderr: '' }
    check('a missing libsecret entry reads as no key', linux.get() === undefined)
    lookup = { status: 1, stdout: b64, stderr: 'D-Bus session unavailable' }
    let error
    try { linux.get() } catch (caught) { error = caught }
    check('a libsecret backend error is structured and output-free',
      error?.code === VAULT_ERROR && error !== undefined && clean(error.message), error?.message)
  }

  // macOS Keychain
  {
    const calls = []
    let find = { status: 0, stdout: `${b64}\n`, stderr: '' }
    const runner = (spec) => {
      calls.push(spec)
      if (spec.args[0] === 'find-generic-password') return find
      return { status: 0, stdout: '', stderr: '' }
    }
    const mac = createMacKeychainVault({ runner })
    check('the Keychain probe succeeds when security answers', mac.available().ok === true)
    mac.set(key)
    const setCall = calls.at(-1)
    check('macOS set keeps the key out of argv', setCall.args.every(clean) && setCall.input.includes(b64))
    check('macOS get reads the key from stdout without argv secrets',
      mac.get().equals(key) && calls.at(-1).args.every(clean))
    find = { status: 44, stdout: '', stderr: '' }
    check('a missing Keychain item reads as no key', mac.get() === undefined)
    mac.delete()
    check('macOS delete names only the service and account', calls.at(-1).args.every(clean) && calls.at(-1).args.includes('-s'))
  }

  // Unsupported platform
  const unsupported = createSecretVault({ platform: 'plan9' })
  check('an unsupported platform reports unavailable with a reason',
    unsupported.available().ok === false && /plan9/u.test(unsupported.available().reason ?? ''))
  let unsupportedError
  try { unsupported.get() } catch (caught) { unsupportedError = caught }
  check('an unsupported platform refuses key access with a code', unsupportedError?.code === VAULT_UNAVAILABLE)
}

  totalPassed += passed
  totalFailures += failures
})()

console.log(`\n=== ${totalPassed} passed, ${totalFailures} failed ===`)
if (totalFailures > 0) {
  console.log('\nfailures:')
  process.exit(1)
}
