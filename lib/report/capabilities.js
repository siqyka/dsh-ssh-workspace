const TOOL_CAPABILITIES = Object.freeze([
  {
    tool: "rg",
    feature: "glob / grep",
    whenMissing: "glob and grep fail with exit 127 on this host",
    install: "apt install ripgrep  |  brew install ripgrep"
  },
  {
    tool: "git",
    feature: "change tracking",
    whenMissing: "the diff / changes panel is disabled for this workspace",
    install: "apt install git  |  brew install git"
  },
  {
    tool: "sha256sum",
    feature: "transfer verification",
    whenMissing: "transfers still move the bytes, but the copy cannot be verified against its source",
    fallback: "shasum -a 256 or openssl dgst -sha256, when either is present; otherwise the transfer reports itself as unverified rather than successful",
    install: "apt install coreutils  |  brew install coreutils"
  },
  {
    tool: "inotifywait",
    feature: "change watching",
    whenMissing: "file-tree and preview refresh fall back to polling",
    fallback: "polling, a few seconds behind; two same-size rewrites within one mtime tick can be missed",
    install: "apt install inotify-tools  |  brew install inotify-tools"
  },
  {
    tool: "tar",
    feature: "directory transfer",
    whenMissing: "a recursive transfer walks the tree file by file (one SFTP round trip per file) instead of sending one stream",
    fallback: "the pre-file walk with an incremental identity sweep, so a repeat transfer still skips unchanged files",
    install: "apt install tar  |  brew install gnu-tar"
  }
]);
const UNPROBED_CAPABILITIES = Object.freeze([
  { tool: "rsync", feature: "incremental sync", why: "incremental sync is not implemented at any level" },
  { tool: "tput", feature: "terminal handling", why: "terminal geometry comes from the host terminal channel, never from tput" }
]);
function probedTools() {
  return TOOL_CAPABILITIES.map((spec) => spec.tool);
}
function selfCheckRows(capabilities) {
  const rows = [];
  for (const spec of TOOL_CAPABILITIES) {
    const value = capabilities?.[spec.tool];
    if (value === true) {
      rows.push({ tool: spec.tool, feature: spec.feature, state: "present" });
      continue;
    }
    if (value === false) {
      rows.push({
        tool: spec.tool,
        feature: spec.feature,
        state: "absent",
        detail: spec.fallback === void 0 ? spec.whenMissing : `${spec.whenMissing} — ${spec.fallback}`,
        install: spec.install
      });
      continue;
    }
    rows.push({
      tool: spec.tool,
      feature: spec.feature,
      state: "unknown",
      // Deliberately NOT the whenMissing text: "unknown" is not "missing", and
      // reusing the warning would turn one unreachable probe into a page of
      // red marks about a host that may be perfectly equipped.
      detail: "the probe could not determine this (the host may be unreachable, or its shell answered oddly)"
    });
  }
  return rows;
}
function environmentFindings(env) {
  const findings = [];
  const shell = typeof env?.shell === "string" ? env.shell.trim() : "";
  if (shell === "") {
    findings.push({ id: "shell", state: "unknown", detail: "the login shell could not be determined; commands still run under a POSIX shell" });
  } else if (/\/csh$|\/tcsh$|\/fish$/u.test(shell)) {
    findings.push({ id: "shell", state: "warn", detail: `the login shell is ${shell}, which is not POSIX; commands are sent to \`sh\` explicitly and shell syntax must stay POSIX` });
  } else {
    findings.push({ id: "shell", state: "ok", detail: `login shell: ${shell}` });
  }
  const locale = typeof env?.locale === "string" ? env.locale.trim() : "";
  if (locale === "") {
    findings.push({ id: "locale", state: "unknown", detail: "the locale could not be determined; output encoding may vary" });
  } else if (!/UTF-?8/iu.test(locale)) {
    findings.push({ id: "locale", state: "warn", detail: `the locale is ${locale}, which is not UTF-8; captured output may show replacement characters` });
  } else {
    findings.push({ id: "locale", state: "ok", detail: `locale: ${locale}` });
  }
  if (typeof env?.diskFreeKb === "number" && Number.isFinite(env.diskFreeKb)) {
    const mb = Math.round(env.diskFreeKb / 1024);
    findings.push({
      id: "disk",
      state: env.diskFreeKb < 100 * 1024 ? "warn" : "ok",
      detail: env.diskFreeKb < 100 * 1024 ? `only ${mb} MB free where the workspace lives; a staged write (temp file + rename) may fail with ENOSPC` : `${mb} MB free where the workspace lives`
    });
  } else {
    findings.push({ id: "disk", state: "unknown", detail: "free space could not be read (no df, or the shell refused)" });
  }
  if (typeof env?.inotifyWatches === "number" && Number.isFinite(env.inotifyWatches)) {
    findings.push({
      id: "inotify",
      state: env.inotifyWatches < 8192 ? "warn" : "ok",
      detail: `fs.inotify.max_user_watches = ${env.inotifyWatches}${env.inotifyWatches < 8192 ? " (low: a recursive watch on a large tree may hit the limit)" : ""}`
    });
  } else {
    findings.push({ id: "inotify", state: "unknown", detail: "fs.inotify.max_user_watches is not readable on this host" });
  }
  return findings;
}
function selfCheck(capabilities, env) {
  const rows = selfCheckRows(capabilities);
  return {
    rows,
    findings: environmentFindings(env ?? {}),
    missing: rows.filter((row) => row.state === "absent").map((row) => row.tool)
  };
}
function renderSelfCheck(report) {
  const lines = [];
  for (const row of report.rows) {
    if (row.state === "present") continue;
    const mark = row.state === "absent" ? "MISSING" : "UNKNOWN";
    lines.push(`${mark} ${row.tool} (${row.feature}): ${row.detail ?? ""}`.trimEnd());
    if (row.install !== void 0) lines.push(`  install: ${row.install}`);
  }
  if (lines.length === 0) lines.push("all probed tools are present");
  for (const finding of report.findings ?? []) {
    if (finding.state === "ok") continue;
    lines.push(`${finding.state === "warn" ? "WARN" : "UNKNOWN"} ${finding.id}: ${finding.detail}`);
  }
  return lines.join("\n");
}
export {
  TOOL_CAPABILITIES,
  UNPROBED_CAPABILITIES,
  environmentFindings,
  probedTools,
  renderSelfCheck,
  selfCheck,
  selfCheckRows
};
