/**
 * The host routes: the store, the pool and the host key.
 *
 * Everything the panel needs to manage a host without opening a workspace:
 * list, create/update, delete, forget a pinned key, drop a pooled connection,
 * retry the backoff now, and probe reachability. They share one shape — read a
 * JSON body, act on the store or the pool, answer with `statusForActionError`
 * when the action failed — which is why they live together rather than beside
 * the routes that move files.
 *
 * @module @shiqyka/dsh-ssh-workspace/routes/hosts
 */

import { hostKeyMismatchFields, hostKeyUnpinnedFields, queryParam, readJsonBody, refuseJsonBody, statusForActionError, writeJson } from './kit.js'
import { ROUTES } from './routes.js'
import { isValidHostKeyType } from '../core/shared.js'
import { KINDS } from '../core/diagnostics.js'
import path from 'node:path'
import { homedir } from 'node:os'
import { readdir, stat } from 'node:fs/promises'

const LOCAL_BROWSE_MAX_ENTRIES = 2000

/**
 * Read-only listing of a LOCAL directory for the private-key picker. Includes
 * dot-directories because ~/.ssh is where keys live, and never reads contents.
 * A file path (or trailing key filename) opens its containing folder instead.
 */
export async function listLocalDirectory (requested) {
  const raw = typeof requested === 'string' ? requested.trim() : ''
  const expanded = raw === '' || raw === '~'
    ? homedir()
    : raw.startsWith('~/') || raw.startsWith('~\\')
      ? path.join(homedir(), raw.slice(2))
      : raw
  if (!path.isAbsolute(expanded)) throw new Error(`path must be absolute: ${JSON.stringify(raw)}`)
  let dir = path.resolve(expanded)
  let dirents
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error?.code !== 'ENOTDIR') throw error
    dir = path.dirname(dir)
    dirents = await readdir(dir, { withFileTypes: true })
  }
  const rows = []
  for (const entry of dirents) {
    const full = path.join(dir, entry.name)
    let directory = entry.isDirectory()
    if (!directory && entry.isSymbolicLink()) {
      try {
        directory = (await stat(full)).isDirectory()
      } catch {
        // A dangling symlink points at nothing a picker can open or choose.
        continue
      }
    }
    rows.push({ name: entry.name, path: full, directory })
  }
  rows.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))
  const truncated = rows.length > LOCAL_BROWSE_MAX_ENTRIES
  return {
    ok: true,
    path: dir,
    home: homedir(),
    parent: path.dirname(dir),
    sep: path.sep,
    total: rows.length,
    truncated,
    entries: truncated ? rows.slice(0, LOCAL_BROWSE_MAX_ENTRIES) : rows,
  }
}

/**
 * How long `/hosts/save` waits for the optional fingerprint capture before
 * answering. A dead host can hold the SSH handshake for connectTimeoutMs (15s);
 * the save has already succeeded, so the response must not inherit that wait.
 * The common local/fast capture still returns inline; a slow one keeps running
 * and records its pending row for the next status refresh.
 */
const SAVE_CAPTURE_WAIT_MS = 1_000

/** Wait at most `ms` for `promise`, returning whether it settled. */
function waitAtMost (promise, ms) {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve({ settled: false })
    }, ms)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ settled: true, value })
      },
      (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ settled: true, value: { unreachable: error instanceof Error ? error.message : String(error) } })
      },
    )
  })
}

/** Put a completed capture's outcome into the diagnostics ring. */
function reportHostKeyCapture (engine, alias, result) {
  const diagnostics = engine?.diagnostics
  if (diagnostics === undefined || typeof diagnostics.record !== 'function') return
  if (result?.pending !== undefined) {
    diagnostics.record(
      KINDS.hostKey,
      `captured the pending host key for ${alias} (${result.pending.keyType} ${result.pending.fingerprint})`,
      { alias },
    )
    return
  }
  if (result?.recorded !== undefined) {
    diagnostics.record(KINDS.hostKey, `host key capture for ${alias} skipped: a host key is already recorded`, { alias })
    return
  }
  if (result?.mismatch !== undefined) {
    diagnostics.record(
      KINDS.degraded,
      `host key capture for ${alias} failed: the server presented a key that differs from the recorded one`,
      { alias },
    )
    return
  }
  if (result?.unreachable !== undefined) {
    diagnostics.record(KINDS.degraded, `host key capture for ${alias} failed: ${result.unreachable}`, { alias })
  }
}

/**
 * Build the host route descriptors.
 *
 * @param {object} [deps.savedForwards] - saved forward rows, when persistence is on.
 */
export function hostRoutes ({ engine, forwards, savedForwards, guard, disabler }) {
  return [
    // ---- hosts
    {
      kind: 'exact',
      path: ROUTES.hosts,
      handler: async (req, res) => {
        if (!guard(req, res, 'GET')) return
        const url = new URL(req.url ?? '/', 'http://localhost')
        const query = queryParam(url, 'query') ?? ''
        // Store rows carry the non-secret auth details the editor needs to
        // prefill; secrets (password, passphrase) never leave the store file.
        // `listing()` reports what could NOT be shown as well as what could:
        // a skipped entry and an unreadable store used to render as "no hosts",
        // which is the one thing the user cannot act on.
        const listing = engine.store.listing?.() ?? { rows: engine.store.rows(), skipped: [] }
        const rows = listing.rows.map(row => {
          // The confirm dialog lists live resources, and it is offered for
          // BOTH kinds of card now, so this cannot sit inside the store branch.
          const resources = disabler?.counts?.(row.alias)
          if (row.source !== 'store') return { ...row, resources }
          const entry = engine.store.entry(row.alias) ?? {}
          const auth = entry.auth ?? {}
          return {
            ...row,
            keyPath: typeof auth.keyPath === 'string' ? auth.keyPath : undefined,
            agentPath: typeof auth.agentPath === 'string' ? auth.agentPath : undefined,
            agentForward: entry.agentForward === true,
            compress: entry.compress === true,
            // The remote editor and the new-workspace dialog prefill the
            // host's saved starting directory from here.
            defaultDir: typeof entry.defaultDir === 'string' ? entry.defaultDir : '',
            // Read live, so the numbers describe the moment the panel asked —
            // a cached count would let the dialog promise to close something
            // already gone.
            resources,
            // The normalized chain for the editor to prefill; never credentials.
            proxyJump: Array.isArray(entry.proxyJump) ? entry.proxyJump : [],
          }
        })
        const terms = query.toLowerCase().split(/[\s,，]+/u).filter(Boolean)
        const filtered = terms.length === 0
          ? rows
          : rows.filter(row => {
              const haystack = [row.alias, row.host, row.user, row.description ?? '', ...(row.tags ?? [])].join(' ').toLowerCase()
              return terms.every(term => haystack.includes(term))
            })
        writeJson(res, 200, {
          hosts: filtered,
          // Always present so the client does not have to distinguish "absent"
          // from "empty"; the reason travels with each skipped entry.
          skipped: listing.skipped ?? [],
          ...(listing.storeError === undefined ? {} : { storeError: listing.storeError }),
        })
      },
    },
    // ---- save host (create or update)
    {
      kind: 'exact',
      path: ROUTES.hostSave,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const originalAlias = typeof body?.originalAlias === 'string' && body.originalAlias.trim() !== ''
          ? body.originalAlias.trim()
          : undefined
        const payload = {
          alias: typeof body?.alias === 'string' ? body.alias : '',
          host: typeof body?.host === 'string' ? body.host : '',
          port: typeof body?.port === 'number' ? body.port : 22,
          user: typeof body?.user === 'string' ? body.user : '',
          auth: {
            kind: typeof body?.auth?.kind === 'string' ? body.auth.kind : 'agent',
            keyPath: typeof body?.auth?.keyPath === 'string' ? body.auth.keyPath : '',
            passphrase: typeof body?.auth?.passphrase === 'string' ? body.auth.passphrase : '',
            password: typeof body?.auth?.password === 'string' ? body.auth.password : '',
            agentPath: typeof body?.auth?.agentPath === 'string' ? body.auth.agentPath : '',
          },
          description: typeof body?.description === 'string' ? body.description : '',
          // Normalized in the store (both create and update). Only forwarded
          // when present so a caller that omits the field keeps stored tags.
          ...(body?.tags === undefined ? {} : { tags: body.tags }),
          // Transport options: the editor always posts booleans, so a missing
          // field means "off" rather than "keep the previous value".
          agentForward: body?.agentForward === true,
          compress: body?.compress === true,
          // Only sent when the caller names the field: an older client that
          // omits it must keep the saved directory instead of clearing it on
          // every unrelated edit. The store rejects a non-absolute path (400).
          ...(body?.defaultDir === undefined ? {} : { defaultDir: body.defaultDir }),
          // Absent keeps the stored chain; [] clears it, ['none'] clears it,
          // and any non-array is rejected with 400 by the store's normalization.
          ...(body?.proxyJump === undefined ? {} : { proxyJump: body.proxyJump }),
        }
        const store = engine.store.entryStore
        try {
          // A Host block in ~/.ssh/config is not ours to shadow OR to change.
          // This used to be checked only when the alias was new, so EDITING a
          // store record that shares an alias with a config block went through
          // and silently changed what every other ssh client on this machine
          // resolves — the same harm the create-time check exists to prevent.
          // Renaming to a free alias is still allowed: that is the way out.
          const aliasTrimmed = payload.alias.trim()
          if (aliasTrimmed !== '' && engine.store.sshConfigAliases().includes(aliasTrimmed)) {
            writeJson(res, 409, {
              ok: false,
              error: `alias ${JSON.stringify(aliasTrimmed)} is already defined in ~/.ssh/config; edit that file instead, or pick another alias — a store record under the same name would shadow it`,
            })
            return
          }
          const previous = originalAlias === undefined ? undefined : engine.store.entry?.(originalAlias)
          const entry = originalAlias === undefined
            ? store.create(payload)
            : store.update(originalAlias, payload)
          // A pending fingerprint is tied to its alias and address: a rename or
          // an address change invalidates it, both on disk (store.update) and
          // in the in-memory status list.
          if (originalAlias !== undefined && originalAlias !== entry.alias) {
            engine.unpinnedHostKeys?.delete?.(originalAlias)
          }
          if (previous !== undefined && (previous.host !== entry.host || previous.port !== entry.port)) {
            engine.unpinnedHostKeys?.delete?.(entry.alias)
          }
          // A changed record must not keep serving the old connection.
          if (originalAlias !== undefined) {
            engine.forget(originalAlias)
            // A rename carries the intent with it: the alias is the intent's
            // key, so leaving the old alias on would restore a host that no
            // longer exists and forget the one the user had switched on.
            try {
              const wasOn = store.autoConnectHosts?.().includes(originalAlias) === true
              store.setAutoConnect?.(entry.alias, wasOn)
              store.setAutoConnect?.(originalAlias, false)
            } catch { /* bookkeeping */ }
          }
          engine.forget(entry.alias)
          // A saved host should show its trust state without a "Test":
          // handshake only — the verifier refuses before user authentication, so
          // no saved password is sent — and remember the presented key as
          // pending (the panel shows 「待确认指纹」 right away and after restart).
          // The save already succeeded: an unreachable host is not an error here.
          let hostKey
          if (typeof engine.captureHostKey === 'function') {
            let resolved
            try {
              resolved = engine.store.resolve(entry.alias)
            } catch (error) {
              hostKey = { unreachable: error instanceof Error ? error.message : String(error) }
              reportHostKeyCapture(engine, entry.alias, hostKey)
            }
            if (resolved !== undefined) {
              const capture = Promise.resolve()
                .then(() => engine.captureHostKey(resolved))
                .then(result => {
                  reportHostKeyCapture(engine, entry.alias, result)
                  return result
                }, error => {
                  const result = { unreachable: error instanceof Error ? error.message : String(error) }
                  reportHostKeyCapture(engine, entry.alias, result)
                  return result
                })
              const waited = await waitAtMost(capture, SAVE_CAPTURE_WAIT_MS)
              if (waited.settled) {
                hostKey = waited.value
              } else {
                // The capture keeps running after the response; its guard
                // prevents a stale pending row if the host changes meanwhile.
                engine.diagnostics?.record?.(
                  KINDS.hostKey,
                  `host key capture for ${entry.alias} is still running after ${SAVE_CAPTURE_WAIT_MS} ms; the pending fingerprint will appear when it finishes`,
                  { alias: entry.alias },
                )
              }
            }
          }
          writeJson(res, 200, {
            ok: true,
            alias: entry.alias,
            created: originalAlias === undefined,
            ...(hostKey?.pending !== undefined
              ? { hostKey: { state: 'pending', ...hostKey.pending } }
              : {}),
          })
        } catch (error) {
          // A colliding alias is the caller's to fix (409); an invalid form is
          // 400; an unreadable store is 500 — all from the store's own code.
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // ---- delete host
    {
      kind: 'exact',
      path: ROUTES.hostDelete,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const alias = typeof body?.alias === 'string' ? body.alias.trim() : ''
        if (alias === '') {
          writeJson(res, 400, { error: 'alias is required' })
          return
        }
        try {
          // A Host block in ~/.ssh/config makes this host NOT the store's to
          // remove: deleting a shadowing record only uncovers the config block,
          // so the row the user just deleted reappears (as `ssh-config`) and the
          // "delete" reads as broken. Refuse up front instead of letting the
          // store's own "not found" decide — with a record present it succeeds
          // and the host comes back.
          if (engine.store.sshConfigAliases().includes(alias)) {
            writeJson(res, 409, {
              ok: false,
              error: `${alias} is also defined in ~/.ssh/config, which this plugin never edits — deleting the store record would only fall back to that Host block; remove or rename the block there instead`,
            })
            return
          }
          engine.store.entryStore.delete(alias)
          // The deleted host's pending fingerprint (removed from the store by
          // `delete`) must not linger in the in-memory status list.
          engine.unpinnedHostKeys?.delete?.(alias)
          // A deleted host's intent must go with it, or re-adding the same alias
          // would silently reconnect to a server the user never switched on.
          try { engine.store.entryStore.setAutoConnect?.(alias, false) } catch { /* bookkeeping */ }
          engine.forget(alias)
          writeJson(res, 200, { ok: true, alias })
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    },
    // ---- forget recorded host key (TOFU re-trust)
    {
      kind: 'exact',
      path: ROUTES.hostForgetKey,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const alias = typeof body?.alias === 'string' ? body.alias.trim() : ''
        if (alias === '') {
          writeJson(res, 400, { error: 'alias is required' })
          return
        }
        try {
          const removed = typeof engine.forgetHostKey === 'function'
            ? engine.forgetHostKey(alias)
            : engine.store.forgetHostKey(alias)
          // Drop the pooled connection so the next connect re-pins the key.
          engine.forget(alias)
          writeJson(res, 200, { ok: true, removed })
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // ---- pin the host key the user explicitly confirmed on first connect
    //
    // The engine refuses an unconfirmed key and reports its fingerprint; the
    // panel shows that fingerprint and only this route writes the pin. It
    // records exactly the key the browser displayed, never re-dials, and drops
    // any pooled connection so the replay uses the fresh record.
    {
      kind: 'exact',
      path: ROUTES.hostTrustKey,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const alias = typeof body?.alias === 'string' ? body.alias.trim() : ''
        const keyType = typeof body?.keyType === 'string' ? body.keyType : ''
        const fingerprint = typeof body?.fingerprint === 'string' ? body.fingerprint : ''
        if (alias === '') {
          writeJson(res, 400, { ok: false, error: 'alias is required' })
          return
        }
        if (!isValidHostKeyType(keyType) || !/^SHA256:[A-Za-z0-9+/]{43}$/u.test(fingerprint)) {
          writeJson(res, 400, { ok: false, error: 'keyType and fingerprint must name a valid host key' })
          return
        }
        try {
          const record = engine.trustHostKey(alias, { keyType, fingerprint })
          engine.forget(alias)
          writeJson(res, 200, { ok: true, alias: record.alias, keyType: record.keyType, fingerprint: record.fingerprint })
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // ---- disconnect (close the pooled connection for one host)
    {
      kind: 'exact',
      path: ROUTES.hostDisconnect,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const alias = typeof body?.alias === 'string' ? body.alias.trim() : ''
        if (alias === '') {
          writeJson(res, 400, { error: 'alias is required' })
          return
        }
        const record = engine.pool.get(alias)
        if (record === undefined) {
          // No socket (yet) does not mean "no switch": a host switched on but
          // still handshaking — or one whose boot restore is queued — has a
          // stored intent that must be cleared too, or the next start reconnects
          // it behind the user's back. Clear first; a write failure fails the
          // request rather than leaving a lying "off" button.
          try { engine.store.entryStore.setAutoConnect?.(alias, false) } catch { /* bookkeeping */ }
          // No pooled socket does not mean "nothing is dialing": an in-flight
          // acquire or a boot-queue slot still reports `connecting`. forget()
          // aborts that dial, clears the queue slot and cancels any retry loop.
          engine.forget?.(alias)
          writeJson(res, 200, { ok: true, disconnected: false })
          return
        }
        // Dropping a busy connection would fail whatever rides on it; let the
        // caller retry once the operations settle.
        if (record.inFlight > 0) {
          writeJson(res, 409, { ok: false, error: `the connection has ${record.inFlight} operation(s) in flight — disconnect again once it is idle` })
          return
        }
        try {
          // Requirement: dropping the SSH connection takes its port forwards
          // with it. The connection's own `close` event also tears them down,
          // but that event is not guaranteed — an ssh2 client destroyed without
          // emitting, or replaced by a reconnect, would leave listeners bound to
          // a record nobody owns. Closing by alias first makes it deterministic.
          //
          // This is a DELIBERATE disconnect, so the tunnels must end up exactly
          // where the panel's own "close" button leaves them: intent off and no
          // recorded failure. `closeForAlias` is the unplanned-drop path — it
          // keeps the intent on and records "SSH connection closed", which the
          // panel shows as a red "connection lost" line. A user who clicked
          // disconnect did not lose anything, and telling them otherwise makes
          // a working action look like a fault.
          const closedForwards = savedForwards === undefined
            ? (forwards?.closeForAlias?.(alias, 'SSH connection closed') ?? 0)
            : savedForwards.closeAlias(alias)
          // Clear the stored intent BEFORE tearing down: a write failure must
          // leave both the intent and the connection alone, so the next start
          // cannot reconnect a host the panel just said was off. Swallowed only
          // after the socket is gone is the wrong order — hence here.
          try { engine.store.entryStore.setAutoConnect?.(alias, false) } catch { /* bookkeeping */ }
          engine.forget(alias)
          writeJson(res, 200, { ok: true, disconnected: true, closedForwards })
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // ---- power switch: switch one stored host hard off (or back on)
    //
    // A SEPARATE route from save/intent on purpose. "Switch off" is not an edit
    // of the address, and it is not the auto-connect marker: it is an
    // orchestration that tears down everything this plugin holds for the alias
    // (see lib/hosts/disable.js). Folding it into save would make an ordinary
    // form post able to kill a running command by accident.
    {
      kind: 'exact',
      path: ROUTES.hostToggle,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const alias = typeof body?.alias === 'string' ? body.alias.trim() : ''
        if (alias === '') {
          writeJson(res, 400, { error: 'alias is required' })
          return
        }
        if (disabler === undefined) {
          writeJson(res, 501, { ok: false, error: 'the host power switch is disabled in this deployment' })
          return
        }
        // Both kinds of host can be switched: a store entry carries its own
        // flag, and a ~/.ssh/config host is remembered in the store's
        // `disabledAliases` list. Only an alias that is in neither place is a
        // mistake worth refusing — switching off a typo would be a silent no-op
        // that the panel shows as a dead switch.
        const listed = engine.store.listing?.() ?? { rows: engine.store.rows() }
        if (!(listed.rows ?? []).some(row => row.alias === alias)) {
          writeJson(res, 404, { ok: false, error: `host ${alias} is not in the host list` })
          return
        }
        const enabled = body?.enabled !== false
        try {
          const result = enabled ? disabler.enable(alias) : disabler.disable(alias)
          writeJson(res, 200, { ok: true, ...result })
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // ---- record (or clear) the auto-connect intent — and nothing else
    //
    // The panel's 「开机自动连接」 box is a MARKER, not a switch for the socket.
    // Ticking it says "connect this host the next time DSH starts"; clearing it
    // says "do not". Neither touches the live connection: a host the user just
    // unticked keeps its socket, and a host just ticked does not dial now.
    // `/hosts/reconnect` and `/hosts/disconnect` stay the routes that act on a
    // connection; this one only writes the intent, so a user can mark a host
    // without the click itself connecting or dropping anything.
    {
      kind: 'exact',
      path: ROUTES.hostIntent,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const alias = typeof body?.alias === 'string' ? body.alias.trim() : ''
        if (alias === '') {
          writeJson(res, 400, { error: 'alias is required' })
          return
        }
        // Absent means "on": the panel always sends the value, and a caller
        // that only names the host is asking for the intent, not clearing it.
        const enabled = body?.enabled !== false
        try {
          // An intent for an alias nothing defines would be dialed on every
          // start and fail there, with the failure only visible in diagnostics.
          // Refuse it here, where the user can see why. Both sources count: a
          // store record and a `~/.ssh/config` Host block can both be marked.
          const known = engine.store.entryStore.load().some(row => row.alias === alias) ||
            engine.store.sshConfigAliases().includes(alias)
          if (!known) {
            writeJson(res, 404, { ok: false, error: `unknown host ${JSON.stringify(alias)}` })
            return
          }
          const autoConnect = engine.store.entryStore.setAutoConnect(alias, enabled)
          // An unchecked boot auto-connect entry still waiting behind an
          // earlier host in the serial restore loop must stop reporting
          // "connecting" now; already-live sockets are left alone.
          if (!enabled) engine.autoConnectPending?.delete?.(alias)
          writeJson(res, 200, { ok: true, alias, enabled, autoConnect })
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // ---- reconnect now (skip the backoff)
    //
    // The background loop can be minutes from its next attempt; a user who just
    // fixed their network should not have to wait for it, nor close and reopen
    // the workspace to poke the engine. This is the manual version of the same
    // attempt, so it reports the real error instead of a cheerful "retrying".
    //
    // Deliberately allowed even when nothing is "wanted": the user naming the
    // host is the strongest statement of intent there is (see reconnect.js).
    {
      kind: 'exact',
      path: ROUTES.hostReconnect,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const alias = typeof body?.alias === 'string' ? body.alias.trim() : ''
        if (alias === '') {
          writeJson(res, 400, { error: 'alias is required' })
          return
        }
        if (engine.reconnector === undefined) {
          writeJson(res, 501, { ok: false, error: 'background reconnect is disabled in this deployment' })
          return
        }
        // Reconnecting a switched-off host would undo the switch by hand. The
        // engine would refuse the dial anyway; saying so here names the reason.
        if (engine.isHostDisabled?.(alias) === true) {
          writeJson(res, 409, { ok: false, error: `host ${JSON.stringify(alias)} is switched off; switch it on before reconnecting` })
          return
        }
        const started = Date.now()
        try {
          // Switching a host on is a durable intent, not a one-shot dial: the
          // next DSH start restores it. Set the intent BEFORE dialing so a
          // failure to persist fails the request (no "on" button that will not
          // come back), and a failed dial still leaves the intent recorded for
          // the background loop to keep healing.
          try { engine.store.entryStore.setAutoConnect?.(alias, true) } catch { /* bookkeeping */ }
          const result = await engine.reconnector.retryNow(alias)
          if (result?.ok === false) {
            // The scheduler reports failures as a value so the background loop
            // does not throw; the route must still restore the original error's
            // host-key fields (code/unpinned/mismatch) for the browser card.
            const error = result.failure ?? Object.assign(new Error(result.error ?? 'reconnect failed'), { code: result.code })
            writeJson(res, statusForActionError(error, 502), {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
              ...hostKeyMismatchFields(error),
              ...hostKeyUnpinnedFields(error),
              durationMs: Date.now() - started,
            })
            return
          }
          writeJson(res, 200, { ...result, durationMs: Date.now() - started })
        } catch (error) {
          writeJson(res, statusForActionError(error, 502), {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error),
          })
        }
      },
    },
    // ---- test connection
    //
    // A probe, not a way to connect: it dials the host as configured, proves
    // it answers, then hangs up. Nothing is pooled, nothing is written, and a
    // first-contact host key is accepted for this test only (never pinned):
    // "test" answers whether the connection works, while trusting a key
    // remains an explicit act in the panel.
    {
      kind: 'exact',
      path: ROUTES.test,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const alias = typeof body?.alias === 'string' ? body.alias.trim() : ''
        // The host form's 「测试」 sends the UNSAVED form rather than an alias: it
        // has to answer about the fields on screen, and testing the stored
        // entry would describe the old address. Nothing is written and nothing
        // is pooled — `probeDescriptor` hangs up as soon as the handshake ends.
        if (body?.form !== undefined && body?.form !== null) {
          const started = Date.now()
          try {
            const resolved = engine.store.descriptorForForm(body.form)
            const { durationMs } = await engine.probeDescriptor(resolved)
            writeJson(res, 200, { ok: true, durationMs, released: true })
          } catch (error) {
            writeJson(res, 200, {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
              durationMs: Date.now() - started,
              ...hostKeyMismatchFields(error),
              ...hostKeyUnpinnedFields(error),
            })
          }
          return
        }
        if (alias === '') {
          writeJson(res, 400, { error: 'alias is required' })
          return
        }
        // A switched-off host must not answer "reachable": the answer would be
        // about a host the user just closed, and the probe would dial it.
        if (engine.isHostDisabled?.(alias) === true) {
          writeJson(res, 409, { ok: false, error: `host ${JSON.stringify(alias)} is switched off; switch it on before testing it` })
          return
        }
        const started = Date.now()
        try {
          const resolved = engine.store.resolve(alias)
          const { durationMs } = await engine.probeDescriptor(resolved)
          writeJson(res, 200, { ok: true, durationMs, released: true })
        } catch (error) {
          writeJson(res, 200, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            durationMs: Date.now() - started,
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error),
          })
        }
      },
    },
    {
      // Private key paths name files on THIS machine, not on the remote host.
      kind: 'exact',
      path: ROUTES.localBrowse,
      handler: async (req, res) => {
        if (!guard(req, res, 'GET')) return
        const url = new URL(req.url ?? '/', 'http://localhost')
        try {
          writeJson(res, 200, await listLocalDirectory(queryParam(url, 'path') ?? ''))
        } catch (error) {
          writeJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
  ]
}
