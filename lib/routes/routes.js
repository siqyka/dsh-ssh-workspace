import os from "node:os";
import { ownershipSnapshotCopy } from "../surface/ownership.js";
import { parseRemotePath } from "../core/protocol.js";
import { publicAuditRow } from "../engine/command-log.js";
import { shellQuote } from "../core/shared.js";
import { schemeRules } from "../fs/passthrough.js";
import { statusProvenance } from "../surface/status.js";
import { readGitHistory } from "../engine/git-history.js";
import {
  abortOnClientGone,
  codedError,
  makeGuards,
  queryParam,
  readJsonBody,
  statusForActionError,
  statusForDownloadError,
  trimmedParam,
  writeJson
} from "./kit.js";
import { hostRoutes } from "./hosts.js";
import { entryRoutes } from "./entries.js";
import { textRoutes } from "./text.js";
import { transferRoutes } from "./transfers.js";
import { viewRoutes } from "./view.js";
import { workspaceRoutes } from "./workspaces.js";
import { forwardRoutes } from "./forwards.js";
import { vaultRoutes } from "./vault.js";
import { probeLocalPort } from "../forward/forward.js";
import { DEFAULT_MAX_BYTES, archiveNameOf, downloadTree, downloadTreeAsArchive, fenceUploadTarget, oversizeMessage, remoteParentOf, sftpUnlink, stagingNameOf, transferFile, uploadTree } from "../transfer/transfer.js";
import {
  compareDigests,
  decideConflict,
  findRemoteHasher,
  hashRemoteFile,
  normalizeConflictPolicy,
  parseResumeRecord,
  planResume,
  resumeRecord,
  resumeSidecarName
} from "../transfer/transfer-rules.js";
import { renderSelfCheck, selfCheck } from "../report/capabilities.js";
import { buildSupportBundle, diagnose, DIAGNOSIS_VERSION } from "../report/report.js";
import { readFileSync } from "node:fs";
import { lstat, mkdir, realpath, rename, rm, stat, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, join, resolve as resolveLocal } from "node:path";
import { formatRemotePath, isRemotePath, normalizeRemotePath, remoteDirname, remoteBasename } from "../core/protocol.js";
import { isWithinLocalRoot, mutationNameRefusal, renameTargetPath, rootMutationRefusal } from "../transfer/transfer-rules.js";
import { sessionPolicyOf, writeModeRefusal } from "../core/mode-gate.js";
import {
  assertWithinRemoteRoots,
  isWithinRemoteRoots,
  sftpCloseHandle,
  sftpLstatOrNull,
  sftpMkdirp,
  sftpMkdirStrict,
  sftpOpenHandle,
  sftpPublishRename,
  sftpReaddir,
  sftpReadHandle,
  sftpRealpathStrict,
  sftpRenameStrict,
  sftpStatOrNull,
  sftpWriteHandle,
  writeFenceRoots
} from "../fs/remote-fs.js";
const SERVER_FEATURES = ["audit", "byte-range", "html-rewrite", "local-bytes", "sniff"];
const ROUTES = {
  hosts: "/api/dsh-ssh-workspace/hosts",
  hostSave: "/api/dsh-ssh-workspace/hosts/save",
  hostDelete: "/api/dsh-ssh-workspace/hosts/delete",
  hostForgetKey: "/api/dsh-ssh-workspace/hosts/forget-key",
  hostTrustKey: "/api/dsh-ssh-workspace/hosts/trust-key",
  hostDisconnect: "/api/dsh-ssh-workspace/hosts/disconnect",
  hostReconnect: "/api/dsh-ssh-workspace/hosts/reconnect",
  hostIntent: "/api/dsh-ssh-workspace/hosts/intent",
  hostToggle: "/api/dsh-ssh-workspace/hosts/toggle",
  test: "/api/dsh-ssh-workspace/test",
  ls: "/api/dsh-ssh-workspace/ls",
  localBrowse: "/api/dsh-ssh-workspace/local-browse",
  gitHistory: "/api/dsh-ssh-workspace/git-history",
  gitStatus: "/api/dsh-ssh-workspace/git-status",
  status: "/api/dsh-ssh-workspace/status",
  mount: "/api/dsh-ssh-workspace/mount",
  unmount: "/api/dsh-ssh-workspace/unmount",
  // Reclaim extra (unregistered) directory roots nobody holds or saved into an
  // environment anymore. Idempotent, POST because it can drop a served root.
  extraDirLeasesReconcile: "/api/dsh-ssh-workspace/extra-dir-leases/reconcile",
  enable: "/api/dsh-ssh-workspace/enable",
  forward: "/api/dsh-ssh-workspace/forward",
  unforward: "/api/dsh-ssh-workspace/unforward",
  forwardSave: "/api/dsh-ssh-workspace/forward/save",
  forwardToggle: "/api/dsh-ssh-workspace/forward/toggle",
  forwardDelete: "/api/dsh-ssh-workspace/forward/delete",
  forwardRemember: "/api/dsh-ssh-workspace/forward/remember",
  forwardProbe: "/api/dsh-ssh-workspace/forward/probe",
  forwardSettings: "/api/dsh-ssh-workspace/forward/settings",
  transfer: "/api/dsh-ssh-workspace/transfer",
  download: "/api/dsh-ssh-workspace/download",
  upload: "/api/dsh-ssh-workspace/upload",
  // A second door for the same bytes, because the desktop shell's document
  // scheme cannot carry a request BODY that is a Blob: `fetch` from a
  // `dsh-app://` page with `body: file` fails in the network service with
  // `net::ERR_UNEXPECTED` before any handler runs, so the raw route above is
  // unreachable from the packaged app. Plain JSON bodies are what every other
  // panel action already uses, so the file travels in base64 chunks through
  // that proven transport instead.
  uploadChunk: "/api/dsh-ssh-workspace/upload-chunk",
  // Which of the names a batch is about to write are already taken at its
  // destination — remotely for an upload (one readdir answers every name),
  // locally for a download into a chosen folder. Read-only, and only consulted
  // when the stored transfer policy is "ask": the dialog that policy opens is
  // only honest if it can name the actual collisions, and a probe answered by
  // the same engine that will do the write cannot disagree with it about what
  // exists. Kept apart from `transfer` because that route MOVES bytes; this one
  // answers a question about them.
  transferProbe: "/api/dsh-ssh-workspace/transfer-probe",
  // Rename (old path + new name) and delete (path) — one pair of routes for
  // BOTH halves of the filesystem seam. The spelling of `path` decides the
  // branch: `ssh://` means SFTP, an absolute local path means `node:fs`.
  rename: "/api/dsh-ssh-workspace/rename",
  deleteEntry: "/api/dsh-ssh-workspace/delete",
  // Create one directory below an existing parent (parent path + name). Like
  // rename/delete, the spelling of `path` decides the branch: `ssh://` means
  // SFTP, an absolute local path means the session's own workspace root.
  mkdir: "/api/dsh-ssh-workspace/mkdir",
  // Create one empty FILE below an existing parent. Same shape as `mkdir`:
  // `path` is the parent, `name` is exactly one path segment, and the spelling
  // of `path` decides the branch. Deliberately NOT folded into `write-text`:
  // that route's contract is "replace the content these tokens describe", and a
  // file that does not exist yet has no tokens to compare — letting it write
  // anyway would open the back door the overwrite check exists to close.
  createFile: "/api/dsh-ssh-workspace/create-file",
  // Read-only, for the UI to DISABLE rename/delete before the click rather
  // than after the refusal. It answers the mode for a session/root and never
  // mutates anything.
  mutationPolicy: "/api/dsh-ssh-workspace/mutation-policy",
  // Reading and writing one text file from the preview's editor. Three routes
  // because the panel had no way to read file CONTENT at all: the preview reads
  // through the Host's `ctx.fs`, which is not an HTTP door. `path` decides the
  // branch exactly as rename/delete do — `ssh://` means SFTP, an absolute local
  // path means `node:fs` — so the panel's `absolutePath` works unchanged in
  // both worlds.
  readText: "/api/dsh-ssh-workspace/read-text",
  writeText: "/api/dsh-ssh-workspace/write-text",
  editText: "/api/dsh-ssh-workspace/edit-text",
  // A whole remote directory as ONE tar file. Separate from `download` because
  // the answer differs in a way the client must be able to tell apart: a
  // directory is streamed as an archive rather than refused, and the archive's
  // name comes from the directory, not from a file inside it.
  downloadTree: "/api/dsh-ssh-workspace/download-tree",
  // The diagnostic report is a GET on purpose: it reads and formats, it never
  // mutates, so a link the user can open in a browser is the natural shape —
  // and a GET cannot be forged from a cross-site form the way a POST can.
  supportBundle: "/api/dsh-ssh-workspace/support-bundle",
  // The remote self-check for one host. A GET for the same reason, plus it is
  // the one surface a user may want to open directly to read the report.
  selfCheck: "/api/dsh-ssh-workspace/self-check",
  // The two local-passthrough settings (`scheme`, `remoteMissFallback`). Kept
  // apart from the forward settings: they answer different questions, and the
  // panel writes them from a different section.
  passthroughSettings: "/api/dsh-ssh-workspace/passthrough/settings",
  // The browser panel's viewing preferences (`fileView`, `showFiles`,
  // `hideComposer`). One GET rides on `/status`; this route is the write half.
  // Kept a POST for the same reason every other preference is: a GET must not
  // mutate the store.
  preferences: "/api/dsh-ssh-workspace/preferences",
  // The command audit, read whole. Deliberately NOT folded into `/status`: that
  // route is polled every couple of seconds and answers "how are things", while
  // the audit tab wants every retained row at once. One GET the tab calls when
  // it opens keeps the poll small and the tab complete.
  audit: "/api/dsh-ssh-workspace/audit",
  // How many commands are kept. A POST beside the audit, for the same reason as
  // every other preference: a GET must not mutate the store.
  auditSettings: "/api/dsh-ssh-workspace/audit/settings",
  // The credential vault: GET reports where the master key lives (never the
  // key), POST `{ action: 'enable' | 'disable' }` moves it between the key file
  // and the OS vault. One path for both verbs because they are one resource.
  vault: "/api/dsh-ssh-workspace/vault",
  // One HTML document, with its relative references rewritten to the download
  // route, so an iframe can paint it without a path-shaped endpoint.
  html: "/api/dsh-ssh-workspace/html"
};
let pluginVersionCache;
function pluginVersion() {
  if (pluginVersionCache === void 0) {
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      pluginVersionCache = JSON.parse(readFileSync(join(here, "..", "..", "package.json"), "utf8")).version ?? "unknown";
    } catch {
      pluginVersionCache = "unknown";
    }
  }
  return pluginVersionCache;
}
function hostVersion(ctx) {
  try {
    const meta = ctx?.get?.("runtimeMeta") ?? ctx?.get?.("version");
    if (typeof meta === "string" && meta !== "") return meta;
    if (typeof meta?.version === "string" && meta.version !== "") return meta.version;
  } catch {
  }
  return "unknown";
}
const UNMOUNT_MODES = /* @__PURE__ */ new Set(["detach", "deregister", "forget"]);
function normalizeUnmountMode(body) {
  const requested = typeof body?.mode === "string" ? body.mode.trim() : "";
  if (requested === "detach") return "detach";
  if (UNMOUNT_MODES.has(requested)) return "deregister";
  return body?.deregister === true ? "deregister" : "detach";
}
async function archiveWorkspaceSessions(registry, entity) {
  const ok = [];
  const failed = [];
  if (entity === void 0 || typeof registry?.archiveSession !== "function") return { ok, failed };
  for (const sessionId of entity.sessionIds ?? []) {
    try {
      await registry.archiveSession(sessionId);
      ok.push(sessionId);
    } catch (error) {
      failed.push({ sessionId, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ok, failed };
}
async function unarchiveWorkspaceSessions(registry, entity) {
  const ok = [];
  const failed = [];
  if (entity === void 0 || typeof registry?.unarchiveSession !== "function") return { ok, failed };
  for (const sessionId of entity.sessionIds ?? []) {
    try {
      await registry.unarchiveSession(sessionId);
      ok.push(sessionId);
    } catch (error) {
      failed.push({ sessionId, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ok, failed };
}
function makeRoutes(deps) {
  const { engine, router, forwards, reverseForwards, savedForwards, passthroughSettings, shells, remoteSkills, ctx, disabler } = deps;
  const noteWrite = deps.noteWrite ?? ((alias, remotePath) => {
    try {
      remoteSkills?.noteWrite?.(alias, remotePath);
    } catch {
    }
  });
  const accessPolicy = {
    allowLan: deps.allowLan === true,
    allowedHosts: (Array.isArray(deps.allowedHosts) ? deps.allowedHosts : []).filter((entry) => typeof entry === "string" && entry.trim() !== "").map((entry) => entry.trim().toLowerCase())
  };
  const { guard, guardRaw, refuseUnlessAllowed } = makeGuards(accessPolicy);
  const UPLOAD_REQUEST_TIMEOUT_MS = 2 * 60 * 60 * 1e3;
  const httpServerOf = (res) => {
    const candidates = [];
    try {
      candidates.push(res?.socket?.server);
    } catch {
    }
    try {
      const service = ctx?.get?.("webServer");
      if (service !== null && service !== void 0 && typeof service === "object") {
        for (const field of ["server", "httpServer", "nodeServer", "_server", "listener"]) candidates.push(service[field]);
      }
    } catch {
    }
    for (const candidate of candidates) {
      if (candidate !== null && candidate !== void 0 && typeof candidate === "object" && typeof candidate.setTimeout === "function" && "requestTimeout" in candidate) return candidate;
    }
    return void 0;
  };
  const uploadWindows = { open: 0, saved: void 0, server: void 0 };
  const openUploadWindow = (res) => {
    if (uploadWindows.open > 0) {
      uploadWindows.open += 1;
      return once(closeUploadWindow);
    }
    const server = httpServerOf(res);
    if (server === void 0) return () => {
    };
    const current = server.requestTimeout;
    if (typeof current !== "number" || current === 0 || current >= UPLOAD_REQUEST_TIMEOUT_MS) return () => {
    };
    uploadWindows.saved = current;
    uploadWindows.server = server;
    uploadWindows.open = 1;
    try {
      server.requestTimeout = UPLOAD_REQUEST_TIMEOUT_MS;
    } catch {
    }
    return once(closeUploadWindow);
  };
  function once(release) {
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      release();
    };
  }
  function closeUploadWindow() {
    if (uploadWindows.open > 0) uploadWindows.open -= 1;
    if (uploadWindows.open > 0) return;
    const restore = uploadWindows.saved;
    const target = uploadWindows.server;
    uploadWindows.saved = void 0;
    uploadWindows.server = void 0;
    if (restore === void 0 || target === void 0) return;
    try {
      target.requestTimeout = restore;
    } catch {
    }
  }
  const diagnosisInput = () => {
    let listing;
    try {
      listing = engine.store?.listing?.() ?? { rows: engine.store?.rows?.() ?? [], skipped: [] };
    } catch {
      listing = { rows: [], skipped: [] };
    }
    const probed = [];
    try {
      for (const alias of /* @__PURE__ */ new Set([
        ...engine.pool?.keys?.() ?? [],
        ...engine.capabilities?.keys?.() ?? [],
        ...router.listRoots().map((path) => parseRemotePath(path)?.alias).filter(Boolean)
      ])) {
        const tools = engine.capabilities?.get?.(alias);
        if (tools === void 0) continue;
        probed.push({ alias, tools, environment: engine.environmentOf?.(alias) ?? {} });
      }
    } catch {
    }
    return {
      generatedAt: Date.now(),
      pluginVersion: pluginVersion(),
      hostVersion: hostVersion(ctx),
      nodeVersion: process.version,
      platform: `${process.platform}-${process.arch}`,
      upstreamWorkarounds: engine.upstreamWorkarounds ?? [],
      seams: engine.seams ?? [],
      // In-memory snapshot of the last session-ownership re-claim. Read here
      // rather than recomputed: this runs on every status poll, and listing
      // persisted sessions to answer "how are things?" would be disk traffic
      // disguised as a read.
      ...engine.ownership === void 0 ? {} : { ownership: ownershipSnapshotCopy(engine.ownership) },
      events: engine.diagnostics?.list(20) ?? [],
      hosts: listing.rows ?? [],
      hostsSkipped: listing.skipped ?? [],
      ...listing.storeError === void 0 ? {} : { storeError: listing.storeError },
      dependencyFailures: engine.dependencyFailures ?? [],
      mounted: router.listRoots(),
      disabled: router.listDisabled(),
      connections: [...engine.pool?.entries?.() ?? []].map(([alias, record]) => ({
        alias,
        state: record.broken ? "broken" : "connected",
        inFlight: record.inFlight,
        generation: record.generation ?? 0
      })),
      // Hosts the user switched off. The client uses this to grey the sessions
      // and workspaces that belong to them; the gate itself lives in the engine
      // and refuses operations whether or not a client reads this.
      disabledHosts: [...engine.disabledHosts ?? []],
      reconnecting: engine.reconnector?.list?.() ?? [],
      forwards: forwards.list(),
      ...savedForwards === void 0 ? {} : { forwardRows: savedForwards.list() },
      capabilities: probed,
      commands: (engine.audit?.list?.(50) ?? []).map(publicAuditRow),
      operations: engine.operations?.list?.(20) ?? [],
      unpinnedHostKeys: (engine.unpinnedHostKeyRows?.() ?? []).map((entry) => ({
        alias: entry.alias,
        keyType: entry.keyType,
        fingerprint: entry.fingerprint
      }))
    };
  };
  return [
    // ---- hosts (store, pool, host key)
    ...hostRoutes({ engine, forwards, savedForwards, guard, disabler }),
    // ---- mount status, self-check, support bundle, mount / unmount / enable
    ...workspaceRoutes({ engine, router, forwards, reverseForwards, savedForwards, passthroughSettings, shells, remoteSkills, ctx, guard, diagnosisInput, normalizeUnmountMode, archiveWorkspaceSessions, unarchiveWorkspaceSessions }),
    // ---- open port forward, saved mappings, passthrough settings
    ...forwardRoutes({ forwards, reverseForwards, savedForwards, passthroughSettings, guard }),
    // ---- move a file between this machine and a host
    ...transferRoutes({ engine, router, guard, guardRaw, openUploadWindow, ctx, noteWrite }),
    // ---- credential vault state and migration actions
    ...vaultRoutes({ engine, guard }),
    // ---- one HTML document for the preview iframe (relative refs rewritten)
    ...viewRoutes({ engine, router, guard, ctx }),
    // ---- remote directory listing, git history, rename / delete / mkdir
    ...entryRoutes({ engine, router, ctx, guard, noteWrite }),
    // ---- read / write / edit one text file (both halves of the seam)
    ...textRoutes({ engine, router, ctx, guard, noteWrite })
  ];
}
export {
  ROUTES,
  SERVER_FEATURES,
  makeRoutes
};
