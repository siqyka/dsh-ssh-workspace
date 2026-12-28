import { maskAlias as maskAliasShared, maskText, redactCommand, SCHEMA_VERSION } from "../core/diagnostics.js";
import { renderSelfCheck, selfCheck } from "./capabilities.js";
import { isExact, sectionsOf, selects } from "../hosts/ssh-config.js";
const SUPPORTED_KEYWORDS = Object.freeze(/* @__PURE__ */ new Set([
  "hostname",
  "user",
  "port",
  "identityfile",
  "identityagent",
  "forwardagent",
  "compression",
  // `proxyjump` is BUILT now (lib/hosts.js, lib/engine.js): the chain is
  // part of the descriptor, each hop authenticates and pins its own key. It is
  // listed here because the resolver really does read it.
  "proxyjump",
  // `proxycommand` is read only to REFUSE the host: it is arbitrary local
  // command execution, and a config file can arrive from a repository. Listed
  // as supported so the audit does not report it twice — the refusal is the
  // report.
  "proxycommand",
  "password",
  // `Include` is FOLLOWED now (lib/hosts.js), so it is adopted rather
  // than reported as lost: hosts defined in an included file are real hosts.
  "include"
]));
const EXACT_ONLY_KEYWORDS = Object.freeze(/* @__PURE__ */ new Set([
  "hostname",
  "user",
  "port",
  "identityfile",
  "identityagent",
  "forwardagent",
  "compression",
  "password"
  // NOT `proxyjump`: it is read from every matching block (a `Host *` bastion
  // applies to everyone), so a wildcard copy is not inert.
]));
const EXACT_ONLY_DETAIL = "read only from an exact `Host <alias>` block, so this line in a wildcard block has no effect";
const KNOWN_UNSUPPORTED = Object.freeze({
  // ---- would change where the connection goes
  proxycommand: { verdict: "refused", detail: "ProxyCommand is not supported; the host is refused rather than connected directly" },
  canonicalizehostname: { verdict: "lost", detail: "host-name canonicalisation is not applied, so the HostName is used exactly as written" },
  hostkeyalias: { verdict: "lost", detail: "the host key is recorded under the alias, not the HostKeyAlias" },
  // ---- would change how the connection is authenticated
  certificatefile: { verdict: "lost", detail: "certificate authentication is not used; only key, password and agent are" },
  identitiesonly: { verdict: "ignored", detail: "the agent offers every key it holds, not only the listed ones" },
  addkeystoagent: { verdict: "ignored", detail: "keys are never added to the agent by this plugin" },
  pkcs11provider: { verdict: "lost", detail: "PKCS#11 / smartcard keys are not supported" },
  // ---- would change the tunnel behaviour the user expects
  localforward: { verdict: "lost", detail: "no local tunnel is created; use the panel's port-forwarding section or the ssh_workspace_forward tool" },
  // `lost` is the honest verdict for the FILE: that line really is not applied.
  // The capability, though, exists — a reverse tunnel can be opened from the
  // panel or the ssh_workspace_reverse_forward tool. Saying "not supported" here
  // told the user a feature was missing when only this one line was ignored.
  remoteforward: { verdict: "lost", detail: "the RemoteForward line in this file is not applied; open reverse tunnels from the panel or the ssh_workspace_reverse_forward tool" },
  dynamicforward: { verdict: "lost", detail: "SOCKS forwarding is not supported" },
  // ---- would change connection lifecycle
  controlmaster: { verdict: "ignored", detail: "this plugin keeps its own pooled connection and does not share a control socket" },
  controlpath: { verdict: "ignored", detail: "see ControlMaster — no control socket is used" },
  controlpersist: { verdict: "ignored", detail: "see ControlMaster — no control socket is used" },
  serveraliveinterval: { verdict: "ignored", detail: "the plugin sets its own keepalive interval (engine option keepaliveIntervalMs)" },
  serveralivecountmax: { verdict: "ignored", detail: "see ServerAliveInterval" },
  connecttimeout: { verdict: "ignored", detail: "the plugin sets its own connect timeout (engine option connectTimeoutMs)" },
  // ---- would change what is read at all
  match: { verdict: "lost", detail: "Match blocks are not evaluated; their settings never apply" },
  // ---- harmless here
  loglevel: { verdict: "ignored", detail: "the plugin has its own diagnostics ring" },
  requesttty: { verdict: "ignored", detail: "a PTY is requested per call, not per host" },
  setenv: { verdict: "ignored", detail: "environment variables are sent per command by the shell tools, not from this file" },
  stricthostkeychecking: { verdict: "ignored", detail: "this plugin always verifies the host key (trust on first use, then pinned)" },
  userknownhostsfile: { verdict: "ignored", detail: "known hosts are recorded in the DSH host store, not in this file" }
});
function verdictFor(keyword) {
  const known = KNOWN_UNSUPPORTED[keyword];
  if (known !== void 0) return known;
  return {
    verdict: "ignored",
    detail: "not read by this plugin; it has no effect on a remote workspace"
  };
}
function auditConfigText(text, alias) {
  const seen = /* @__PURE__ */ new Set();
  const entries = [];
  for (const section of sectionsOf(text)) {
    if (!selects(section, alias)) continue;
    if (section.kind === "match") continue;
    const exact = isExact(section, alias);
    const adopted = section.kind === "top" || exact;
    for (const { keyword, value } of section.entries) {
      if (seen.has(keyword)) continue;
      const supported = SUPPORTED_KEYWORDS.has(keyword);
      if (supported && adopted) continue;
      if (supported && !EXACT_ONLY_KEYWORDS.has(keyword)) continue;
      seen.add(keyword);
      const verdict = supported ? { verdict: (
        /** @type {Verdict} */
        "lost"
      ), detail: EXACT_ONLY_DETAIL } : verdictFor(keyword);
      entries.push({
        keyword,
        // Values can be long (a ProxyCommand, a path); the audit is a summary and
        // the user can read their own file for the rest.
        value: value.length > 80 ? `${value.slice(0, 77)}...` : value,
        verdict: verdict.verdict,
        detail: verdict.detail
      });
    }
  }
  return entries;
}
function summarizeAudit(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return "";
  const refused = entries.filter((entry) => entry.verdict === "refused");
  if (refused.length > 0) {
    return `${refused.map((entry) => entry.keyword).join(", ")} is not supported, so this host is refused rather than connected in a way you did not ask for`;
  }
  const lost = entries.filter((entry) => entry.verdict === "lost");
  if (lost.length > 0) {
    return `${lost.map((entry) => entry.keyword).join(", ")} ${lost.length === 1 ? "is" : "are"} not applied; the settings they carry have no effect here`;
  }
  return `${entries.length} keyword${entries.length === 1 ? "" : "s"} in this host's block ${entries.length === 1 ? "is" : "are"} ignored by this plugin`;
}
const DIAGNOSIS_VERSION = 2;
const STATE = Object.freeze({
  error: "error",
  ok: "ok",
  warn: "warn",
  unknown: "unknown"
});
const COMMAND_FINDING_WINDOW_MS = 60 * 60 * 1e3;
function diagnose(input) {
  const source = typeof input === "object" && input !== null ? input : {};
  const arrayOf = (value) => Array.isArray(value) ? value.filter((entry) => typeof entry === "object" && entry !== null) : [];
  const findings = [];
  const notes = [];
  const push = (list, id, state2, detail, alias) => {
    list.push(alias === void 0 ? { id, state: state2, detail } : { id, state: state2, detail, alias });
  };
  const add = (id, state2, detail, alias) => push(findings, id, state2, detail, alias);
  const note = (id, state2, detail, alias) => push(notes, id, state2, detail, alias);
  for (const failure of arrayOf(source.dependencyFailures)) {
    const id = typeof failure.id === "string" && failure.id !== "" ? failure.id : "dependency:unknown";
    const detail = typeof failure.detail === "string" && failure.detail !== "" ? failure.detail : `required package for ${id} could not be loaded`;
    add(id, STATE.error, detail);
  }
  const pluginVersion = String(source.pluginVersion ?? "");
  if (pluginVersion === "" || pluginVersion === "unknown") {
    add("version", STATE.unknown, "the plugin version could not be read, so a report cannot be matched to a release");
  }
  for (const entry of arrayOf(source.upstreamWorkarounds)) {
    if (entry.probe === "fixed") {
      add(`upstream:${entry.id}`, STATE.warn, "this workaround is obsolete — the Host no longer needs it, so it should be deleted");
    } else if (entry.probe === "unprobeable") {
      add(`upstream:${entry.id}`, STATE.unknown, "the Host could not be judged; re-check after the next upgrade");
    }
  }
  for (const entry of arrayOf(source.seams)) {
    if (entry.state === "failed") {
      add(
        `seam:${entry.id}`,
        STATE.error,
        `this Host seam could not be taken over, so the feature it backs is disabled: ${String(entry.detail ?? "no reason given")}`
      );
    }
  }
  const ownership = source.ownership;
  if (ownership !== null && ownership !== void 0 && typeof ownership === "object" && Number(ownership.pending) > 0) {
    const rebuilt = typeof ownership.indexRebuilt === "string" ? ownership.indexRebuilt : "";
    const hint = rebuilt === "reindexed" ? "" : "; a DSH restart rebuilds the Host session index and brings them back";
    add(
      "workspace-ownership",
      STATE.warn,
      `${Number(ownership.pending)} session(s) are stored under a remote workspace but are not attached, so they are hidden from the sidebar${hint}`
    );
  }
  for (const entry of arrayOf(source.unpinnedHostKeys)) {
    add(
      "host-key",
      STATE.warn,
      `the first connection was refused: host key ${String(entry.keyType ?? "?")} ${String(entry.fingerprint ?? "?")} has not been confirmed yet — click the 「待确认指纹」 link in the remote-workspace panel to verify and confirm this fingerprint`,
      entry.alias
    );
  }
  if (typeof source.storeError === "string" && source.storeError !== "") {
    add("host-store", STATE.error, `the host store could not be read: ${source.storeError}`);
  }
  for (const entry of arrayOf(source.hostsSkipped)) {
    add(
      "host-skipped",
      STATE.warn,
      `this host is configured but cannot be used: ${String(entry.reason ?? "no reason given")}`,
      entry.alias
    );
  }
  const retrying = new Set(arrayOf(source.reconnecting).map((entry) => String(entry.alias)));
  for (const entry of arrayOf(source.connections)) {
    if (entry.state === "broken" && !retrying.has(String(entry.alias))) {
      add("connection", STATE.warn, "the connection is broken and nothing is retrying it", entry.alias);
    }
  }
  for (const entry of arrayOf(source.reconnecting)) {
    if (entry.phase === "gave-up" && (entry.stopReason === "fatal" || entry.stopReason === "exhausted")) {
      const lastError = typeof entry.lastError === "string" && entry.lastError !== "" ? `: ${entry.lastError}` : "";
      const detail = entry.stopReason === "fatal" ? `background reconnect stopped by a fatal error after ${String(entry.attempts ?? "?")} attempt(s)${lastError}` : `background reconnect reached the attempt limit after ${String(entry.attempts ?? "?")} attempt(s)${lastError}`;
      add(
        "reconnect",
        STATE.warn,
        detail,
        entry.alias
      );
    }
  }
  for (const row of arrayOf(source.forwardRows)) {
    if (typeof row.error === "string" && row.error !== "") {
      add("forward", STATE.warn, `a saved port forward is not open: ${row.error}`, row.alias);
    }
  }
  for (const entry of arrayOf(source.capabilities)) {
    const report = selfCheck(entry.tools ?? {}, entry.environment ?? {});
    for (const row of report.rows) {
      if (row.state === "absent") {
        note(`tool:${row.tool}`, STATE.warn, `${row.tool} is missing (${row.feature}): ${row.detail ?? ""}`.trimEnd(), entry.alias);
      } else if (row.state === "unknown") {
        note(`tool:${row.tool}`, STATE.unknown, `${row.tool} could not be determined (${row.feature})`, entry.alias);
      }
    }
    for (const finding of report.findings) {
      if (finding.state === "warn") note(`env:${finding.id}`, STATE.warn, finding.detail, entry.alias);
      else if (finding.state === "unknown") note(`env:${finding.id}`, STATE.unknown, finding.detail, entry.alias);
    }
  }
  const commandProblems = /* @__PURE__ */ new Map();
  const noteCommandProblem = (kind, command) => {
    const key = `${kind}|${String(command.alias ?? "")}`;
    let entry = commandProblems.get(key);
    if (entry === void 0) {
      entry = { kind, alias: command.alias, seqs: [], durations: [] };
      commandProblems.set(key, entry);
    }
    if (command.seq !== void 0 && command.seq !== null) entry.seqs.push(String(command.seq));
    if (kind === "timeout") entry.durations.push(Number(command.durationMs));
  };
  for (const command of arrayOf(source.commands)) {
    const at = Number(command.at);
    if (Number.isFinite(at) && Date.now() - at > COMMAND_FINDING_WINDOW_MS) continue;
    if (command.outcomeUnknown === true) noteCommandProblem("unknown", command);
    else if (command.timedOut === true) noteCommandProblem("timeout", command);
  }
  for (const entry of commandProblems.values()) {
    const rows = entry.seqs.length === 0 ? "" : ` (#${entry.seqs.join(", #")})`;
    const many = entry.seqs.length > 1;
    if (entry.kind === "timeout") {
      const took = entry.durations.find((ms) => Number.isFinite(ms));
      const after = Number.isFinite(took) ? ` after ${String(took)} ms` : "";
      add("command", STATE.warn, many ? `remote commands timed out ${String(entry.seqs.length)} times${rows}` : `a remote command timed out${after}${rows}`, entry.alias);
    } else {
      add("command", STATE.warn, many ? `remote commands were cut off by dead connections: they may or may not have run${rows}` : `a remote command was cut off by a dead connection: it may or may not have run${rows}`, entry.alias);
    }
  }
  const error = findings.filter((finding) => finding.state === STATE.error).length;
  const warn = findings.filter((finding) => finding.state === STATE.warn).length;
  const unknown = findings.filter((finding) => finding.state === STATE.unknown).length;
  const state = error > 0 ? STATE.error : warn > 0 ? STATE.warn : unknown > 0 ? STATE.unknown : STATE.ok;
  return { state, error, warn, unknown, findings, notes };
}
function renderDiagnosis(report, mask = (alias) => String(alias ?? "?")) {
  const lines = [];
  const notes = Array.isArray(report.notes) ? report.notes : [];
  if (report.state === STATE.ok) {
    lines.push("verdict: ok — nothing needs attention");
  } else {
    const parts = [];
    if (report.error > 0) parts.push(`${report.error} error${report.error === 1 ? "" : "s"}`);
    if (report.warn > 0) parts.push(`${report.warn} need attention`);
    if (report.unknown > 0) parts.push(`${report.unknown} could not be judged`);
    const verdict = report.state === STATE.error ? "broken" : report.state === STATE.warn ? "needs attention" : "could not judge";
    lines.push(`verdict: ${verdict} — ${parts.join(", ")}`);
    for (const finding of report.findings) {
      const where = finding.alias === void 0 ? "" : ` [${mask(finding.alias)}]`;
      const tag = finding.state === STATE.error ? "ERROR" : finding.state === STATE.warn ? "WARN" : "UNKNOWN";
      lines.push(`${tag} ${finding.id}${where}: ${finding.detail}`);
    }
  }
  if (notes.length > 0) {
    lines.push("");
    lines.push("advisory (not counted in the verdict):");
    for (const note of notes) {
      const where = note.alias === void 0 ? "" : ` [${mask(note.alias)}]`;
      lines.push(`${note.state === STATE.warn ? "NOTE" : "UNKNOWN"} ${note.id}${where}: ${note.detail}`);
    }
  }
  return lines.join("\n");
}
const BUNDLE_VERSION = 1;
function maskAlias(alias) {
  return maskAliasShared(alias);
}
function maskPath(path) {
  return maskText(path);
}
function buildSupportBundle(input) {
  const lines = [];
  lines.push("# dsh-ssh-workspace diagnostic report");
  lines.push(`bundleVersion: ${BUNDLE_VERSION}`);
  lines.push(`diagnosisVersion: ${DIAGNOSIS_VERSION}`);
  lines.push(`generatedAt: ${new Date(input.generatedAt ?? Date.now()).toISOString()}`);
  lines.push("");
  lines.push("## diagnosis");
  lines.push(renderDiagnosis(diagnose(input), maskAlias));
  lines.push("");
  lines.push("## versions");
  lines.push(`plugin: ${String(input.pluginVersion ?? "unknown")}`);
  lines.push(`host: ${String(input.hostVersion ?? "unknown")}`);
  lines.push(`node: ${String(input.nodeVersion ?? "unknown")}`);
  lines.push(`platform: ${String(input.platform ?? "unknown")}`);
  lines.push(`diagnosticsSchema: ${SCHEMA_VERSION}`);
  lines.push("");
  const workarounds = Array.isArray(input.upstreamWorkarounds) ? input.upstreamWorkarounds : [];
  lines.push("## upstream patches");
  if (workarounds.length === 0) {
    lines.push("no patch reported a verdict (the projection seam was unavailable at startup, or no patch module registered)");
  } else {
    for (const entry of workarounds) {
      lines.push(`${entry.id}: ${entry.probe}${entry.detail === "" || entry.detail === void 0 ? "" : ` (${entry.detail})`}`);
    }
  }
  lines.push("");
  const seams = Array.isArray(input.seams) ? input.seams : [];
  lines.push("## host seams");
  if (seams.length === 0) {
    lines.push("no seam reported a verdict (the plugin did not reach its install sites)");
  } else {
    for (const entry of seams) {
      lines.push(`${entry.id}: ${entry.state}${entry.detail === "" || entry.detail === void 0 ? "" : ` (${entry.detail})`}`);
    }
  }
  lines.push("");
  const unpinned = Array.isArray(input.unpinnedHostKeys) ? input.unpinnedHostKeys : [];
  lines.push("## host keys");
  if (unpinned.length === 0) {
    lines.push("every key seen this session is pinned");
  } else {
    for (const entry of unpinned) {
      lines.push(`${maskAlias(entry.alias)}: NOT PINNED — ${String(entry.keyType ?? "?")} ${String(entry.fingerprint ?? "?")} was presented on a first connection and awaits confirmation; in the remote-workspace panel, click the 「待确认指纹」 link to verify and confirm the fingerprint`);
    }
  }
  lines.push("");
  const hosts = Array.isArray(input.hosts) ? input.hosts : [];
  const skippedHosts = Array.isArray(input.hostsSkipped) ? input.hostsSkipped : [];
  lines.push("## hosts");
  if (hosts.length === 0 && skippedHosts.length === 0) lines.push("none");
  for (const host of hosts) {
    lines.push(`${maskAlias(host.alias)}: <user>@${String(host.host ?? "?")}:${String(host.port ?? "?")} auth=${String(host.auth ?? "?")} key=${host.keyReady === false ? "missing" : "ok"} source=${String(host.source ?? "?")}`);
    for (const entry of Array.isArray(host.unsupported) ? host.unsupported : []) {
      lines.push(`  config: ${entry.keyword} (${entry.verdict}) — ${entry.detail}`);
    }
  }
  for (const entry of skippedHosts) {
    lines.push(`skipped: ${entry.alias === void 0 ? "?" : maskAlias(entry.alias)} — ${maskPath(String(entry.reason ?? "no reason given"))}`);
  }
  if (typeof input.storeError === "string" && input.storeError !== "") {
    lines.push(`store error: ${maskPath(input.storeError)}`);
  }
  lines.push("");
  const mounted = Array.isArray(input.mounted) ? input.mounted : [];
  const disabled = Array.isArray(input.disabled) ? input.disabled : [];
  lines.push("## workspaces");
  lines.push(`mounted: ${mounted.length}`);
  for (const path of mounted) lines.push(`  ${maskRemotePath(path)}`);
  if (disabled.length > 0) {
    lines.push(`detached (registered but not served): ${disabled.length}`);
    for (const path of disabled) lines.push(`  ${maskRemotePath(path)}`);
  }
  lines.push("");
  const connections = Array.isArray(input.connections) ? input.connections : [];
  const reconnecting = Array.isArray(input.reconnecting) ? input.reconnecting : [];
  lines.push("## connections");
  if (connections.length === 0 && reconnecting.length === 0) lines.push("none");
  for (const connection of connections) {
    const generation = Number.isInteger(connection.generation) && connection.generation > 1 ? ` (generation ${connection.generation}: work started before the reconnect may still be running)` : "";
    lines.push(`${maskAlias(connection.alias)}: ${String(connection.state)} (in flight ${String(connection.inFlight)})${generation}`);
  }
  for (const retry of reconnecting) {
    lines.push(`${maskAlias(retry.alias)}: reconnect ${String(retry.phase)} (attempt ${String(retry.attempts)})${typeof retry.lastError === "string" && retry.lastError !== "" ? ` last error: ${maskPath(retry.lastError)}` : ""}`);
  }
  lines.push("");
  const forwards = Array.isArray(input.forwards) ? input.forwards : [];
  const forwardRows = Array.isArray(input.forwardRows) ? input.forwardRows : [];
  lines.push("## port forwards");
  if (forwards.length === 0 && forwardRows.length === 0) lines.push("none");
  for (const forward of forwards) {
    lines.push(`${String(forward.localHost)}:${String(forward.localPort)} -> ${maskAlias(forward.alias)}:${String(forward.remoteHost)}:${String(forward.remotePort)} (${String(forward.connections)} active)`);
  }
  for (const row of forwardRows) {
    if (typeof row.error !== "string" || row.error === "") continue;
    lines.push(`${maskAlias(row.alias)}: saved forward ${String(row.localHost ?? "?")}:${String(row.localPort ?? "?")} -> :${String(row.remotePort ?? "?")} is NOT open — ${maskPath(row.error)}`);
  }
  lines.push("");
  const capabilities = Array.isArray(input.capabilities) ? input.capabilities : [];
  lines.push("## remote self-check");
  if (capabilities.length === 0) lines.push("no host was probed (mount one, or run ssh_workspace_status)");
  for (const entry of capabilities) {
    lines.push(`### ${maskAlias(entry.alias)}`);
    const report = selfCheck(entry.tools ?? {}, entry.environment ?? {});
    lines.push(renderSelfCheck(report));
  }
  lines.push("");
  lines.push("## recent commands");
  const commands = Array.isArray(input.commands) ? input.commands : [];
  if (commands.length === 0) {
    lines.push(input.auditText === void 0 ? "no remote commands recorded" : String(input.auditText));
  } else {
    for (const command of commands) {
      const status = command.refused === true ? "refused" : command.outcomeUnknown === true ? "outcome unknown" : command.timedOut === true ? "timed out" : `exit ${command.exitCode === null || command.exitCode === void 0 ? "null" : command.exitCode}`;
      lines.push(`#${String(command.seq)} ${new Date(command.at).toISOString()} ${maskAlias(command.alias)} ${String(command.channel)} ${status} ${String(command.durationMs)}ms${command.cwd === void 0 ? "" : ` (cwd ${maskPath(command.cwd)})`}`);
      lines.push(`  ${redactCommand(command.command)}`);
      if (command.error !== void 0) lines.push(`  error: ${redactCommand(command.error)}`);
    }
  }
  lines.push("");
  const events = Array.isArray(input.events) ? input.events : [];
  lines.push("## recent events");
  if (events.length === 0) lines.push("none");
  for (const event of events) {
    const where = event.alias === void 0 ? "" : ` [${maskAlias(event.alias)}]`;
    lines.push(`#${String(event.seq)} ${new Date(event.at).toISOString()} ${String(event.kind)}${where}`);
    lines.push(`  ${maskPath(event.message)}`);
  }
  lines.push("");
  lines.push("## note");
  lines.push("Paths, usernames and credentials are masked. Nothing was uploaded: you decide where this goes.");
  return lines.join("\n");
}
function maskRemotePath(path) {
  const text = String(path ?? "");
  if (!text.startsWith("ssh://")) return maskPath(text);
  const rest = text.slice("ssh://".length);
  const separator = rest.indexOf("/");
  if (separator < 0) return `ssh://${maskAlias(rest)}`;
  return `ssh://${maskAlias(rest.slice(0, separator))}${maskPath(rest.slice(separator))}`;
}
export {
  BUNDLE_VERSION,
  COMMAND_FINDING_WINDOW_MS,
  DIAGNOSIS_VERSION,
  EXACT_ONLY_KEYWORDS,
  KNOWN_UNSUPPORTED,
  STATE,
  SUPPORTED_KEYWORDS,
  auditConfigText,
  buildSupportBundle,
  diagnose,
  maskAlias,
  maskPath,
  maskRemotePath,
  renderDiagnosis,
  summarizeAudit,
  verdictFor
};
