/**
 * OS-backed store for the store's master key.
 *
 * The vault keeps only the 32-byte AES key that protects the `secrets`
 * section; ciphertext stays where it was (`enc:v1:`), so moving the key never
 * rewrites a secret. One adapter per platform, all synchronous so {@link
 * SecretCodec} can keep its synchronous encrypt/decrypt contract:
 *
 * - Windows: DPAPI (CurrentUser) through PowerShell. The protected blob is
 *   stored in `vault/dpapi.bin`, owner-only; DPAPI binds it to this Windows
 *   account, so a copied directory cannot be decrypted elsewhere.
 * - macOS: a generic password in the login Keychain (`security`). The secret
 *   travels through `security -i` stdin, never argv.
 * - Linux: libsecret (`secret-tool`), which reads the secret from stdin.
 *
 * Hard rule for every adapter: the key never appears in a command's argv, in
 * the child's environment, or in an error message (stdout can BE the key or a
 * base64 key and is never quoted back). Commands are synchronous and bounded
 * by a timeout so a hung platform tool cannot hang the store.
 *
 * @module @shiqyka/dsh-ssh-workspace/hosts/secret-vault
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from '../core/atomic-write.js'

/** Secret-tool / Keychain attribute naming the plugin's master key. */
export const VAULT_SERVICE = 'dsh-ssh-workspace'
export const VAULT_ACCOUNT = 'master-key'
/** Failure codes surfaced to callers and routes. */
export const VAULT_UNAVAILABLE = 'VAULT_UNAVAILABLE'
export const VAULT_ERROR = 'VAULT_ERROR'

const KEY_BYTES = 32
const COMMAND_TIMEOUT_MS = 15_000

/** Structured vault failure; `message` never carries command output. */
export class SecretVaultError extends Error {
  constructor (message, code = VAULT_ERROR) {
    super(message)
    this.name = 'SecretVaultError'
    this.code = code
  }
}

/** Backend names reported in the status payload. */
export function platformVaultBackends () {
  return { win32: 'windows-dpapi', darwin: 'macos-keychain', linux: 'linux-libsecret' }
}

/** The key must be exactly the AES-256 master key; anything else is a bug. */
function assertKey (value) {
  if (!Buffer.isBuffer(value) || value.length !== KEY_BYTES) {
    throw new SecretVaultError(`vault key must be ${KEY_BYTES} bytes`, VAULT_ERROR)
  }
}

/** A short, output-free description of a failed spawn (never stdout/stderr). */
function spawnFailure (result, backend) {
  const error = result?.error
  if (error !== undefined && error !== null) {
    const timedOut = error.code === 'ETIMEDOUT' || error.code === 'ETIME'
    return new SecretVaultError(`${backend}: command ${timedOut ? 'timed out' : 'could not run'} (${String(error.code ?? 'unknown')})`, VAULT_ERROR)
  }
  return new SecretVaultError(`${backend}: command exited with status ${String(result?.status)}`, VAULT_ERROR)
}

/**
 * Run one platform command and require success. Returns the spawnSync-shaped
 * result; the caller reads `stdout` privately and never echoes it.
 */
function runCommand (adapter, spec) {
  let result
  try {
    result = adapter.runner({ timeoutMs: COMMAND_TIMEOUT_MS, ...spec })
  } catch (error) {
    const code = error?.code === undefined ? 'runner threw' : String(error.code)
    throw new SecretVaultError(`${adapter.backend}: command could not run (${code})`, VAULT_ERROR)
  }
  if (result === null || typeof result !== 'object') {
    throw new SecretVaultError(`${adapter.backend}: command returned no result`, VAULT_ERROR)
  }
  if (result.error !== undefined && result.error !== null) throw spawnFailure(result, adapter.backend)
  return result
}

/** Decode stdout as base64 into a key, rejecting anything not 32 bytes. */
function keyFromOutput (output, backend) {
  const text = typeof output === 'string' ? output.trim() : ''
  if (text === '') return undefined
  const key = Buffer.from(text, 'base64')
  if (key.length !== KEY_BYTES) {
    throw new SecretVaultError(`${backend}: the stored vault value is not a ${KEY_BYTES}-byte key`, VAULT_ERROR)
  }
  return key
}

/** The default runner: spawnSync with stdin input, no shell, bounded time. */
export function spawnCommandRunner ({ command, args, input, timeoutMs = COMMAND_TIMEOUT_MS }) {
  const result = spawnSync(command, args, {
    input: input === undefined ? undefined : input,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  }
}

// ---------------------------------------------------------------------------
// Windows: DPAPI (CurrentUser) via PowerShell
// ---------------------------------------------------------------------------

// Fixed scripts: the secret arrives on stdin as base64, so argv carries only
// code. `[Console]::Out.Write` keeps stdout pure base64 for piping.
const DPAPI_PROTECT_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  '$raw=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
  '$blob=[System.Security.Cryptography.ProtectedData]::Protect($raw,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($blob))',
].join('; ')

const DPAPI_UNPROTECT_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  '$blob=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
  '$raw=[System.Security.Cryptography.ProtectedData]::Unprotect($blob,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($raw))',
].join('; ')

/** Build the Windows DPAPI adapter; the protected blob lives under `dataDir/vault/`. */
export function createWindowsDpapiVault (options = {}) {
  const backend = 'windows-dpapi'
  const runner = options.runner ?? spawnCommandRunner
  const dataDir = options.dataDir ?? defaultDataDir()
  const blobPath = join(dataDir, 'vault', 'dpapi.bin')
  const powershell = (script, input) => runCommand({ backend, runner }, {
    command: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command', script],
    input,
  })
  return {
    backend,
    available () {
      try {
        const result = runCommand({ backend, runner }, {
          command: 'powershell.exe',
          args: ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'],
        })
        return result.status === 0
          ? { ok: true, backend }
          : { ok: false, backend, reason: 'PowerShell is not available' }
      } catch (error) {
        return { ok: false, backend, reason: error instanceof Error ? error.message : 'PowerShell probe failed' }
      }
    },
    get () {
      if (!existsSync(blobPath)) return undefined
      const blob = readFileSync(blobPath, 'utf8').trim()
      if (blob === '') throw new SecretVaultError(`${backend}: the protected blob file is empty`, VAULT_ERROR)
      const result = powershell(DPAPI_UNPROTECT_SCRIPT, `${blob}\n`)
      if (result.status !== 0) throw spawnFailure(result, backend)
      return keyFromOutput(result.stdout, backend)
    },
    set (key) {
      assertKey(key)
      const result = powershell(DPAPI_PROTECT_SCRIPT, `${key.toString('base64')}\n`)
      if (result.status !== 0) throw spawnFailure(result, backend)
      const blob = typeof result.stdout === 'string' ? result.stdout.trim() : ''
      if (blob === '') throw new SecretVaultError(`${backend}: DPAPI returned no protected value`, VAULT_ERROR)
      mkdirSync(dirname(blobPath), { recursive: true, mode: 0o700 })
      writeFileAtomic(blobPath, `${blob}\n`, { mode: 0o600 })
    },
    delete () {
      rmSync(blobPath, { force: true })
    },
  }
}

// ---------------------------------------------------------------------------
// macOS: login Keychain via `security`
// ---------------------------------------------------------------------------

/** Build the macOS Keychain adapter. */
export function createMacKeychainVault (options = {}) {
  const backend = 'macos-keychain'
  const runner = options.runner ?? spawnCommandRunner
  const security = (args, input) => runCommand({ backend, runner }, { command: 'security', args, input })
  const target = ['-s', VAULT_SERVICE, '-a', VAULT_ACCOUNT]
  return {
    backend,
    available () {
      try {
        const result = security(['list-keychains'])
        return result.status === 0
          ? { ok: true, backend }
          : { ok: false, backend, reason: 'the security command is not available' }
      } catch (error) {
        return { ok: false, backend, reason: error instanceof Error ? error.message : 'Keychain probe failed' }
      }
    },
    get () {
      const result = security(['find-generic-password', ...target, '-w'])
      // 44 is errSecItemNotFound: the vault simply holds no key yet.
      if (result.status === 44) return undefined
      if (result.status !== 0) throw spawnFailure(result, backend)
      return keyFromOutput(result.stdout, backend)
    },
    set (key) {
      assertKey(key)
      // `security` has no stdin password flag; interactive mode reads the whole
      // command from stdin, keeping the key out of argv. Base64 is quote-safe.
      const value = key.toString('base64')
      const line = `add-generic-password -U -s ${VAULT_SERVICE} -a ${VAULT_ACCOUNT} -w "${value}"\n`
      const result = security(['-i'], line)
      if (result.status !== 0) throw spawnFailure(result, backend)
    },
    delete () {
      const result = security(['delete-generic-password', ...target])
      if (result.status !== 0 && result.status !== 44) throw spawnFailure(result, backend)
    },
  }
}

// ---------------------------------------------------------------------------
// Linux: libsecret via `secret-tool`
// ---------------------------------------------------------------------------

const SECRET_TOOL_ARGS = ['service', VAULT_SERVICE]

/** Build the Linux libsecret adapter; `secret-tool` reads the secret on stdin. */
export function createLinuxLibsecretVault (options = {}) {
  const backend = 'linux-libsecret'
  const runner = options.runner ?? spawnCommandRunner
  const secretTool = (args, input) => runCommand({ backend, runner }, { command: 'secret-tool', args, input })
  return {
    backend,
    available () {
      try {
        const result = runCommand({ backend, runner }, {
          command: 'sh',
          args: ['-c', 'command -v secret-tool >/dev/null 2>&1'],
        })
        return result.status === 0
          ? { ok: true, backend }
          : { ok: false, backend, reason: 'secret-tool (libsecret) is not installed' }
      } catch (error) {
        return { ok: false, backend, reason: error instanceof Error ? error.message : 'libsecret probe failed' }
      }
    },
    get () {
      const result = secretTool(['lookup', ...SECRET_TOOL_ARGS])
      if (result.status !== 0) {
        // An empty stderr is the tool's "no matching item"; anything else is a
        // backend failure whose text is deliberately not repeated.
        if (typeof result.stderr !== 'string' || result.stderr.trim() === '') return undefined
        throw spawnFailure(result, backend)
      }
      return keyFromOutput(result.stdout, backend)
    },
    set (key) {
      assertKey(key)
      const result = secretTool(['store', '--label', 'DSH SSH workspace master key', ...SECRET_TOOL_ARGS], `${key.toString('base64')}\n`)
      if (result.status !== 0) throw spawnFailure(result, backend)
    },
    delete () {
      const result = secretTool(['clear', ...SECRET_TOOL_ARGS])
      // 1 means nothing matched, which is already the desired end state.
      if (result.status !== 0 && result.status !== 1) throw spawnFailure(result, backend)
    },
  }
}

/** An adapter for a platform that has no vault; it reports unavailable. */
function unsupportedVault (platform) {
  const backend = `${platform}-unsupported`
  const refuse = () => {
    throw new SecretVaultError(`${backend}: no OS credential vault adapter on this platform`, VAULT_UNAVAILABLE)
  }
  return {
    backend,
    available () {
      return { ok: false, backend, reason: `no OS credential vault adapter for platform ${platform}` }
    },
    get: refuse,
    set: refuse,
    delete: refuse,
  }
}

/** `$DSH_HOME/dsh-ssh-workspace`, beside the store the key protects. */
function defaultDataDir () {
  const home = process.env.DSH_HOME
  return join(typeof home === 'string' && home !== '' ? home : join(homedir(), '.dsh'), 'dsh-ssh-workspace')
}

/**
 * Build the vault adapter for this platform (or one named in `options.platform`).
 *
 * @param {{ platform?: string, runner?: Function, dataDir?: string }} [options]
 */
export function createSecretVault (options = {}) {
  const platform = options.platform ?? process.platform
  const dataDir = options.dataDir ?? defaultDataDir()
  if (platform === 'win32') return createWindowsDpapiVault({ ...options, dataDir })
  if (platform === 'darwin') return createMacKeychainVault(options)
  if (platform === 'linux') return createLinuxLibsecretVault(options)
  return unsupportedVault(platform)
}

/** Factory alias kept for compositions that inject vault dependencies. */
export function defaultVaultFactory (deps = {}) {
  return createSecretVault(deps)
}
