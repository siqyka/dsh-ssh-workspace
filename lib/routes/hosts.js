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

import { queryParam, readJsonBody, refuseJsonBody, statusForActionError, writeJson } from './kit.js'
import { normalizeAllowlist } from '../core/command-policy.js'
import { ROUTES } from './routes.js'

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
          // The allowlist is keyed by ALIAS, not by how the host was defined, so
          // it is read for `~/.ssh/config` hosts too: a rule written for "that
          // box" must survive the host being declared in a different place.
          const commandPolicy = engine.store.entryStore?.commandPolicy?.(row.alias) ?? { allow: [] }
          // The OS is a CACHED fact, only known after a probe. It rides on every
          // row (both kinds of card) because the panel uses it to say which
          // features this host cannot offer at all — an `undefined` here means
          // "not probed yet", never "POSIX".
          const os = engine.environmentOf?.(row.alias)?.os
          if (row.source !== 'store') return { ...row, resources, commandPolicy, os }
          const entry = engine.store.entry(row.alias) ?? {}
          const auth = entry.auth ?? {}
          return {
            ...row,
            keyPath: typeof auth.keyPath === 'string' ? auth.keyPath : undefined,
            agentPath: typeof auth.agentPath === 'string' ? auth.agentPath : undefined,
            agentForward: entry.agentForward === true,
            compress: entry.compress === true,
            commandPolicy,
            os,
            // Read live, so the numbers describe the moment the panel asked —
            // a cached count would let the dialog promise to close something
            // already gone.
            resources,
          }
        })
        const filtered = query === ''
          ? rows
          : rows.filter(row => [row.alias, row.host, row.user, row.description ?? '', ...(row.tags ?? [])]
              .join(' ')
              .toLowerCase()
              .includes(query.toLowerCase()))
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
          // Tags were stored, filtered on by both the route and the agent tool,
          // and had no way IN — the save route dropped them, so the panel's new
          // editor field would have been a no-op and a hand-edited
          // `dsh-ssh.json` was the only source. Normalized here (trim, drop
          // blanks, de-duplicate) so the store never holds two spellings of one
          // tag and the search box matches what the card shows.
          tags: Array.isArray(body?.tags)
            ? [...new Set(body.tags.filter(tag => typeof tag === 'string').map(tag => tag.trim()).filter(tag => tag !== ''))]
            : [],
          // Transport options: the editor always posts booleans, so a missing
          // field means "off" rather than "keep the previous value".
          agentForward: body?.agentForward === true,
          compress: body?.compress === true,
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
          const entry = originalAlias === undefined
            ? store.create(payload)
            : store.update(originalAlias, payload)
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
          writeJson(res, 200, { ok: true, alias: entry.alias, created: originalAlias === undefined })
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
          const removed = engine.store.forgetHostKey(alias)
          // Drop the pooled connection so the next connect re-pins the key.
          engine.forget(alias)
          writeJson(res, 200, { ok: true, removed })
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
          writeJson(res, 200, { ...result, durationMs: Date.now() - started })
        } catch (error) {
          writeJson(res, statusForActionError(error, 502), { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // ---- test connection
    //
    // A probe, not a way to connect: it proves the host answers and then
    // releases the connection IT opened. Leaving that connection pooled made
    // "test" quietly double as "connect", so a user who only wanted to know
    // whether the host answers ended up with a live session they never asked
    // for.
    //
    // Two cases where the connection is deliberately kept:
    //   - it was ALREADY pooled before this probe (the user's own connection is
    //     not this request's to drop);
    //   - anything rides on it — an open port forward pins it with `holds`, and
    //     tearing it down there would break a tunnel the user did not ask to
    //     close.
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
          const existed = engine.pool?.has?.(alias) === true
          const record = await engine.acquire(alias)
          const durationMs = Date.now() - started
          const held = (record?.holds ?? 0) > 0
          let released = false
          if (!existed && !held && (record?.inFlight ?? 0) === 0) {
            engine.forget(alias)
            released = true
          }
          writeJson(res, 200, {
            ok: true,
            durationMs,
            released,
            ...(held
              ? { heldBy: 'an open port forward still holds this connection' }
              : existed ? { heldBy: 'the connection was already open' } : {}),
          })
        } catch (error) {
          writeJson(res, 200, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            durationMs: Date.now() - started,
          })
        }
      },
    },
    // ---- one host's command allowlist
    {
      kind: 'exact',
      path: ROUTES.commandPolicy,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const alias = typeof body?.alias === 'string' ? body.alias.trim() : ''
        if (alias === '') {
          writeJson(res, 400, { ok: false, error: 'alias is required' })
          return
        }
        // Written rules are matched against EVERY later command on this host, so
        // a list this version cannot parse is refused here — silently dropping a
        // typo would leave the user believing a rule is in force.
        const normalized = normalizeAllowlist(body?.allow)
        if (normalized.rejected.length > 0) {
          writeJson(res, 400, {
            ok: false,
            error: `cannot save the allowlist: ${normalized.rejected.map(item => `${JSON.stringify(item.text)} (${item.reason})`).join('; ')}`,
            rejected: normalized.rejected,
          })
          return
        }
        const mode = body?.mode === undefined
          ? undefined
          : body.mode === null
            ? null
            : (body.mode === 'off' || body.mode === 'all' || body.mode === 'rules' || body.mode === 'allowlist' ? body.mode : 'invalid')
        if (mode === 'invalid') {
          writeJson(res, 400, { ok: false, error: `unknown confirmation mode ${JSON.stringify(body.mode)}` })
          return
        }
        try {
          const store = engine.store.entryStore
          const known = store.load().some(row => row.alias === alias) || engine.store.sshConfigAliases().includes(alias)
          if (!known) {
            writeJson(res, 404, { ok: false, error: `unknown host ${JSON.stringify(alias)}` })
            return
          }
          const saved = store.setCommandPolicy(alias, {
            // The normalized spellings are what gets stored: "git   status" and
            // "git status" must not be two rules that behave the same and read
            // differently in the panel.
            allow: normalized.rules.map(rule => (rule.subcommand === undefined ? rule.program : `${rule.program} ${rule.subcommand}`)),
            ...(mode === undefined ? {} : { mode }),
          })
          writeJson(res, 200, { ok: true, alias, commandPolicy: saved })
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
  ]
}
