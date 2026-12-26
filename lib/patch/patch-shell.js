import { StringDecoder } from "node:string_decoder";
import { isRemotePath, parseRemotePath, resolveRemoteShellWorkdir } from "../core/protocol.js";
import { learnCaptureSpelling } from "../fs/capture-paths.js";
import { channelExecOptions } from "../engine/engine.js";
import { ByteWindow } from "../core/byte-window.js";
import { remoteEnvEntries } from "../core/remote-env.js";
import { shellQuote } from "../core/shared.js";
import { assertRemoteCommandAllowed, specModeOf } from "../core/mode-gate.js";
const INSTALLED = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.shell-installed");
const DEFAULT_WINDOW_BYTES = 64 * 1024;
const KILL_GRACE_MS = 5e3;
function sessionIdOfSpec(spec) {
  for (const source of [spec?.env, spec?.dshEnv]) {
    if (source === null || typeof source !== "object") continue;
    const value = source.DSH_SESSION_ID;
    if (typeof value === "string" && value !== "") return value;
  }
  return void 0;
}
function sessionCwdOfSpec(spec, sessions) {
  const workspaceRoot = spec?.sandboxPolicy?.workspaceRoot;
  if (typeof workspaceRoot === "string" && isRemotePath(workspaceRoot)) return workspaceRoot;
  const policySessionId = spec?.sandboxPolicy?.sessionId;
  const owner = sessionIdOfSpec(spec) ?? (typeof policySessionId === "string" && policySessionId !== "" ? policySessionId : void 0);
  if (owner === void 0 || typeof sessions?.get !== "function") return void 0;
  try {
    const cwd = sessions.get(owner)?.header?.cwd;
    return typeof cwd === "string" && isRemotePath(cwd) ? cwd : void 0;
  } catch {
    return void 0;
  }
}
function resolveShellExecutionTarget(spec, options = {}) {
  if (spec === null || typeof spec !== "object") return { kind: "local" };
  const verdict = resolveRemoteShellWorkdir(spec.workdir, options);
  if (verdict.kind !== "remote") return { kind: "local" };
  const parts = parseRemotePath(verdict.workdir);
  return { kind: "remote", workdir: verdict.workdir, alias: parts.alias, remotePath: parts.remotePath };
}
function makeWindow(cap) {
  const tail = new ByteWindow(cap > 0 ? cap : void 0);
  return {
    push: (chunk) => tail.push(chunk),
    readFrom: (fromByte) => tail.readFrom(fromByte),
    final: () => tail.finalize()
  };
}
function windowCap(spec) {
  const declared = Number(spec?.stdoutMaxBytes);
  return Number.isFinite(declared) && declared > 0 ? declared : DEFAULT_WINDOW_BYTES;
}
function remoteScript(spec, parts) {
  const assignments = remoteEnvEntries(spec.env, spec.dshEnv).map(([key, value]) => `export ${key}=${shellQuote(value)}`);
  const prelude = assignments.length > 0 ? `${assignments.join("; ")}; ` : "";
  return `${prelude}cd ${shellQuote(parts.remotePath)} && ${spec.command}`;
}
function settledHandle(spec, failure) {
  const stdout = makeWindow(0);
  const stderr = makeWindow(0);
  if (typeof failure.note === "string" && failure.note !== "") stderr.push(failure.note);
  let stdoutOffset = 0;
  let stderrOffset = 0;
  return {
    status: "killed",
    exitCode: null,
    signal: null,
    observed: { stdout, stderr },
    done: Promise.resolve(),
    readOutput: () => {
      const out = stdout.readFrom(stdoutOffset);
      const err = stderr.readFrom(stderrOffset);
      stdoutOffset = out.nextOffset;
      stderrOffset = err.nextOffset;
      const separator = out.text.length > 0 && !out.text.endsWith("\n") ? "\n" : "";
      return {
        delta: out.text + (err.text.length > 0 ? `${separator}[stderr]
${err.text}` : ""),
        lossy: out.lossy || err.lossy
      };
    },
    kill: () => false,
    result: () => failure.error === void 0 ? Promise.resolve({
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: failure.aborted === true,
      timeoutMs: spec.timeoutMs,
      stdout: { text: "", truncated: false },
      stderr: stderr.final()
    }) : Promise.reject(failure.error)
  };
}
class RemoteShellRouter {
  /**
   * @param {object} options - install options.
   * @param {import('../engine/engine.js').SshWorkspaceEngine} options.engine - live SSH engine.
   * @param {object} [options.logger] - a Cordis logger, when available.
   */
  constructor({ engine, logger }) {
    this.engine = engine;
    this.logger = logger;
  }
  /**
   * Run one resolved spec on the remote host. The returned handle settles on
   * infrastructure failures and never rejects; `done` settles once with exit
   * facts; `onExpiry: 'kill'` arms this executor's deadline while `'none'`
   * leaves expiry to the caller (the jobs registry).
   *
   * @param {object} spec - a resolved execution spec whose workdir is remote.
   * @returns {Promise<object>} the live process handle.
   * @throws {Error} when the workdir uses the scheme but names no usable target.
   */
  async execute(spec) {
    const parts = parseRemotePath(spec.workdir);
    this.engine.assertNotDisabled(parts.alias, parts.remotePath);
    assertRemoteCommandAllowed(specModeOf(spec), "run a remote command", `ssh://${parts.alias}${parts.remotePath}`);
    const script = remoteScript(spec, parts);
    if (spec.signal?.aborted === true) return settledHandle(spec, { aborted: true });
    const startedAt = Date.now();
    const sessionId = sessionIdOfSpec(spec);
    let audited = false;
    const auditRun = (facts) => {
      if (audited) return;
      audited = true;
      const audit = this.engine?.audit;
      if (audit === void 0 || audit === null || typeof audit.record !== "function") return;
      try {
        audit.record({
          at: startedAt,
          alias: parts.alias,
          // The caller's command, not `remoteScript`'s wrapper: the environment
          // re-exports and the `cd` prefix are how it ran, not what was asked.
          command: typeof spec.command === "string" ? spec.command : "",
          cwd: parts.remotePath,
          channel: "shell",
          origin: "shell",
          durationMs: Date.now() - startedAt,
          exitCode: typeof facts.exitCode === "number" ? facts.exitCode : null,
          timedOut: facts.timedOut === true,
          ...facts.error === void 0 ? {} : { error: facts.error },
          ...sessionId === void 0 ? {} : { sessionId }
        });
      } catch {
      }
    };
    const cap = windowCap(spec);
    const stdout = makeWindow(cap);
    const stderr = makeWindow(cap);
    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let killedByUs = false;
    let providerFailure;
    let record;
    let stream;
    let timer;
    let killGrace;
    let stdoutOffset = 0;
    let stderrOffset = 0;
    let resultPromise;
    let resolveDone;
    const done = new Promise((resolve) => {
      resolveDone = resolve;
    });
    const release = () => {
      if (timer !== void 0) clearTimeout(timer);
      if (killGrace !== void 0) clearTimeout(killGrace);
      spec.signal?.removeEventListener?.("abort", onAbort);
      if (record !== void 0) {
        record.inFlight -= 1;
        record.idleAt = Date.now();
      }
    };
    const settleWith = (code, signalName) => {
      if (settled) return;
      settled = true;
      stdout.push(outDecoder.end());
      stderr.push(errDecoder.end());
      proc.exitCode = typeof code === "number" ? code : null;
      proc.signal = typeof signalName === "string" && signalName !== "" ? signalName : killedByUs ? "KILL" : null;
      proc.status = killedByUs || proc.signal !== null ? "killed" : "completed";
      if (stream !== void 0) auditRun({ exitCode: proc.exitCode, timedOut });
      release();
      resolveDone();
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      providerFailure = error;
      let detail = "unprintable provider failure";
      try {
        detail = String(error?.message ?? error);
      } catch {
      }
      stdout.push(outDecoder.end());
      stderr.push(`${errDecoder.end()}ssh exec failed before reporting an outcome: ${detail}`);
      proc.status = "killed";
      if (stream !== void 0) auditRun({ exitCode: null, timedOut, error: detail });
      release();
      resolveDone();
    };
    const requestTermination = () => {
      if (stream !== void 0) {
        try {
          stream.signal("KILL");
        } catch {
        }
        try {
          stream.close();
        } catch {
        }
      }
      if (killGrace === void 0) {
        killGrace = setTimeout(() => {
          if (settled || record === void 0) return;
          record.broken = true;
          this.engine.closeRecord(parts.alias, record);
        }, KILL_GRACE_MS);
        if (typeof killGrace.unref === "function") killGrace.unref();
      }
    };
    function onAbort() {
      aborted = true;
      kill();
    }
    function kill() {
      if (proc.status !== "running") return false;
      killedByUs = true;
      proc.status = "killed";
      requestTermination();
      return true;
    }
    const proc = {
      status: "running",
      exitCode: null,
      signal: null,
      observed: { stdout, stderr },
      done,
      readOutput: () => {
        const out = stdout.readFrom(stdoutOffset);
        const err = stderr.readFrom(stderrOffset);
        stdoutOffset = out.nextOffset;
        stderrOffset = err.nextOffset;
        const separator = out.text.length > 0 && !out.text.endsWith("\n") ? "\n" : "";
        return {
          delta: out.text + (err.text.length > 0 ? `${separator}[stderr]
${err.text}` : ""),
          lossy: out.lossy || err.lossy
        };
      },
      kill,
      result: () => {
        resultPromise ??= done.then(() => {
          if (providerFailure !== void 0) throw providerFailure;
          return {
            exitCode: proc.exitCode,
            signal: proc.signal,
            timedOut,
            aborted: aborted && !timedOut,
            timeoutMs: spec.timeoutMs,
            stdout: stdout.final(),
            stderr: stderr.final()
          };
        });
        return resultPromise;
      }
    };
    if (spec.onExpiry === "kill") {
      const budget = Number.isFinite(spec.timeoutMs) && spec.timeoutMs > 0 ? spec.timeoutMs : 12e4;
      timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, budget);
      if (typeof timer.unref === "function") timer.unref();
    }
    if (spec.signal !== void 0 && spec.signal !== null) {
      spec.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      record = await this.engine.acquire(parts.alias);
    } catch (error) {
      fail(error);
      return proc;
    }
    record.idleAt = Date.now();
    record.inFlight += 1;
    if (proc.status !== "running") {
      if (!settled) settleWith(null, null);
      return proc;
    }
    try {
      stream = await new Promise((resolve, reject) => {
        record.client.exec(script, channelExecOptions(record), (error, channel) => {
          if (error !== void 0 && error !== null) reject(error);
          else resolve(channel);
        });
      });
    } catch (error) {
      fail(error);
      return proc;
    }
    if (proc.status !== "running") {
      requestTermination();
    }
    stream.on("data", (chunk) => {
      stdout.push(outDecoder.write(chunk));
    });
    stream.stderr.on("data", (chunk) => {
      stderr.push(errDecoder.write(chunk));
    });
    stream.on("close", (code, signalName) => {
      if (settled) return;
      if (!killedByUs && code == null && (signalName === null || signalName === void 0)) {
        fail(new Error("ssh-workspace: the SSH connection dropped before the command reported an exit status"));
        return;
      }
      settleWith(code, signalName);
    });
    stream.on("error", (error) => {
      fail(error);
    });
    stream.end(spec.stdin !== void 0 ? String(spec.stdin) : void 0);
    this.logger?.debug?.(`ssh-workspace: exec on ${parts.alias} in ${parts.remotePath}`);
    return proc;
  }
}
function installRemoteShell(ctx, options) {
  const target = ctx.get("shell");
  if (target === void 0 || target === null) return void 0;
  if (target[INSTALLED] !== void 0) return target[INSTALLED];
  const originalExecute = target.execute;
  if (typeof originalExecute !== "function") {
    throw new Error("ssh-workspace: the mounted ctx.shell service has no execute() to wrap");
  }
  const local = originalExecute.bind(target);
  const router = new RemoteShellRouter(options);
  let sessions;
  try {
    sessions = typeof ctx.get === "function" ? ctx.get("sessions") : void 0;
  } catch {
    sessions = void 0;
  }
  const execute = function(spec) {
    const target2 = resolveShellExecutionTarget(spec, {
      sessionCwd: sessionCwdOfSpec(spec, sessions),
      isLocalPassthrough: (candidate) => options.passthrough?.matches?.(candidate) === true
    });
    if (target2.kind === "remote") {
      const routed = { ...spec, workdir: target2.workdir };
      learnCaptureSpelling(routed.workdir, {
        generationOf: (alias) => options.engine?.generationOf?.(alias)?.generation ?? 0
      });
      return router.execute(routed);
    }
    return local(spec);
  };
  Object.defineProperty(target, "execute", { value: execute, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(target, INSTALLED, { value: router, writable: false, configurable: true, enumerable: false });
  options.logger?.info?.("ssh-workspace: took over ctx.shell for ssh:// workdirs");
  return router;
}
function uninstallRemoteShell(target) {
  if (target === void 0 || target === null) return;
  if (target[INSTALLED] === void 0) return;
  if (Object.hasOwn(target, "execute")) delete target.execute;
  delete target[INSTALLED];
}
export {
  INSTALLED,
  installRemoteShell,
  resolveShellExecutionTarget,
  uninstallRemoteShell
};
