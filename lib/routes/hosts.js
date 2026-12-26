import { hostKeyMismatchFields, hostKeyUnpinnedFields, queryParam, readJsonBody, refuseJsonBody, statusForActionError, writeJson } from "./kit.js";
import { ROUTES } from "./routes.js";
import { isValidHostKeyType } from "../core/shared.js";
import { KINDS } from "../core/diagnostics.js";
import path from "node:path";
import { homedir } from "node:os";
import { readdir, stat } from "node:fs/promises";
const LOCAL_BROWSE_MAX_ENTRIES = 2e3;
async function listLocalDirectory(requested) {
  const raw = typeof requested === "string" ? requested.trim() : "";
  const expanded = raw === "" || raw === "~" ? homedir() : raw.startsWith("~/") || raw.startsWith("~\\") ? path.join(homedir(), raw.slice(2)) : raw;
  if (!path.isAbsolute(expanded)) throw new Error(`path must be absolute: ${JSON.stringify(raw)}`);
  let dir = path.resolve(expanded);
  let dirents;
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code !== "ENOTDIR") throw error;
    dir = path.dirname(dir);
    dirents = await readdir(dir, { withFileTypes: true });
  }
  const rows = [];
  for (const entry of dirents) {
    const full = path.join(dir, entry.name);
    let directory = entry.isDirectory();
    if (!directory && entry.isSymbolicLink()) {
      try {
        directory = (await stat(full)).isDirectory();
      } catch {
        continue;
      }
    }
    rows.push({ name: entry.name, path: full, directory });
  }
  rows.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
  const truncated = rows.length > LOCAL_BROWSE_MAX_ENTRIES;
  return {
    ok: true,
    path: dir,
    home: homedir(),
    parent: path.dirname(dir),
    sep: path.sep,
    total: rows.length,
    truncated,
    entries: truncated ? rows.slice(0, LOCAL_BROWSE_MAX_ENTRIES) : rows
  };
}
const SAVE_CAPTURE_WAIT_MS = 1e3;
function waitAtMost(promise, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ settled: false });
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ settled: true, value });
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ settled: true, value: { unreachable: error instanceof Error ? error.message : String(error) } });
      }
    );
  });
}
function reportHostKeyCapture(engine, alias, result) {
  const diagnostics = engine?.diagnostics;
  if (diagnostics === void 0 || typeof diagnostics.record !== "function") return;
  if (result?.pending !== void 0) {
    diagnostics.record(
      KINDS.hostKey,
      `captured the pending host key for ${alias} (${result.pending.keyType} ${result.pending.fingerprint})`,
      { alias }
    );
    return;
  }
  if (result?.recorded !== void 0) {
    diagnostics.record(KINDS.hostKey, `host key capture for ${alias} skipped: a host key is already recorded`, { alias });
    return;
  }
  if (result?.mismatch !== void 0) {
    diagnostics.record(
      KINDS.degraded,
      `host key capture for ${alias} failed: the server presented a key that differs from the recorded one`,
      { alias }
    );
    return;
  }
  if (result?.unreachable !== void 0) {
    diagnostics.record(KINDS.degraded, `host key capture for ${alias} failed: ${result.unreachable}`, { alias });
  }
}
function hostRoutes({ engine, forwards, savedForwards, guard, disabler }) {
  return [
    // ---- hosts
    {
      kind: "exact",
      path: ROUTES.hosts,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const query = queryParam(url, "query") ?? "";
        const listing = engine.store.listing?.() ?? { rows: engine.store.rows(), skipped: [] };
        const rows = listing.rows.map((row) => {
          const resources = disabler?.counts?.(row.alias);
          if (row.source !== "store") return { ...row, resources };
          const entry = engine.store.entry(row.alias) ?? {};
          const auth = entry.auth ?? {};
          return {
            ...row,
            keyPath: typeof auth.keyPath === "string" ? auth.keyPath : void 0,
            agentPath: typeof auth.agentPath === "string" ? auth.agentPath : void 0,
            agentForward: entry.agentForward === true,
            compress: entry.compress === true,
            // The remote editor and the new-workspace dialog prefill the
            // host's saved starting directory from here.
            defaultDir: typeof entry.defaultDir === "string" ? entry.defaultDir : "",
            // Read live, so the numbers describe the moment the panel asked —
            // a cached count would let the dialog promise to close something
            // already gone.
            resources,
            // The normalized chain for the editor to prefill; never credentials.
            proxyJump: Array.isArray(entry.proxyJump) ? entry.proxyJump : []
          };
        });
        const terms = query.toLowerCase().split(/[\s,，]+/u).filter(Boolean);
        const filtered = terms.length === 0 ? rows : rows.filter((row) => {
          const haystack = [row.alias, row.host, row.user, row.description ?? "", ...row.tags ?? []].join(" ").toLowerCase();
          return terms.every((term) => haystack.includes(term));
        });
        writeJson(res, 200, {
          hosts: filtered,
          // Always present so the client does not have to distinguish "absent"
          // from "empty"; the reason travels with each skipped entry.
          skipped: listing.skipped ?? [],
          ...listing.storeError === void 0 ? {} : { storeError: listing.storeError }
        });
      }
    },
    // ---- save host (create or update)
    {
      kind: "exact",
      path: ROUTES.hostSave,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const originalAlias = typeof body?.originalAlias === "string" && body.originalAlias.trim() !== "" ? body.originalAlias.trim() : void 0;
        const payload = {
          alias: typeof body?.alias === "string" ? body.alias : "",
          host: typeof body?.host === "string" ? body.host : "",
          port: typeof body?.port === "number" ? body.port : 22,
          user: typeof body?.user === "string" ? body.user : "",
          auth: {
            kind: typeof body?.auth?.kind === "string" ? body.auth.kind : "agent",
            keyPath: typeof body?.auth?.keyPath === "string" ? body.auth.keyPath : "",
            passphrase: typeof body?.auth?.passphrase === "string" ? body.auth.passphrase : "",
            password: typeof body?.auth?.password === "string" ? body.auth.password : "",
            agentPath: typeof body?.auth?.agentPath === "string" ? body.auth.agentPath : ""
          },
          description: typeof body?.description === "string" ? body.description : "",
          // Normalized in the store (both create and update). Only forwarded
          // when present so a caller that omits the field keeps stored tags.
          ...body?.tags === void 0 ? {} : { tags: body.tags },
          // Transport options: the editor always posts booleans, so a missing
          // field means "off" rather than "keep the previous value".
          agentForward: body?.agentForward === true,
          compress: body?.compress === true,
          // Only sent when the caller names the field: an older client that
          // omits it must keep the saved directory instead of clearing it on
          // every unrelated edit. The store rejects a non-absolute path (400).
          ...body?.defaultDir === void 0 ? {} : { defaultDir: body.defaultDir },
          // Absent keeps the stored chain; [] clears it, ['none'] clears it,
          // and any non-array is rejected with 400 by the store's normalization.
          ...body?.proxyJump === void 0 ? {} : { proxyJump: body.proxyJump }
        };
        const store = engine.store.entryStore;
        try {
          const aliasTrimmed = payload.alias.trim();
          if (aliasTrimmed !== "" && engine.store.sshConfigAliases().includes(aliasTrimmed)) {
            writeJson(res, 409, {
              ok: false,
              error: `alias ${JSON.stringify(aliasTrimmed)} is already defined in ~/.ssh/config; edit that file instead, or pick another alias — a store record under the same name would shadow it`
            });
            return;
          }
          const previous = originalAlias === void 0 ? void 0 : engine.store.entry?.(originalAlias);
          const entry = originalAlias === void 0 ? store.create(payload) : store.update(originalAlias, payload);
          if (originalAlias !== void 0 && originalAlias !== entry.alias) {
            engine.unpinnedHostKeys?.delete?.(originalAlias);
          }
          if (previous !== void 0 && (previous.host !== entry.host || previous.port !== entry.port)) {
            engine.unpinnedHostKeys?.delete?.(entry.alias);
          }
          if (originalAlias !== void 0) {
            engine.forget(originalAlias);
            try {
              const wasOn = store.autoConnectHosts?.().includes(originalAlias) === true;
              store.setAutoConnect?.(entry.alias, wasOn);
              store.setAutoConnect?.(originalAlias, false);
            } catch {
            }
          }
          engine.forget(entry.alias);
          let hostKey;
          if (typeof engine.captureHostKey === "function") {
            let resolved;
            try {
              resolved = engine.store.resolve(entry.alias);
            } catch (error) {
              hostKey = { unreachable: error instanceof Error ? error.message : String(error) };
              reportHostKeyCapture(engine, entry.alias, hostKey);
            }
            if (resolved !== void 0) {
              const capture = Promise.resolve().then(() => engine.captureHostKey(resolved)).then((result) => {
                reportHostKeyCapture(engine, entry.alias, result);
                return result;
              }, (error) => {
                const result = { unreachable: error instanceof Error ? error.message : String(error) };
                reportHostKeyCapture(engine, entry.alias, result);
                return result;
              });
              const waited = await waitAtMost(capture, SAVE_CAPTURE_WAIT_MS);
              if (waited.settled) {
                hostKey = waited.value;
              } else {
                engine.diagnostics?.record?.(
                  KINDS.hostKey,
                  `host key capture for ${entry.alias} is still running after ${SAVE_CAPTURE_WAIT_MS} ms; the pending fingerprint will appear when it finishes`,
                  { alias: entry.alias }
                );
              }
            }
          }
          writeJson(res, 200, {
            ok: true,
            alias: entry.alias,
            created: originalAlias === void 0,
            ...hostKey?.pending !== void 0 ? { hostKey: { state: "pending", ...hostKey.pending } } : {}
          });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- delete host
    {
      kind: "exact",
      path: ROUTES.hostDelete,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        if (alias === "") {
          writeJson(res, 400, { error: "alias is required" });
          return;
        }
        try {
          if (engine.store.sshConfigAliases().includes(alias)) {
            writeJson(res, 409, {
              ok: false,
              error: `${alias} is also defined in ~/.ssh/config, which this plugin never edits — deleting the store record would only fall back to that Host block; remove or rename the block there instead`
            });
            return;
          }
          engine.store.entryStore.delete(alias);
          engine.unpinnedHostKeys?.delete?.(alias);
          try {
            engine.store.entryStore.setAutoConnect?.(alias, false);
          } catch {
          }
          engine.forget(alias);
          writeJson(res, 200, { ok: true, alias });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), {
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
    },
    // ---- forget recorded host key (TOFU re-trust)
    {
      kind: "exact",
      path: ROUTES.hostForgetKey,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        if (alias === "") {
          writeJson(res, 400, { error: "alias is required" });
          return;
        }
        try {
          const removed = typeof engine.forgetHostKey === "function" ? engine.forgetHostKey(alias) : engine.store.forgetHostKey(alias);
          engine.forget(alias);
          writeJson(res, 200, { ok: true, removed });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- pin the host key the user explicitly confirmed on first connect
    //
    // The engine refuses an unconfirmed key and reports its fingerprint; the
    // panel shows that fingerprint and only this route writes the pin. It
    // records exactly the key the browser displayed, never re-dials, and drops
    // any pooled connection so the replay uses the fresh record.
    {
      kind: "exact",
      path: ROUTES.hostTrustKey,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        const keyType = typeof body?.keyType === "string" ? body.keyType : "";
        const fingerprint = typeof body?.fingerprint === "string" ? body.fingerprint : "";
        if (alias === "") {
          writeJson(res, 400, { ok: false, error: "alias is required" });
          return;
        }
        if (!isValidHostKeyType(keyType) || !/^SHA256:[A-Za-z0-9+/]{43}$/u.test(fingerprint)) {
          writeJson(res, 400, { ok: false, error: "keyType and fingerprint must name a valid host key" });
          return;
        }
        try {
          const record = engine.trustHostKey(alias, { keyType, fingerprint });
          engine.forget(alias);
          writeJson(res, 200, { ok: true, alias: record.alias, keyType: record.keyType, fingerprint: record.fingerprint });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- disconnect (close the pooled connection for one host)
    {
      kind: "exact",
      path: ROUTES.hostDisconnect,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        if (alias === "") {
          writeJson(res, 400, { error: "alias is required" });
          return;
        }
        const record = engine.pool.get(alias);
        if (record === void 0) {
          try {
            engine.store.entryStore.setAutoConnect?.(alias, false);
          } catch {
          }
          engine.forget?.(alias);
          writeJson(res, 200, { ok: true, disconnected: false });
          return;
        }
        if (record.inFlight > 0) {
          writeJson(res, 409, { ok: false, error: `the connection has ${record.inFlight} operation(s) in flight — disconnect again once it is idle` });
          return;
        }
        try {
          const closedForwards = savedForwards === void 0 ? forwards?.closeForAlias?.(alias, "SSH connection closed") ?? 0 : savedForwards.closeAlias(alias);
          try {
            engine.store.entryStore.setAutoConnect?.(alias, false);
          } catch {
          }
          engine.forget(alias);
          writeJson(res, 200, { ok: true, disconnected: true, closedForwards });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- power switch: switch one stored host hard off (or back on)
    //
    // A SEPARATE route from save/intent on purpose. "Switch off" is not an edit
    // of the address, and it is not the auto-connect marker: it is an
    // orchestration that tears down everything this plugin holds for the alias
    // (see lib/hosts/disable.js). Folding it into save would make an ordinary
    // form post able to kill a running command by accident.
    {
      kind: "exact",
      path: ROUTES.hostToggle,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        if (alias === "") {
          writeJson(res, 400, { error: "alias is required" });
          return;
        }
        if (disabler === void 0) {
          writeJson(res, 501, { ok: false, error: "the host power switch is disabled in this deployment" });
          return;
        }
        const listed = engine.store.listing?.() ?? { rows: engine.store.rows() };
        if (!(listed.rows ?? []).some((row) => row.alias === alias)) {
          writeJson(res, 404, { ok: false, error: `host ${alias} is not in the host list` });
          return;
        }
        const enabled = body?.enabled !== false;
        try {
          const result = enabled ? disabler.enable(alias) : disabler.disable(alias);
          writeJson(res, 200, { ok: true, ...result });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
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
      kind: "exact",
      path: ROUTES.hostIntent,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        if (alias === "") {
          writeJson(res, 400, { error: "alias is required" });
          return;
        }
        const enabled = body?.enabled !== false;
        try {
          const known = engine.store.entryStore.load().some((row) => row.alias === alias) || engine.store.sshConfigAliases().includes(alias);
          if (!known) {
            writeJson(res, 404, { ok: false, error: `unknown host ${JSON.stringify(alias)}` });
            return;
          }
          const autoConnect = engine.store.entryStore.setAutoConnect(alias, enabled);
          if (!enabled) engine.autoConnectPending?.delete?.(alias);
          writeJson(res, 200, { ok: true, alias, enabled, autoConnect });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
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
      kind: "exact",
      path: ROUTES.hostReconnect,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        if (alias === "") {
          writeJson(res, 400, { error: "alias is required" });
          return;
        }
        if (engine.reconnector === void 0) {
          writeJson(res, 501, { ok: false, error: "background reconnect is disabled in this deployment" });
          return;
        }
        if (engine.isHostDisabled?.(alias) === true) {
          writeJson(res, 409, { ok: false, error: `host ${JSON.stringify(alias)} is switched off; switch it on before reconnecting` });
          return;
        }
        const started = Date.now();
        try {
          try {
            engine.store.entryStore.setAutoConnect?.(alias, true);
          } catch {
          }
          const result = await engine.reconnector.retryNow(alias);
          if (result?.ok === false) {
            const error = result.failure ?? Object.assign(new Error(result.error ?? "reconnect failed"), { code: result.code });
            writeJson(res, statusForActionError(error, 502), {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
              ...hostKeyMismatchFields(error),
              ...hostKeyUnpinnedFields(error),
              durationMs: Date.now() - started
            });
            return;
          }
          writeJson(res, 200, { ...result, durationMs: Date.now() - started });
        } catch (error) {
          writeJson(res, statusForActionError(error, 502), {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    },
    // ---- test connection
    //
    // A probe, not a way to connect: it dials the host as configured, proves
    // it answers, then hangs up. Nothing is pooled, nothing is written, and a
    // first-contact host key is accepted for this test only (never pinned):
    // "test" answers whether the connection works, while trusting a key
    // remains an explicit act in the panel.
    {
      kind: "exact",
      path: ROUTES.test,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        if (body?.form !== void 0 && body?.form !== null) {
          const started2 = Date.now();
          try {
            const resolved = engine.store.descriptorForForm(body.form);
            const { durationMs } = await engine.probeDescriptor(resolved);
            writeJson(res, 200, { ok: true, durationMs, released: true });
          } catch (error) {
            writeJson(res, 200, {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
              durationMs: Date.now() - started2,
              ...hostKeyMismatchFields(error),
              ...hostKeyUnpinnedFields(error)
            });
          }
          return;
        }
        if (alias === "") {
          writeJson(res, 400, { error: "alias is required" });
          return;
        }
        if (engine.isHostDisabled?.(alias) === true) {
          writeJson(res, 409, { ok: false, error: `host ${JSON.stringify(alias)} is switched off; switch it on before testing it` });
          return;
        }
        const started = Date.now();
        try {
          const resolved = engine.store.resolve(alias);
          const { durationMs } = await engine.probeDescriptor(resolved);
          writeJson(res, 200, { ok: true, durationMs, released: true });
        } catch (error) {
          writeJson(res, 200, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            durationMs: Date.now() - started,
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    },
    {
      // Private key paths name files on THIS machine, not on the remote host.
      kind: "exact",
      path: ROUTES.localBrowse,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        try {
          writeJson(res, 200, await listLocalDirectory(queryParam(url, "path") ?? ""));
        } catch (error) {
          writeJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  ];
}
export {
  hostRoutes,
  listLocalDirectory
};
