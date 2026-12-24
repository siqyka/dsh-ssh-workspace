import { KINDS } from "../core/diagnostics.js";
import { formatRemotePath, isRemotePath, parseRemotePath, unfoldRemoteSpelling, workspaceEntityPath } from "../core/protocol.js";
const MAX_REASON = 160;
function canonicalSpelling(path) {
  if (typeof path !== "string") return "";
  if (!isRemotePath(path)) return path;
  const spelling = unfoldRemoteSpelling(path);
  try {
    const parts = parseRemotePath(spelling);
    if (parts !== void 0) return formatRemotePath(parts.alias, parts.remotePath);
  } catch {
  }
  return spelling;
}
function isChildSessionHeader(header) {
  if (header === null || typeof header !== "object") return false;
  return header.origin === "subagent" || header.subagent !== void 0;
}
function reclaimCandidates(path, headers, known = []) {
  const target = canonicalSpelling(path);
  if (target === "") return [];
  const taken = new Set([...known].map(String));
  const rows = [];
  for (const header of Array.isArray(headers) ? headers : []) {
    if (header === null || typeof header !== "object") continue;
    const id = typeof header.id === "string" ? header.id : "";
    if (id === "" || taken.has(id)) continue;
    if (isChildSessionHeader(header)) continue;
    if (canonicalSpelling(header.cwd) !== target) continue;
    const createdAt = Number(header.createdAt);
    rows.push({ id, createdAt: Number.isFinite(createdAt) ? createdAt : 0 });
  }
  rows.sort((left, right) => right.createdAt - left.createdAt);
  return rows.map((row) => row.id);
}
function failureReason(error, path = "") {
  let text = error instanceof Error ? typeof error.code === "string" && error.code !== "" ? `${error.code}: ${error.message}` : error.message : String(error);
  text = text.replace(/\s+/gu, " ").trim();
  const parts = typeof path === "string" ? wordsToRedact(path) : [];
  for (const word of parts) {
    if (word === "") continue;
    text = text.split(word).join("<workspace>");
  }
  text = text.replace(/ssh:\/\/\S+/gu, "<workspace>");
  if (text === "") text = "the Host refused without a message";
  return text.length > MAX_REASON ? `${text.slice(0, MAX_REASON - 1)}…` : text;
}
function wordsToRedact(path) {
  const words = [path];
  try {
    const parts = parseRemotePath(path);
    if (parts !== void 0) {
      words.push(parts.remotePath);
      if (parts.alias.length >= 3) words.push(parts.alias);
    }
  } catch {
  }
  return words.filter((word) => typeof word === "string" && word !== "").sort((left, right) => right.length - left.length);
}
function makeSessionHeaderReader(services = {}) {
  const query = services?.sessionQuery;
  const persistence = services?.sessionPersistence;
  return async function readSessionHeaders() {
    if (query !== void 0 && query !== null && typeof query.listSessions === "function") {
      try {
        const records = await query.listSessions();
        if (Array.isArray(records)) {
          return { headers: headersOf(records), source: "sessionQuery" };
        }
      } catch {
      }
    }
    if (persistence !== void 0 && persistence !== null && typeof persistence.list === "function") {
      try {
        const rows = await persistence.list();
        if (Array.isArray(rows)) {
          return { headers: headersOf(rows), source: "sessionPersistence" };
        }
      } catch {
      }
    }
    return {
      headers: [],
      degraded: "no readable session list: neither sessionQuery.listSessions() nor sessionPersistence.list() answered"
    };
  };
}
function headersOf(rows) {
  const headers = [];
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const header = row.header !== null && typeof row.header === "object" ? row.header : row;
    if (typeof header.id !== "string" || header.id === "") continue;
    if (typeof header.cwd !== "string" || header.cwd === "") continue;
    headers.push(header);
  }
  return headers;
}
function accountsFor(entity, sessionId) {
  try {
    const ids = entity?.sessionIds;
    return Array.isArray(ids) && ids.includes(sessionId);
  } catch {
    return false;
  }
}
async function claimSession(entity, sessionId) {
  if (typeof entity?.attachSession !== "function") {
    throw new TypeError("this workspace record cannot attach sessions");
  }
  await entity.attachSession(sessionId);
  if (!accountsFor(entity, sessionId)) {
    throw new Error("the workspace still does not count this session, so it stays hidden");
  }
}
async function withDeadline(work, budgetMs, label) {
  let timer;
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${label} did not answer within ${budgetMs}ms`);
      error.code = "ETIMEDOUT";
      reject(error);
    }, budgetMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(work), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
function makeIndexRebuilder(registry) {
  return async function rebuildSessionIndex() {
    if (registry === void 0 || registry === null) return { state: "unsupported", headers: [] };
    const list = registry.listStoredHeaders;
    const replace = registry.replaceHeaderIndex;
    if (typeof list !== "function" || typeof replace !== "function") return { state: "unsupported", headers: [] };
    let headers;
    try {
      headers = await list.call(registry);
    } catch (error) {
      return { state: `failed: ${failureReason(error)}`, headers: [] };
    }
    if (!Array.isArray(headers)) return { state: "unsupported", headers: [] };
    if (headers.length === 0) return { state: "empty", headers: [] };
    try {
      await replace.call(registry, headers);
    } catch (error) {
      return { state: `failed: ${failureReason(error)}`, headers: [] };
    }
    try {
      await registry.indexLiveSessions?.();
    } catch {
    }
    return { state: "reindexed", headers };
  };
}
function makeWorkspaceRepublisher(context, registry) {
  return function announceWorkspaceMembership() {
    if (context === null || typeof context !== "object" || typeof context.emit !== "function") return { state: "unsupported", published: 0 };
    if (registry === null || typeof registry !== "object" || typeof registry.list !== "function") return { state: "unsupported", published: 0 };
    let entities;
    try {
      entities = registry.list();
    } catch (error) {
      return { state: `failed: ${failureReason(error)}`, published: 0 };
    }
    if (!Array.isArray(entities)) return { state: "unsupported", published: 0 };
    let published = 0;
    for (const entity of entities) {
      const value = workspaceViewOf(entity, registry);
      if (value === null) return { state: "failed: a workspace could not be projected", published };
      try {
        context.emit("domain/changed", {
          domain: "workspace",
          table: "workspaces",
          key: String(entity.id),
          operation: "put",
          value
        });
        published += 1;
      } catch (error) {
        return { state: `failed: ${failureReason(error)}`, published };
      }
    }
    return { state: "published", published };
  };
}
function workspaceViewOf(entity, registry) {
  try {
    const environmentId = entity.defaultEnvironmentId;
    if (typeof environmentId === "string") {
      return {
        defaultEnvironmentId: environmentId,
        title: String(entity.title),
        sessionIds: Array.isArray(entity.sessionIds) ? entity.sessionIds.map(String) : [],
        createdAt: String(entity.createdAt),
        updatedAt: String(entity.updatedAt)
      };
    }
    return {
      path: String(entity.path),
      title: String(entity.title),
      sessionIds: Array.isArray(entity.sessionIds) ? entity.sessionIds.map(String) : [],
      createdAt: String(entity.createdAt),
      updatedAt: String(entity.updatedAt)
    };
  } catch {
    return null;
  }
}
function record(diagnostics, kind, message) {
  try {
    diagnostics?.record?.(kind, message);
  } catch {
  }
}
const DEFAULT_REBUILD_BUDGET_MS = 45e3;
const DEFAULT_CLAIM_BUDGET_MS = 1e4;
const DEFAULT_CLAIMS_BUDGET_MS = 6e4;
function emptyOwnershipSnapshot(now = Date.now) {
  return {
    at: now(),
    stage: "listing",
    updatedAt: now(),
    scanned: 0,
    reclaimed: 0,
    pending: 0,
    indexRebuilt: null,
    published: 0,
    publishError: null,
    skipped: [],
    degraded: null,
    failures: []
  };
}
function ownershipSnapshotCopy(ownership) {
  return structuredClone(ownership);
}
async function reclaimOwnership(options = {}) {
  const now = typeof options.now === "function" ? options.now : Date.now;
  const diagnostics = options.diagnostics;
  const rebuildBudgetMs = Number.isFinite(options.rebuildBudgetMs) && options.rebuildBudgetMs > 0 ? options.rebuildBudgetMs : DEFAULT_REBUILD_BUDGET_MS;
  const claimBudgetMs = Number.isFinite(options.claimBudgetMs) && options.claimBudgetMs > 0 ? options.claimBudgetMs : DEFAULT_CLAIM_BUDGET_MS;
  const claimsBudgetMs = Number.isFinite(options.claimsBudgetMs) && options.claimsBudgetMs > 0 ? options.claimsBudgetMs : DEFAULT_CLAIMS_BUDGET_MS;
  const snapshot = options.snapshot !== null && typeof options.snapshot === "object" ? options.snapshot : emptyOwnershipSnapshot(now);
  const regained = /* @__PURE__ */ new Set();
  const stage = (value) => {
    snapshot.stage = value;
    snapshot.updatedAt = now();
  };
  let entities;
  try {
    entities = options.registry?.list?.();
  } catch (error) {
    snapshot.degraded = `the workspace registry could not be listed: ${failureReason(error)}`;
    record(diagnostics, KINDS.degraded, `workspace ownership: ${snapshot.degraded}`);
    stage("done");
    return snapshot;
  }
  if (!Array.isArray(entities)) entities = [];
  const detached = new Set((Array.isArray(options.detached) ? options.detached : []).map(String));
  const targets = [];
  for (const entity of entities) {
    const path = workspaceEntityPath(entity, options.registry) ?? "";
    if (path === "" || !isRemotePath(path)) continue;
    if (detached.has(path)) {
      snapshot.skipped.push(path);
      continue;
    }
    targets.push({ entity, path, before: visibleIds(entity) });
    snapshot.scanned += 1;
  }
  if (targets.length === 0) {
    stage("done");
    return snapshot;
  }
  stage("rebuilding");
  let rebuiltState = "skipped";
  let rebuilt;
  if (typeof options.rebuildIndex === "function") {
    try {
      rebuilt = await withDeadline(() => options.rebuildIndex(), rebuildBudgetMs, "the Host session-index rebuild");
    } catch (error) {
      rebuilt = { state: `failed: ${failureReason(error)}`, headers: [] };
    }
    rebuiltState = typeof rebuilt?.state === "string" && rebuilt.state !== "" ? rebuilt.state : "unsupported";
    if (rebuiltState.startsWith("failed:")) {
      record(
        diagnostics,
        KINDS.degraded,
        `workspace ownership: the Host session index could not be rebuilt — ${rebuiltState.slice("failed:".length).trim()}`
      );
    }
  }
  snapshot.indexRebuilt = rebuiltState;
  if (rebuiltState === "reindexed" && typeof options.republish === "function") {
    try {
      const announced = await options.republish();
      snapshot.published = Number.isInteger(announced?.published) && announced.published > 0 ? announced.published : 0;
      if (typeof announced?.state === "string" && announced.state.startsWith("failed:")) {
        snapshot.publishError = announced.state.slice("failed:".length).trim();
        record(
          diagnostics,
          KINDS.degraded,
          `workspace ownership: the repaired membership could not be announced to connected clients — ${snapshot.publishError}`
        );
      }
    } catch (error) {
      snapshot.publishError = failureReason(error);
      record(
        diagnostics,
        KINDS.degraded,
        `workspace ownership: the repaired membership could not be announced to connected clients — ${snapshot.publishError}`
      );
    }
  }
  const visibleAfter = /* @__PURE__ */ new Map();
  for (const target of targets) {
    const visible = visibleIds(target.entity);
    visibleAfter.set(target.path, visible);
    for (const sessionId of visible) {
      if (target.before.has(sessionId)) continue;
      snapshot.reclaimed += 1;
      regained.add(target.path);
    }
  }
  let headers = rebuiltState === "reindexed" && Array.isArray(rebuilt?.headers) && rebuilt.headers.length > 0 ? rebuilt.headers : void 0;
  let unreadReason = "";
  if (headers === void 0 && typeof options.readHeaders === "function") {
    stage("listing");
    let listing;
    try {
      listing = await withDeadline(() => options.readHeaders(), claimBudgetMs, "the session list");
    } catch (error) {
      listing = { headers: [], degraded: failureReason(error) };
    }
    if (listing !== void 0 && Array.isArray(listing.headers) && typeof listing.degraded !== "string") {
      headers = listing.headers;
    } else {
      unreadReason = typeof listing?.degraded === "string" && listing.degraded !== "" ? listing.degraded : "the session list could not be read: no reader answered";
    }
  } else if (headers === void 0) {
    unreadReason = "the session list could not be read: no reader answered";
  }
  if (headers === void 0) {
    snapshot.degraded = unreadReason !== "" ? unreadReason : "the session list could not be read: no reader answered";
    record(diagnostics, KINDS.degraded, `workspace ownership: ${snapshot.degraded}`);
    stage("done");
    return snapshot;
  }
  const expected = /* @__PURE__ */ new Map();
  for (const target of targets) {
    expected.set(target.path, reclaimCandidates(target.path, headers, visibleAfter.get(target.path)));
  }
  stage("claiming");
  const claimsUntil = now() + claimsBudgetMs;
  for (const target of targets) {
    const visible = visibleIds(target.entity);
    for (const sessionId of expected.get(target.path) ?? []) {
      if (visible.has(sessionId)) continue;
      if (now() > claimsUntil) {
        snapshot.failures.push({ path: target.path, sessionId, reason: `the claim budget (${claimsBudgetMs}ms) was exhausted` });
        continue;
      }
      try {
        await withDeadline(() => claimSession(target.entity, sessionId), claimBudgetMs, `attaching session '${sessionId}'`);
        snapshot.reclaimed += 1;
        regained.add(target.path);
        visible.add(sessionId);
      } catch (error) {
        snapshot.failures.push({ path: target.path, sessionId, reason: failureReason(error, target.path) });
      }
    }
  }
  snapshot.pending = snapshot.failures.length;
  if (snapshot.reclaimed > 0) {
    record(
      diagnostics,
      KINDS.ownership,
      `reclaimed ${snapshot.reclaimed} session(s) for ${regained.size} remote workspace(s)`
    );
  }
  if (snapshot.pending > 0) {
    record(
      diagnostics,
      KINDS.degraded,
      `${snapshot.pending} session(s) could not be re-attached to their remote workspace and stay hidden from the sidebar`
    );
  }
  stage("done");
  return snapshot;
}
function visibleIds(entity) {
  try {
    const ids = entity?.sessionIds;
    if (Array.isArray(ids)) return new Set(ids.map(String));
  } catch {
  }
  return /* @__PURE__ */ new Set();
}
export {
  canonicalSpelling,
  emptyOwnershipSnapshot,
  failureReason,
  isChildSessionHeader,
  makeIndexRebuilder,
  makeSessionHeaderReader,
  makeWorkspaceRepublisher,
  ownershipSnapshotCopy,
  reclaimCandidates,
  reclaimOwnership,
  withDeadline,
  workspaceViewOf
};
