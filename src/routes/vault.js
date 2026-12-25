/**
 * Credential-vault routes: read the vault state, enable or disable the OS vault.
 *
 * One path answers both verbs (`GET` reports, `POST` migrates) because they
 * describe one resource. Neither answer ever carries the master key, ciphertext
 * or platform command output: `vaultStatus` only returns `{ mode, backend,
 * available, reason }`.
 *
 * @module @shiqyka/dsh-ssh-workspace/routes/vault
 */

import { maskText } from '../core/diagnostics.js'
import { readJsonBody, refuseJsonBody, statusForActionError, writeJson } from './kit.js'
import { ROUTES } from './routes.js'

/** The only actions this endpoint performs. */
const VAULT_ACTIONS = new Set(['enable', 'disable'])

/** Reported when the composition has no credential store at all. */
const NO_STORE_VAULT = Object.freeze({ mode: 'file', available: false, reason: 'credential store unavailable' })

/** The credential store behind the engine, when it exposes the vault methods. */
function vaultStoreOf (engine) {
  const store = engine?.store?.entryStore
  return typeof store?.vaultStatus === 'function' ? store : undefined
}

/** Status that cannot throw: a broken store must not break `/status` or the GET route. */
function safeVaultStatus (store, options) {
  if (store === undefined) return { ...NO_STORE_VAULT }
  try {
    return store.vaultStatus(options)
  } catch (error) {
    return { mode: 'file', available: false, reason: error instanceof Error ? maskText(error.message) : 'credential vault status unavailable' }
  }
}

/** HTTP status for a failed vault action: an unavailable vault is 503, not a server crash. */
function vaultFailureStatus (error) {
  return error?.code === 'VAULT_UNAVAILABLE' ? 503 : statusForActionError(error, 500)
}

/**
 * Build the vault route descriptor.
 *
 * @param {object} deps
 * @param {object} deps.engine - the engine exposing `store.entryStore`.
 * @param {Function} deps.guard - the route family's access fence.
 */
export function vaultRoutes ({ engine, guard }) {
  return [
    {
      kind: 'exact',
      path: ROUTES.vault,
      handler: async (req, res) => {
        const method = req.method === 'POST' ? 'POST' : 'GET'
        if (!guard(req, res, method)) return
        const store = vaultStoreOf(engine)
        if (method === 'GET') {
          writeJson(res, 200, { ok: true, vault: safeVaultStatus(store) })
          return
        }
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const action = typeof body?.action === 'string' ? body.action.trim() : ''
        if (!VAULT_ACTIONS.has(action)) {
          writeJson(res, 400, {
            ok: false,
            error: 'action must be "enable" or "disable"',
            vault: safeVaultStatus(store),
          })
          return
        }
        if (store === undefined) {
          writeJson(res, 500, { ok: false, error: 'credential vault is unavailable in this composition', vault: { ...NO_STORE_VAULT } })
          return
        }
        try {
          if (action === 'enable') store.enableVault()
          else store.disableVault()
          writeJson(res, 200, { ok: true, vault: safeVaultStatus(store, { refresh: true }) })
        } catch (error) {
          const message = maskText(error instanceof Error ? error.message : String(error))
          writeJson(res, vaultFailureStatus(error), {
            ok: false,
            error: message,
            vault: safeVaultStatus(store, { refresh: true }),
          })
        }
      },
    },
  ]
}
