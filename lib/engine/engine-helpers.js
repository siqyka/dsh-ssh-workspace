import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { requirePeer } from "../core/peers.js";
import { positive } from "../core/shared.js";
let createAgentImpl;
let ssh2LoadError;
try {
  createAgentImpl = requirePeer("ssh2", { kind: "dependency" }).createAgent;
} catch (error) {
  ssh2LoadError = error;
}
const DEFAULTS = {
  idleTimeoutMs: 30 * 6e4,
  connectTimeoutMs: 15e3,
  keepaliveIntervalMs: 15e3,
  keepaliveCountMax: 3,
  sweepIntervalMs: 6e4,
  sftpOpenTimeoutMs: 15e3,
  sftpOperationTimeoutMs: 3e4
};
const tuningOf = positive;
function ftpCodeOf(error) {
  const code = error?.code;
  if (code === 2 || error?.message?.includes("No such file")) return "ENOENT";
  if (code === 4 || error?.message?.includes("Failure")) return "EIO";
  if (code === 3 || error?.message?.includes("Permission denied")) return "EACCES";
  if (typeof code === "string") return code;
  return "EIO";
}
function isTransportLossError(error) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /not connected|channel open failure|session termination/iu.test(message);
}
function channelExecOptions(record, extra = {}) {
  const options = { ...extra };
  if (record?.agentForward === true) options.agentForward = true;
  return options;
}
function runRemoteCommand(client, command, options) {
  const { budget, maxBytes, signal, started, agentForward } = options;
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve({
        outcome: {
          success: false,
          exitCode: null,
          timedOut: false,
          stdout: "",
          stderr: "",
          truncated: false,
          durationMs: Date.now() - started,
          error: "command aborted by the caller"
        },
        producedOutput: false
      });
      return;
    }
    const failSync = (error) => resolve({
      outcome: {
        success: false,
        exitCode: null,
        timedOut: false,
        stdout: "",
        stderr: "",
        truncated: false,
        durationMs: Date.now() - started,
        error: error instanceof Error ? error.message ?? String(error) : String(error),
        ...isTransportLossError(error) ? { transportLost: true } : {}
      },
      producedOutput: false
    });
    const wanted = agentForward === true ? { agentForward: true } : {};
    let forwardingRefused = false;
    const open = (openOptions, firstAttempt) => {
      let settledOpen = false;
      const settleOpen = (error, stream) => {
        if (settledOpen) return;
        settledOpen = true;
        if (error !== void 0 && error !== null) {
          if (firstAttempt && openOptions.agentForward === true && isAgentForwardingRefusal(error)) {
            forwardingRefused = true;
            open({}, false);
            return;
          }
          resolve({
            outcome: {
              success: false,
              exitCode: null,
              timedOut: false,
              stdout: "",
              stderr: "",
              truncated: false,
              durationMs: Date.now() - started,
              error: error.message ?? String(error),
              ...isTransportLossError(error) ? { transportLost: true } : {}
            },
            producedOutput: false
          });
          return;
        }
        const stdout = { decoder: new StringDecoder("utf8"), text: "", bytes: 0, truncated: false };
        const stderr = { decoder: new StringDecoder("utf8"), text: "", bytes: 0, truncated: false };
        let producedOutput = false;
        let timedOut = false;
        let settled = false;
        let detachAbort = () => {
        };
        const finish = (outcome) => {
          if (settled) return;
          settled = true;
          detachAbort();
          if (timer !== void 0) clearTimeout(timer);
          resolve({
            outcome: {
              ...outcome,
              stdout: finalizeOutput(stdout),
              stderr: finalizeOutput(stderr),
              truncated: stdout.truncated || stderr.truncated,
              durationMs: Date.now() - started,
              ...forwardingRefused ? { forwardingRefused: true } : {}
            },
            producedOutput
          });
        };
        const timer = budget > 0 ? setTimeout(() => {
          timedOut = true;
          try {
            stream.signal("KILL");
          } catch {
          }
          try {
            stream.close();
          } catch {
          }
          finish({
            success: false,
            exitCode: null,
            timedOut: true,
            error: `command timed out after ${budget} ms`
          });
        }, budget) : void 0;
        const abort = () => {
          try {
            stream.signal("KILL");
          } catch {
          }
          try {
            stream.close();
          } catch {
          }
          finish({
            success: false,
            exitCode: null,
            timedOut: false,
            error: "command aborted by the caller"
          });
        };
        signal?.addEventListener("abort", abort, { once: true });
        detachAbort = () => signal?.removeEventListener?.("abort", abort);
        stream.on("data", (chunk) => {
          if (chunk.length > 0) producedOutput = true;
          appendCapped(stdout, chunk, maxBytes);
        });
        stream.stderr.on("data", (chunk) => {
          if (chunk.length > 0) producedOutput = true;
          appendCapped(stderr, chunk, maxBytes);
        });
        stream.on("close", (code) => {
          finish({
            success: code === 0,
            exitCode: typeof code === "number" ? code : null,
            timedOut,
            ...typeof code !== "number" ? { error: "connection lost before the command reported an exit status", transportLost: true } : {}
          });
        });
        stream.on("error", (streamError) => {
          finish({
            success: false,
            exitCode: null,
            timedOut: false,
            error: streamError.message ?? String(streamError),
            ...isTransportLossError(streamError) ? { transportLost: true } : {}
          });
        });
      };
      try {
        client.exec(command, openOptions, settleOpen);
      } catch (error) {
        settledOpen = true;
        failSync(error);
      }
    };
    open(wanted, true);
  });
}
function isAgentForwardingRefusal(error) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /agent forwarding/u.test(message) && !/connection|socket|session channel|administratively prohibited/u.test(message);
}
function appendCapped(target, chunk, maxBytes) {
  if (target.truncated) return;
  const remaining = maxBytes - target.bytes;
  if (chunk.length > remaining) {
    target.text += target.decoder.write(chunk.subarray(0, Math.max(0, remaining)));
    target.text += target.decoder.end();
    target.text += "…[output truncated]";
    target.truncated = true;
    return;
  }
  target.bytes += chunk.length;
  target.text += target.decoder.write(chunk);
}
function finalizeOutput(target) {
  if (!target.truncated) target.text += target.decoder.end();
  return target.text;
}
function hostKeyTypeOf(blob) {
  if (!Buffer.isBuffer(blob) || blob.length < 8) return "unknown";
  const length = blob.readUInt32BE(0);
  if (length <= 0 || length > blob.length - 4) return "unknown";
  return blob.subarray(4, 4 + length).toString("utf8");
}
function hostKeyFingerprint(blob) {
  return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/u, "")}`;
}
function hostKeyMismatchError(alias, resolved, mismatch, cause) {
  const { recorded, presented } = mismatch;
  const where = `${resolved.user}@${resolved.host}:${resolved.port}`;
  const when = Number.isFinite(recorded.recordedAt) ? ` (recorded ${new Date(recorded.recordedAt).toISOString()})` : "";
  const error = new Error(
    `host ${JSON.stringify(alias)} (${where}): the server presented a different host key than the one recorded on first connect.
recorded: ${recorded.keyType} ${recorded.fingerprint}${when}
presented: ${presented.keyType} ${presented.fingerprint}
If this host was reinstalled or its key was legitimately rotated, use "forget host key" for this host in the remote-workspace panel and connect again. If you did not expect a key change, treat it as a possible man-in-the-middle and do not proceed.`,
    { cause }
  );
  error.fatal = true;
  error.kind = "hostkey";
  error.code = "hostKeyMismatch";
  error.mismatch = {
    alias,
    recorded: {
      keyType: recorded.keyType,
      fingerprint: recorded.fingerprint,
      ...Number.isFinite(recorded.recordedAt) ? { recordedAt: recorded.recordedAt } : {}
    },
    presented: {
      keyType: presented.keyType,
      fingerprint: presented.fingerprint
    }
  };
  return error;
}
function hostKeyUnpinnedError(alias, resolved, presented, cause) {
  const where = `${resolved.user}@${resolved.host}:${resolved.port}`;
  const error = new Error(
    `host ${JSON.stringify(alias)} (${where}): first connection — this host key has not been confirmed yet.
presented: ${presented.keyType} ${presented.fingerprint}
Verify this fingerprint (for example with "ssh-keygen -lf") against the remote host, confirm it in the remote-workspace panel, then connect again. Nothing was recorded and the connection was refused.`,
    { cause }
  );
  error.fatal = true;
  error.kind = "hostkey";
  error.code = "hostKeyUnpinned";
  error.unpinned = {
    alias,
    presented: {
      keyType: presented.keyType,
      fingerprint: presented.fingerprint
    }
  };
  return error;
}
function markOutcomeUnknown(error) {
  if (error !== null && typeof error === "object") error.outcome = "unknown";
  return error;
}
function resolveAgentPath(configured) {
  if (typeof configured === "string" && configured !== "") return configured;
  const sock = process.env.SSH_AUTH_SOCK;
  if (sock !== void 0 && sock !== "") return sock;
  if (process.platform === "win32") return "pageant";
  return void 0;
}
async function agentIsReachable(agentPath) {
  let agent;
  try {
    if (typeof createAgentImpl !== "function") throw ssh2LoadError ?? new Error("ssh-workspace: ssh2 is not available");
    agent = createAgentImpl(agentPath);
  } catch {
    return false;
  }
  if (typeof agent?.getIdentities !== "function") return false;
  return await new Promise((resolve) => {
    let settled = false;
    const done = (reachable) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(reachable);
    };
    const timer = setTimeout(() => done(false), 2e3);
    timer.unref?.();
    try {
      agent.getIdentities((error, keys) => done(error === void 0 || error === null ? Array.isArray(keys) : false));
    } catch {
      done(false);
    }
  });
}
export {
  DEFAULTS,
  agentIsReachable,
  channelExecOptions,
  ftpCodeOf,
  hostKeyFingerprint,
  hostKeyMismatchError,
  hostKeyTypeOf,
  hostKeyUnpinnedError,
  isAgentForwardingRefusal,
  isTransportLossError,
  markOutcomeUnknown,
  resolveAgentPath,
  runRemoteCommand,
  tuningOf
};
