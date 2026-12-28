import { realpathSync } from "node:fs";
import { ownershipSnapshotCopy } from "../surface/ownership.js";
import { formatRemotePath, isRemotePath, parseRemotePath, unfoldRemoteSpelling, workspaceEntityPath } from "../core/protocol.js";
import { preferencesPatchOf } from "../hosts/preferences.js";
import { AUDIT_DISK_BYTES_DEFAULT, auditSettingsPatchOf } from "../engine/audit-limits.js";
import { publicAuditRow } from "../engine/command-log.js";
import { oldestProbe, statusProvenance } from "../surface/status.js";
import { renderSelfCheck, selfCheck } from "../report/capabilities.js";
import { buildSupportBundle, diagnose, DIAGNOSIS_VERSION } from "../report/report.js";
import { schemeRules } from "../fs/passthrough.js";
import { withSftpTimeout } from "../fs/sftp-timeout.js";
import { hostKeyMismatchFields, hostKeyUnpinnedFields, queryParam, readJsonBody, refuseJsonBody, statusForActionError, trimmedParam, writeJson } from "./kit.js";
import { ROUTES, SERVER_FEATURES } from "./routes.js";
const EXTRA_DIR_LEASE_TTL_MS = 30 * 60 * 1e3;
const LEASE_TOKEN_RE = /^[A-Za-z0-9_-]{8,80}$/u;
const extraDirLeases = /* @__PURE__ */ new Map();
let reconcileTail = Promise.resolve();
function errorMessageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
function realFilePathOf(file) {
  if (typeof file !== "string" || file === "") return null;
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}
function canonicalRemoteWorkspace(path) {
  if (typeof path !== "string" || path === "") return void 0;
  const spelling = unfoldRemoteSpelling(path);
  if (!isRemotePath(spelling)) return void 0;
  try {
    const parsed = parseRemotePath(spelling);
    if (parsed === void 0) return void 0;
    return formatRemotePath(parsed.alias, parsed.remotePath);
  } catch {
    return void 0;
  }
}
function detachedWorkspaceSet({ router, detached } = {}) {
  const set = /* @__PURE__ */ new Set();
  const add = (paths) => {
    for (const path of paths ?? []) {
      const canonical = canonicalRemoteWorkspace(path);
      if (canonical !== void 0) set.add(canonical);
    }
  };
  try {
    add(router?.listDisabled?.());
  } catch {
  }
  add(detached);
  return set;
}
function hostDisabledPredicate(disabledHosts) {
  if (typeof disabledHosts === "function") return (alias) => disabledHosts(alias) === true;
  if (disabledHosts === void 0 || disabledHosts === null) return () => false;
  if (typeof disabledHosts.isHostDisabled === "function") return (alias) => disabledHosts.isHostDisabled(alias) === true;
  const set = disabledHosts instanceof Set ? disabledHosts : new Set(typeof disabledHosts[Symbol.iterator] === "function" ? disabledHosts : []);
  return (alias) => set.has(alias);
}
function defaultEnvironmentOf(registry, entity) {
  let id;
  try {
    id = entity?.defaultEnvironmentId;
  } catch {
    return void 0;
  }
  if (typeof id !== "string" || id === "") return void 0;
  try {
    return registry?.environments?.get?.(id);
  } catch {
    return void 0;
  }
}
function isCoveredByRoots(router, parts) {
  let roots;
  try {
    roots = router?.listRoots?.() ?? [];
  } catch {
    return false;
  }
  for (const root of roots) {
    let parsed;
    try {
      parsed = parseRemotePath(unfoldRemoteSpelling(root));
    } catch {
      continue;
    }
    if (parsed === void 0 || parsed.alias !== parts.alias) continue;
    if (parts.remotePath === parsed.remotePath) return true;
    if (parts.remotePath.startsWith(parsed.remotePath === "/" ? "/" : `${parsed.remotePath}/`)) return true;
  }
  return false;
}
function recordExtraDirLease(workspacePath, leaseToken, now = Date.now()) {
  if (typeof leaseToken !== "string" || !LEASE_TOKEN_RE.test(leaseToken)) return void 0;
  const canonical = canonicalRemoteWorkspace(workspacePath);
  if (canonical === void 0) return void 0;
  let tokens = extraDirLeases.get(canonical);
  if (tokens === void 0) {
    tokens = /* @__PURE__ */ new Map();
    extraDirLeases.set(canonical, tokens);
  }
  tokens.set(leaseToken, now);
  return canonical;
}
function resetExtraDirLeasesForTest() {
  extraDirLeases.clear();
  reconcileTail = Promise.resolve();
}
function syncEnvironmentRoots({ router, registry, detached, disabledHosts } = {}) {
  const restored = [];
  const errors = [];
  if (typeof router?.addRoot !== "function") return { restored, errors };
  const detachedSet = detachedWorkspaceSet({ router, detached });
  const isHostDisabled = hostDisabledPredicate(disabledHosts);
  let entities;
  try {
    entities = registry?.list?.() ?? [];
  } catch (error) {
    errors.push({ path: "", error: errorMessageOf(error) });
    return { restored, errors };
  }
  for (const entity of entities) {
    let mainPath;
    try {
      mainPath = workspaceEntityPath(entity, registry);
    } catch {
      continue;
    }
    if (typeof mainPath !== "string" || !isRemotePath(mainPath)) continue;
    let mainParts;
    try {
      mainParts = parseRemotePath(unfoldRemoteSpelling(mainPath));
    } catch (error) {
      errors.push({ path: mainPath, error: errorMessageOf(error) });
      continue;
    }
    if (mainParts === void 0) continue;
    const main = formatRemotePath(mainParts.alias, mainParts.remotePath);
    if (detachedSet.has(main)) continue;
    const candidates = [main];
    for (const resource of defaultEnvironmentOf(registry, entity)?.resources ?? []) {
      const path = typeof resource?.path === "string" ? resource.path : void 0;
      if (path === void 0 || !isRemotePath(path)) continue;
      candidates.push(path);
    }
    for (const candidate of candidates) {
      let parts;
      try {
        parts = parseRemotePath(unfoldRemoteSpelling(candidate));
      } catch (error) {
        errors.push({ path: candidate, error: errorMessageOf(error) });
        continue;
      }
      if (parts === void 0) continue;
      if (isHostDisabled(parts.alias)) continue;
      if (isCoveredByRoots(router, parts)) continue;
      const canonical = formatRemotePath(parts.alias, parts.remotePath);
      try {
        router.addRoot(parts.alias, parts.remotePath);
        restored.push(canonical);
      } catch (error) {
        errors.push({ path: canonical, error: errorMessageOf(error) });
      }
    }
  }
  return { restored, errors };
}
function collectCommitted({ router, registry, detached }) {
  const committedPaths = /* @__PURE__ */ new Set();
  const mainRoots = /* @__PURE__ */ new Set();
  const detachedSet = detachedWorkspaceSet({ router, detached });
  let entities;
  try {
    entities = registry?.list?.() ?? [];
  } catch {
    entities = [];
  }
  for (const entity of entities) {
    let mainPath;
    try {
      mainPath = workspaceEntityPath(entity, registry);
    } catch {
      continue;
    }
    const main = canonicalRemoteWorkspace(mainPath);
    if (main === void 0) continue;
    mainRoots.add(main);
    if (detachedSet.has(main)) continue;
    for (const resource of defaultEnvironmentOf(registry, entity)?.resources ?? []) {
      const canonical = canonicalRemoteWorkspace(resource?.path);
      if (canonical !== void 0) committedPaths.add(canonical);
    }
  }
  return { committedPaths, mainRoots };
}
function reconcileLeasesOnce({ router, registry, now, ttlMs, detached, disabledHosts, release }) {
  const { committedPaths, mainRoots } = collectCommitted({ router, registry, detached });
  const removed = [];
  const kept = [];
  const errors = [];
  let protectedSkipped = 0;
  for (const token of release ?? []) {
    if (typeof token !== "string" || token === "") continue;
    for (const tokens of extraDirLeases.values()) tokens.delete(token);
  }
  for (const [canonical, tokens] of [...extraDirLeases.entries()]) {
    if (!committedPaths.has(canonical)) {
      for (const [token, createdAt] of [...tokens.entries()]) {
        if (now - createdAt > ttlMs) tokens.delete(token);
      }
    }
    if (mainRoots.has(canonical)) {
      extraDirLeases.delete(canonical);
      protectedSkipped += 1;
      continue;
    }
    if (committedPaths.has(canonical) || tokens.size > 0) {
      kept.push(canonical);
      continue;
    }
    try {
      if (typeof router?.removeRoot === "function") router.removeRoot(canonical);
      extraDirLeases.delete(canonical);
      removed.push(canonical);
    } catch (error) {
      errors.push({ path: canonical, error: errorMessageOf(error) });
    }
  }
  const sync = syncEnvironmentRoots({ router, registry, detached, disabledHosts });
  return { removed, kept, protectedSkipped, restored: sync.restored, errors: [...errors, ...sync.errors] };
}
async function reconcileExtraDirLeases({
  router,
  registry,
  now = Date.now(),
  ttlMs = EXTRA_DIR_LEASE_TTL_MS,
  detached,
  disabledHosts,
  release
} = {}) {
  const run = () => reconcileLeasesOnce({ router, registry, now, ttlMs, detached, disabledHosts, release });
  const pending = reconcileTail.then(run, run);
  reconcileTail = pending.then(() => void 0, () => void 0);
  return pending;
}
async function sweepExpiredExtraDirLeases(options = {}) {
  return reconcileExtraDirLeases(options);
}
function makeWorkspaceDomainLeaseReconciler({ router, registry, detached, disabledHosts, onFailure } = {}) {
  const report = (message) => {
    if (typeof onFailure === "function") onFailure(message);
  };
  return (change) => {
    if (change?.domain !== "workspace") return;
    reconcileExtraDirLeases({ router, registry, detached, disabledHosts }).then((result) => {
      for (const failure of result?.errors ?? []) {
        report(`could not reconcile extra directory root "${failure.path}": ${failure.error}`);
      }
    }).catch((error) => report(`workspace domain lease reconcile failed: ${errorMessageOf(error)}`));
  };
}
function preferencesOfStore(engine) {
  const store = engine?.store?.entryStore;
  if (typeof store?.preferences !== "function") return void 0;
  return store.preferences();
}
function vaultStatusOf(engine) {
  const store = engine?.store?.entryStore;
  if (typeof store?.vaultStatus !== "function") return { mode: "file", available: false, reason: "credential store unavailable" };
  try {
    return store.vaultStatus();
  } catch (error) {
    return { mode: "file", available: false, reason: error instanceof Error ? error.message : "credential vault status unavailable" };
  }
}
function workspaceRoutes(deps) {
  const { engine, router, forwards, reverseForwards, savedForwards, passthroughSettings, shells, remoteSkills, ctx, guard, diagnosisInput, normalizeUnmountMode, archiveWorkspaceSessions, unarchiveWorkspaceSessions } = deps;
  return [
    // ---- mount status
    {
      kind: "exact",
      path: ROUTES.status,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const mounted = router.listRoots();
        const connections = [...engine.pool.entries()].map(([alias, record]) => ({
          alias,
          state: record.broken ? "broken" : "connected",
          inFlight: record.inFlight,
          idleAt: record.idleAt,
          // The generation, and the sentence that explains it. The panel shows
          // the sentence; `generation` travels too so a client can notice a
          // CHANGE between two refreshes rather than only reading the label.
          generation: record.generation ?? 0,
          generationNote: engine.describeGeneration?.(alias) ?? ""
        }));
        const reconnecting = engine.reconnector?.list?.() ?? [];
        let autoConnect = [];
        try {
          autoConnect = engine.store?.entryStore?.autoConnectHosts?.() ?? [];
        } catch {
        }
        const connecting = [.../* @__PURE__ */ new Set([
          ...engine.autoConnectPending ?? [],
          ...engine.acquiring?.keys?.() ?? []
        ])];
        const failures = engine.failureRows?.() ?? [];
        const unpinnedHostKeys = (engine.unpinnedHostKeyRows?.() ?? []).map((entry) => ({
          alias: entry.alias,
          keyType: entry.keyType,
          fingerprint: entry.fingerprint
        }));
        const unconfirmedHosts = [];
        try {
          const listing = engine.store?.listing?.() ?? { rows: engine.store?.rows?.() ?? [] };
          for (const row of listing.rows ?? []) {
            const alias = typeof row?.alias === "string" ? row.alias : "";
            if (alias === "") continue;
            let known;
            try {
              known = engine.store.knownHostKey(alias);
            } catch {
              continue;
            }
            if (known === void 0) unconfirmedHosts.push(alias);
          }
        } catch {
        }
        const generations = [...engine.generations?.keys?.() ?? []].map((alias) => ({
          alias,
          generation: engine.generationOf(alias).generation,
          note: engine.describeGeneration(alias)
        }));
        let workspaces = [];
        try {
          const registry = ctx.get("workspaceRegistry");
          workspaces = (registry?.list?.() ?? []).map((entity) => ({ entity, path: workspaceEntityPath(entity, registry) })).filter((entry) => typeof entry.path === "string" && entry.path.startsWith("ssh://")).map(({ entity, path }) => ({
            id: String(entity.id ?? path),
            path,
            title: typeof entity.title === "string" ? entity.title : "",
            // The browser half greys a detached workspace's own sessions, and
            // a session row carries only its id — so the membership has to
            // travel with the reply. Without it the row for the workspace goes
            // grey while the sessions inside it stay fully live.
            sessionIds: Array.isArray(entity.sessionIds) ? entity.sessionIds.map(String) : []
          }));
        } catch {
        }
        const preferences = preferencesOfStore(engine);
        writeJson(res, 200, {
          mounted,
          // Detached workspaces: still registered, deliberately not served.
          // The panel derives "off" from this list alone, so a workspace can
          // never be shown as on while the fence says otherwise.
          disabled: router.listDisabled(),
          // Hosts switched off by the panel's power switch: not detached (their
          // records and sessions are intact) but unusable until switched back
          // on. The mark pass dims their rows and names the switch as the reason.
          disabledHosts: [...engine.disabledHosts ?? []],
          // Hosts whose host key is not confirmed yet (or was forgotten): the
          // marks pass and the panel workspace list dim their workspaces and
          // sessions rows as a hint — never a lock; confirming clears it.
          unconfirmedHosts,
          connections,
          reconnecting,
          // Connection intent + "what is dialing now" + last failures. All three
          // describe the same host from different angles and must ship together
          // so the panel can render the switch (intent), the "connecting" badge
          // (in flight), and the red "connection failed" dot (last failure).
          autoConnect,
          connecting,
          failures,
          unpinnedHostKeys,
          generations,
          workspaces,
          forwards: forwards.list(),
          // Remote listeners, kept apart for the same reason the tool keeps
          // them apart: direction is the first thing a reader needs.
          reverseForwards: reverseForwards?.list?.() ?? [],
          // The saved half. `forwards` above stays the live view the agent
          // tools already consume; the panel needs the join to label a button
          // by what exists rather than by what was requested.
          ...savedForwards === void 0 ? {} : { forwardRows: savedForwards.list(), forwardSettings: savedForwards.settings() },
          // Live passthrough settings from the same controller the save route
          // writes: `scheme` is in force now and `enabled` says whether
          // passthrough is on (controls grey out otherwise). `schemeRules`
          // lets the panel explain refusals from the server's tables;
          // `schemeWarning` reports an old saved value that is no longer legal.
          ...passthroughSettings === void 0 ? {} : {
            passthrough: {
              ...passthroughSettings.settings(),
              schemeRules: schemeRules(),
              schemeWarning: passthroughSettings.warning?.() ?? null
            }
          },
          // The browser panel's viewing preferences. Read through the store
          // accessor and normalized there, so a hand-edited bad value reaches
          // the panel as the default rather than as "neither mode". Absent when
          // the composition has no store, which the panel reads as the default.
          ...preferences === void 0 ? {} : { preferences },
          // Where the credential master key lives: `file` (historical default)
          // or `os` (system vault), with the backend and availability. Never the
          // key or ciphertext. Read through the store's cached probe so a poll
          // does not spawn a platform command every couple of seconds.
          vault: vaultStatusOf(engine),
          ...shells === void 0 ? {} : { shells: shells.list() },
          // Recent connection and watcher events for the panel's status view.
          // The Host has no console exporter, so this is the only history a
          // user can actually reach (see lib/diagnostics.js).
          events: engine.diagnostics?.list(20) ?? [],
          // Current verdict per upstream workaround. Kept beside `events` for
          // the same reason: this is the channel that reaches a human, and
          // "one of our patches is obsolete, delete it" (probe: 'fixed') plus
          // "I could not judge the Host" (probe: 'unprobeable') both have to be
          // visible without reading a source file.
          upstreamWorkarounds: engine.upstreamWorkarounds ?? [],
          // The other half of that question: did OUR takeovers land? A seam that
          // failed to install is a documented feature silently gone, and the
          // panel needs it beside the workaround verdicts rather than in a log
          // nothing reads.
          seams: engine.seams ?? [],
          // Remote skill discovery. Absent when this composition has no `skills`
          // registry at all, which the panel must not render as "turned off".
          ...remoteSkills === void 0 ? {} : { remoteSkills: remoteSkills.describe() },
          // The session-ownership compensation, so a re-enable can be read
          // from the same reply the panel already polls. Absent means "not
          // measured yet" and is deliberately not the same as a zero.
          ...engine.ownership === void 0 ? {} : { ownership: ownershipSnapshotCopy(engine.ownership) },
          // How old each section is, and where it came from. Without this the
          // reply mixes facts of three different ages and renders them alike:
          // the connection list is read now, the capability rows are a cache
          // that may predate a tool being installed, and the event ring is
          // history by definition. "It says connected but the tree is empty" is
          // what an unlabelled mix produces.
          //
          // The probe's label describes the OLDEST cached row, not the newest:
          // a section is only as fresh as its stalest fact.
          provenance: statusProvenance({
            now: Date.now(),
            probe: oldestProbe(engine)
          }).sections,
          // What each probed host can do, one row per tool. Derived from the
          // cache rather than probing: the panel polls this route, and a status
          // request that dialled every host would make "how are things?" itself
          // network activity. A host appears here only after something else
          // probed it (a mount, or the self-check button).
          selfCheck: [...engine.capabilities?.keys?.() ?? []].map((alias) => {
            const report = selfCheck(engine.capabilities.get(alias), engine.environmentOf(alias));
            return {
              alias,
              missing: report.missing,
              rows: report.rows,
              findings: report.findings
            };
          }),
          // Recent remote commands. Only the failing ones are worth a panel
          // section, but the whole record travels so the panel can decide — and
          // so a future surface does not need a second route.
          commands: (engine.audit?.list?.(50) ?? []).map(publicAuditRow),
          storePath: realFilePathOf(engine.store?.entryStore?.path ?? null),
          features: SERVER_FEATURES,
          // What the audit tab needs to describe itself without a second request:
          // how many rows are kept, this writer's sequence, active log file and
          // disk usage. The merged row total and rows come from `ROUTES.audit`.
          audit: {
            retention: engine.audit?.capacity ?? 200,
            sequence: engine.audit?.sequence ?? 0,
            diskBytes: Number.isInteger(engine.commandLog?.diskBytes) ? engine.commandLog.diskBytes : AUDIT_DISK_BYTES_DEFAULT,
            diskUsage: typeof engine.commandLog?.diskUsage === "function" ? engine.commandLog.diskUsage() : null,
            file: realFilePathOf(engine.commandLog?.file ?? null)
          },
          // The verdict behind the panel's status dot, derived from the same
          // fields `/support-bundle` prints. Computed HERE rather than in the
          // browser so the dot and the pasted report cannot disagree: one
          // implementation, two renderings. `findings` carries the alias as a
          // separate field (the report masks it, the panel shows it).
          //
          // `notes` travels beside it and does NOT count: the self-check is
          // advisory (a missing optional tool is not a malfunction), and
          // folding it into `findings` turned the dot red on healthy machines.
          diagnosis: (() => {
            const report = diagnose(diagnosisInput());
            return { version: DIAGNOSIS_VERSION, state: report.state, error: report.error, warn: report.warn, unknown: report.unknown, findings: report.findings, notes: report.notes };
          })(),
          // The startup read-only self-check of the node:fs/node:path bridge the
          // Host's workspace environments depend on. `skip` carries its reason:
          // "not probed" must never be read as "healthy".
          environmentBridge: engine.environmentBridge ?? { verify: "skip", reason: "not probed yet" }
        });
      }
    },
    // ---- remote self-check for one host
    //
    // Reads and formats; never probes on demand. A GET that silently opened an
    // SSH connection would be a request the browser can issue from a link, and
    // "loading a page dials a server" is the exact behaviour `probe-smoke`
    // exists to prevent. So this serves the CACHED probe (running it once if
    // the host was never probed, which is what the mount path does too) and
    // says plainly when there is nothing to report yet.
    {
      kind: "exact",
      path: ROUTES.selfCheck,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const alias = (queryParam(url, "alias") ?? "").trim();
        if (alias === "") {
          writeJson(res, 400, { error: "alias is required" });
          return;
        }
        try {
          const tools = await engine.probeCapabilities(alias);
          const environment = engine.environmentOf(alias);
          const report = selfCheck(tools, environment);
          writeJson(res, 200, {
            alias,
            tools,
            environment: environment ?? {},
            rows: report.rows,
            findings: report.findings,
            missing: report.missing,
            // The same text the status tool prints, so a user who pastes one
            // and a user who reads the other are looking at one wording.
            text: renderSelfCheck(report)
          });
        } catch (error) {
          writeJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- diagnostic report
    //
    // Assembles what the other surfaces already know into one redacted paste.
    // Every field is read from an existing source (the host listing, the audit
    // ring, the diagnostics ring, the probe cache) rather than collected here,
    // so the report cannot report something the panel would contradict.
    {
      kind: "exact",
      path: ROUTES.supportBundle,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const text = buildSupportBundle(diagnosisInput());
        try {
          res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
          res.end(text);
        } catch {
        }
      }
    },
    // ---- mount
    {
      kind: "exact",
      path: ROUTES.mount,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        const remotePath = typeof body?.remotePath === "string" ? body.remotePath.trim() : "";
        const title = typeof body?.title === "string" ? body.title.trim() : "";
        const register = body?.register !== false;
        const leaseRequested = register === false && body?.leaseToken !== void 0;
        if (alias === "" || remotePath === "" || !remotePath.startsWith("/")) {
          writeJson(res, 400, { error: "alias and an absolute remotePath are required" });
          return;
        }
        if (leaseRequested && (typeof body.leaseToken !== "string" || !LEASE_TOKEN_RE.test(body.leaseToken))) {
          writeJson(res, 400, { error: "invalid leaseToken" });
          return;
        }
        try {
          await engine.withSftp(alias, async (sftp) => {
            const stats = await withSftpTimeout(sftp, "stat", remotePath, (done) => sftp.stat(remotePath, done));
            if (!stats.isDirectory()) throw new Error(`not a directory: ${remotePath}`);
          });
          const workspacePath = router.addRoot(alias, remotePath);
          if (leaseRequested) recordExtraDirLease(workspacePath, body.leaseToken);
          let capabilities;
          try {
            const probed = await engine.probeCapabilities(alias);
            if (probed.rg !== void 0 || probed.git !== void 0 || probed.inotifywait !== void 0) capabilities = probed;
          } catch {
          }
          let registered = false;
          let workspaceId;
          if (register) {
            try {
              const registry = ctx.get("workspaceRegistry");
              const existing = registry.list().find((entity) => workspaceEntityPath(entity, registry) === workspacePath);
              if (existing !== void 0) {
                workspaceId = String(existing.id ?? workspacePath);
                registered = true;
              } else if (typeof registry.createCanonical === "function") {
                const entity = await registry.createCanonical(workspacePath, title || remotePath.split("/").pop());
                workspaceId = String(entity.id ?? workspaceEntityPath(entity, registry) ?? workspacePath);
                registered = true;
              }
            } catch (regError) {
              return writeJson(res, 200, {
                ok: true,
                workspacePath,
                registered: false,
                error: `mounted but not registered: ${regError instanceof Error ? regError.message : String(regError)}`
              });
            }
          }
          writeJson(res, 200, {
            ok: true,
            workspacePath,
            registered,
            ...workspaceId !== void 0 ? { workspaceId } : {},
            ...capabilities !== void 0 ? { capabilities } : {}
          });
        } catch (error) {
          writeJson(res, 400, { error: error instanceof Error ? error.message : String(error), ...hostKeyMismatchFields(error), ...hostKeyUnpinnedFields(error) });
        }
      }
    },
    // ---- extra directory lease reconcile
    //
    // Idempotent and stateless from the caller's side: the dialog fires it when
    // it closes, before opening the directory picker, on page unload, and the
    // periodic sweep reuses the same pass. It only ever drops roots a lease
    // named and no environment commits to — never a registered main root, never
    // a root mounted without a lease — and it reclaims them with
    // `router.removeRoot`, never with detach.
    {
      kind: "exact",
      path: ROUTES.extraDirLeasesReconcile,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        try {
          const registry = ctx.get("workspaceRegistry");
          const release = Array.isArray(body?.release) ? body.release.filter((token) => typeof token === "string" && token !== "") : void 0;
          const result = await reconcileExtraDirLeases({
            router,
            registry,
            disabledHosts: engine?.disabledHosts,
            ...release === void 0 ? {} : { release }
          });
          writeJson(res, 200, { ok: true, ...result });
        } catch (error) {
          writeJson(res, 500, { ok: false, error: errorMessageOf(error) });
        }
      }
    },
    // ---- unmount (detach / deregister)
    //
    //   detach      disable + archive sessions; the workspace record survives
    //               so the row stays visible (greyed) and can be re-enabled.
    //               Sessions disappear from grouping surfaces, files are
    //               untouched, and unarchiving restores each position. The
    //               DEFAULT: the only reversible mode.
    //   deregister  detach, then delete the workspace record, so the row goes
    //               from the sidebar AND this panel. Sessions are archived,
    //               never deleted.
    //
    // `forget` is an alias of `deregister`: both remove the record.
    {
      kind: "exact",
      path: ROUTES.unmount,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const workspacePath = unfoldRemoteSpelling(
          typeof body?.workspacePath === "string" ? body.workspacePath.trim() : ""
        );
        if (workspacePath === "") {
          writeJson(res, 400, { error: "workspacePath is required" });
          return;
        }
        const mode = normalizeUnmountMode(body);
        const archiveSessions = typeof body?.archiveSessions === "boolean" ? body.archiveSessions : mode !== "detach";
        try {
          const wasMounted = router.disableRoot(workspacePath);
          engine.store.entryStore.disableWorkspace(workspacePath);
          const registry = ctx.get("workspaceRegistry");
          const entity = registry?.list?.().find((candidate) => workspaceEntityPath(candidate, registry) === workspacePath);
          const archived = archiveSessions ? await archiveWorkspaceSessions(registry, entity) : { ok: [], failed: [] };
          let deregistered = false;
          if (mode !== "detach") {
            if (entity !== void 0 && typeof registry?.delete === "function") {
              await registry.delete(entity.id);
              deregistered = true;
            }
            router.enableRoot(workspacePath);
            engine.store.entryStore.enableWorkspace(workspacePath);
          }
          writeJson(res, 200, {
            ok: true,
            mode,
            wasMounted,
            deregistered,
            archived: archived.ok,
            // A session that could not be archived is reported, never silently
            // skipped: it stays visible in the UI and the user should know.
            ...archived.failed.length === 0 ? {} : { archiveFailed: archived.failed }
          });
        } catch (error) {
          writeJson(res, 400, {
            error: error instanceof Error ? error.message : String(error),
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    },
    // ---- enable (re-mount a detached workspace)
    {
      kind: "exact",
      path: ROUTES.enable,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const workspacePath = unfoldRemoteSpelling(
          typeof body?.workspacePath === "string" ? body.workspacePath.trim() : ""
        );
        if (workspacePath === "") {
          writeJson(res, 400, { error: "workspacePath is required" });
          return;
        }
        const parts = parseRemotePath(workspacePath);
        if (parts === void 0) {
          writeJson(res, 400, { error: `not a remote workspace path: ${JSON.stringify(workspacePath)}` });
          return;
        }
        const unarchiveSessions = body?.unarchiveSessions !== false;
        try {
          await engine.withSftp(parts.alias, async (sftp) => {
            const stats = await withSftpTimeout(sftp, "stat", parts.remotePath, (done) => sftp.stat(parts.remotePath, done));
            if (!stats.isDirectory()) throw new Error(`not a directory on ${parts.alias}: ${parts.remotePath}`);
          });
          const mounted = router.addRoot(parts.alias, parts.remotePath);
          engine.store.entryStore.enableWorkspace(workspacePath);
          const registry = ctx.get("workspaceRegistry");
          const entity = registry?.list?.().find((candidate) => workspaceEntityPath(candidate, registry) === workspacePath);
          const registered = entity !== void 0;
          syncEnvironmentRoots({ router, registry, disabledHosts: engine?.disabledHosts });
          const unarchived = unarchiveSessions && entity !== void 0 ? await unarchiveWorkspaceSessions(registry, entity) : { ok: [], failed: [] };
          writeJson(res, 200, {
            ok: true,
            workspacePath: mounted,
            registered,
            unarchived: unarchived.ok,
            ...unarchived.failed.length === 0 ? {} : { unarchiveFailed: unarchived.failed }
          });
        } catch (error) {
          writeJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- viewing preferences (where a clicked file opens, composer hiding)
    {
      kind: "exact",
      path: ROUTES.preferences,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const store = engine?.store?.entryStore;
        if (typeof store?.setPreferences !== "function") {
          writeJson(res, 500, { error: "viewing preferences are unavailable" });
          return;
        }
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const verdict = preferencesPatchOf(body);
        if (verdict.ok !== true) {
          writeJson(res, 400, { error: verdict.error });
          return;
        }
        try {
          const preferences = store.setPreferences(verdict.patch);
          writeJson(res, 200, { ok: true, preferences });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- the command audit, read whole
    //
    // GET rather than "the last fifty on /status" for one reason: the audit tab
    // is the surface that asks "what ran here", and a poll that ships a couple of
    // hundred rows every few seconds would make every idle panel pay for it.
    {
      kind: "exact",
      path: ROUTES.audit,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const rawLimit = queryParam(url, "limit");
        const parsed = rawLimit === void 0 ? void 0 : Number.parseInt(rawLimit, 10);
        const retention = engine.audit?.capacity ?? 200;
        const limit = Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, retention) : void 0;
        const sessionId = (queryParam(url, "session") ?? "").trim();
        const audit = engine.audit;
        const commandLog = engine.commandLog;
        if (commandLog !== void 0 && typeof commandLog.readRows === "function") {
          const result = commandLog.readRows({
            limit,
            sessionId: sessionId === "" ? void 0 : sessionId,
            retention
          });
          writeJson(res, 200, {
            entries: result.entries.map(publicAuditRow),
            total: result.total,
            retention,
            sequence: audit?.sequence ?? 0,
            diskBytes: Number.isInteger(commandLog.diskBytes) ? commandLog.diskBytes : AUDIT_DISK_BYTES_DEFAULT,
            ...result.diskError === void 0 ? {} : { diskError: result.diskError },
            ...sessionId === "" ? {} : { sessionId }
          });
          return;
        }
        if (audit === void 0 || typeof audit.list !== "function") {
          writeJson(res, 200, { entries: [], total: 0, retention: 200, sequence: 0, diskBytes: AUDIT_DISK_BYTES_DEFAULT });
          return;
        }
        const all = sessionId === "" ? audit.list() : audit.listForSession(sessionId);
        const entries = limit === void 0 ? all : all.slice(-limit);
        writeJson(res, 200, {
          entries: entries.map(publicAuditRow),
          total: all.length,
          retention: audit.capacity,
          sequence: audit.sequence,
          diskBytes: AUDIT_DISK_BYTES_DEFAULT,
          ...sessionId === "" ? {} : { sessionId }
        });
      }
    },
    // ---- how many commands to keep
    {
      kind: "exact",
      path: ROUTES.auditSettings,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const store = engine?.store?.entryStore;
        const audit = engine.audit;
        if (typeof store?.setAudit !== "function" || audit === void 0 || typeof audit.setCapacity !== "function") {
          writeJson(res, 500, { error: "the command audit is unavailable" });
          return;
        }
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const verdict = auditSettingsPatchOf(body);
        if (verdict.ok !== true) {
          writeJson(res, 400, { error: verdict.error });
          return;
        }
        try {
          const stored = store.setAudit(verdict.patch);
          const retention = audit.setCapacity(Number.isInteger(stored?.retention) ? stored.retention : verdict.patch.retention ?? audit.capacity);
          const diskBytes = Number.isInteger(stored?.diskBytes) ? stored.diskBytes : Number.isInteger(verdict.patch.diskBytes) ? verdict.patch.diskBytes : engine.commandLog?.diskBytes ?? AUDIT_DISK_BYTES_DEFAULT;
          engine.commandLog?.configure?.({ retention, diskBytes });
          const total = typeof engine.commandLog?.readRows === "function" ? engine.commandLog.readRows({ retention }).total : audit.list().length;
          writeJson(res, 200, { ok: true, retention, diskBytes, sequence: audit.sequence, total });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  ];
}
export {
  EXTRA_DIR_LEASE_TTL_MS,
  LEASE_TOKEN_RE,
  makeWorkspaceDomainLeaseReconciler,
  reconcileExtraDirLeases,
  recordExtraDirLease,
  resetExtraDirLeasesForTest,
  sweepExpiredExtraDirLeases,
  syncEnvironmentRoots,
  workspaceRoutes
};
