import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../core/atomic-write.js";
const VAULT_SERVICE = "dsh-ssh-workspace";
const VAULT_ACCOUNT = "master-key";
const VAULT_UNAVAILABLE = "VAULT_UNAVAILABLE";
const VAULT_ERROR = "VAULT_ERROR";
const KEY_BYTES = 32;
const COMMAND_TIMEOUT_MS = 15e3;
class SecretVaultError extends Error {
  constructor(message, code = VAULT_ERROR) {
    super(message);
    this.name = "SecretVaultError";
    this.code = code;
  }
}
function platformVaultBackends() {
  return { win32: "windows-dpapi", darwin: "macos-keychain", linux: "linux-libsecret" };
}
function assertKey(value) {
  if (!Buffer.isBuffer(value) || value.length !== KEY_BYTES) {
    throw new SecretVaultError(`vault key must be ${KEY_BYTES} bytes`, VAULT_ERROR);
  }
}
function spawnFailure(result, backend) {
  const error = result?.error;
  if (error !== void 0 && error !== null) {
    const timedOut = error.code === "ETIMEDOUT" || error.code === "ETIME";
    return new SecretVaultError(`${backend}: command ${timedOut ? "timed out" : "could not run"} (${String(error.code ?? "unknown")})`, VAULT_ERROR);
  }
  return new SecretVaultError(`${backend}: command exited with status ${String(result?.status)}`, VAULT_ERROR);
}
function runCommand(adapter, spec) {
  let result;
  try {
    result = adapter.runner({ timeoutMs: COMMAND_TIMEOUT_MS, ...spec });
  } catch (error) {
    const code = error?.code === void 0 ? "runner threw" : String(error.code);
    throw new SecretVaultError(`${adapter.backend}: command could not run (${code})`, VAULT_ERROR);
  }
  if (result === null || typeof result !== "object") {
    throw new SecretVaultError(`${adapter.backend}: command returned no result`, VAULT_ERROR);
  }
  if (result.error !== void 0 && result.error !== null) throw spawnFailure(result, adapter.backend);
  return result;
}
function keyFromOutput(output, backend) {
  const text = typeof output === "string" ? output.trim() : "";
  if (text === "") return void 0;
  const key = Buffer.from(text, "base64");
  if (key.length !== KEY_BYTES) {
    throw new SecretVaultError(`${backend}: the stored vault value is not a ${KEY_BYTES}-byte key`, VAULT_ERROR);
  }
  return key;
}
function spawnCommandRunner({ command, args, input, timeoutMs = COMMAND_TIMEOUT_MS }) {
  const result = spawnSync(command, args, {
    input: input === void 0 ? void 0 : input,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error
  };
}
const DPAPI_PROTECT_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "Add-Type -AssemblyName System.Security",
  "$raw=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())",
  "$blob=[System.Security.Cryptography.ProtectedData]::Protect($raw,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "[Console]::Out.Write([Convert]::ToBase64String($blob))"
].join("; ");
const DPAPI_UNPROTECT_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "Add-Type -AssemblyName System.Security",
  "$blob=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())",
  "$raw=[System.Security.Cryptography.ProtectedData]::Unprotect($blob,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "[Console]::Out.Write([Convert]::ToBase64String($raw))"
].join("; ");
function createWindowsDpapiVault(options = {}) {
  const backend = "windows-dpapi";
  const runner = options.runner ?? spawnCommandRunner;
  const dataDir = options.dataDir ?? defaultDataDir();
  const blobPath = join(dataDir, "vault", "dpapi.bin");
  const powershell = (script, input) => runCommand({ backend, runner }, {
    command: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", script],
    input
  });
  return {
    backend,
    available() {
      try {
        const result = runCommand({ backend, runner }, {
          command: "powershell.exe",
          args: ["-NoProfile", "-NonInteractive", "-Command", "exit 0"]
        });
        return result.status === 0 ? { ok: true, backend } : { ok: false, backend, reason: "PowerShell is not available" };
      } catch (error) {
        return { ok: false, backend, reason: error instanceof Error ? error.message : "PowerShell probe failed" };
      }
    },
    get() {
      if (!existsSync(blobPath)) return void 0;
      const blob = readFileSync(blobPath, "utf8").trim();
      if (blob === "") throw new SecretVaultError(`${backend}: the protected blob file is empty`, VAULT_ERROR);
      const result = powershell(DPAPI_UNPROTECT_SCRIPT, `${blob}
`);
      if (result.status !== 0) throw spawnFailure(result, backend);
      return keyFromOutput(result.stdout, backend);
    },
    set(key) {
      assertKey(key);
      const result = powershell(DPAPI_PROTECT_SCRIPT, `${key.toString("base64")}
`);
      if (result.status !== 0) throw spawnFailure(result, backend);
      const blob = typeof result.stdout === "string" ? result.stdout.trim() : "";
      if (blob === "") throw new SecretVaultError(`${backend}: DPAPI returned no protected value`, VAULT_ERROR);
      mkdirSync(dirname(blobPath), { recursive: true, mode: 448 });
      writeFileAtomic(blobPath, `${blob}
`, { mode: 384 });
    },
    delete() {
      rmSync(blobPath, { force: true });
    }
  };
}
function createMacKeychainVault(options = {}) {
  const backend = "macos-keychain";
  const runner = options.runner ?? spawnCommandRunner;
  const security = (args, input) => runCommand({ backend, runner }, { command: "security", args, input });
  const target = ["-s", VAULT_SERVICE, "-a", VAULT_ACCOUNT];
  return {
    backend,
    available() {
      try {
        const result = security(["list-keychains"]);
        return result.status === 0 ? { ok: true, backend } : { ok: false, backend, reason: "the security command is not available" };
      } catch (error) {
        return { ok: false, backend, reason: error instanceof Error ? error.message : "Keychain probe failed" };
      }
    },
    get() {
      const result = security(["find-generic-password", ...target, "-w"]);
      if (result.status === 44) return void 0;
      if (result.status !== 0) throw spawnFailure(result, backend);
      return keyFromOutput(result.stdout, backend);
    },
    set(key) {
      assertKey(key);
      const value = key.toString("base64");
      const line = `add-generic-password -U -s ${VAULT_SERVICE} -a ${VAULT_ACCOUNT} -w "${value}"
`;
      const result = security(["-i"], line);
      if (result.status !== 0) throw spawnFailure(result, backend);
    },
    delete() {
      const result = security(["delete-generic-password", ...target]);
      if (result.status !== 0 && result.status !== 44) throw spawnFailure(result, backend);
    }
  };
}
const SECRET_TOOL_ARGS = ["service", VAULT_SERVICE];
function createLinuxLibsecretVault(options = {}) {
  const backend = "linux-libsecret";
  const runner = options.runner ?? spawnCommandRunner;
  const secretTool = (args, input) => runCommand({ backend, runner }, { command: "secret-tool", args, input });
  return {
    backend,
    available() {
      try {
        const result = runCommand({ backend, runner }, {
          command: "sh",
          args: ["-c", "command -v secret-tool >/dev/null 2>&1"]
        });
        return result.status === 0 ? { ok: true, backend } : { ok: false, backend, reason: "secret-tool (libsecret) is not installed" };
      } catch (error) {
        return { ok: false, backend, reason: error instanceof Error ? error.message : "libsecret probe failed" };
      }
    },
    get() {
      const result = secretTool(["lookup", ...SECRET_TOOL_ARGS]);
      if (result.status !== 0) {
        if (typeof result.stderr !== "string" || result.stderr.trim() === "") return void 0;
        throw spawnFailure(result, backend);
      }
      return keyFromOutput(result.stdout, backend);
    },
    set(key) {
      assertKey(key);
      const result = secretTool(["store", "--label", "DSH SSH workspace master key", ...SECRET_TOOL_ARGS], `${key.toString("base64")}
`);
      if (result.status !== 0) throw spawnFailure(result, backend);
    },
    delete() {
      const result = secretTool(["clear", ...SECRET_TOOL_ARGS]);
      if (result.status !== 0 && result.status !== 1) throw spawnFailure(result, backend);
    }
  };
}
function unsupportedVault(platform) {
  const backend = `${platform}-unsupported`;
  const refuse = () => {
    throw new SecretVaultError(`${backend}: no OS credential vault adapter on this platform`, VAULT_UNAVAILABLE);
  };
  return {
    backend,
    available() {
      return { ok: false, backend, reason: `no OS credential vault adapter for platform ${platform}` };
    },
    get: refuse,
    set: refuse,
    delete: refuse
  };
}
function defaultDataDir() {
  const home = process.env.DSH_HOME;
  return join(typeof home === "string" && home !== "" ? home : join(homedir(), ".dsh"), "dsh-ssh-workspace");
}
function createSecretVault(options = {}) {
  const platform = options.platform ?? process.platform;
  const dataDir = options.dataDir ?? defaultDataDir();
  if (platform === "win32") return createWindowsDpapiVault({ ...options, dataDir });
  if (platform === "darwin") return createMacKeychainVault(options);
  if (platform === "linux") return createLinuxLibsecretVault(options);
  return unsupportedVault(platform);
}
function defaultVaultFactory(deps = {}) {
  return createSecretVault(deps);
}
export {
  SecretVaultError,
  VAULT_ACCOUNT,
  VAULT_ERROR,
  VAULT_SERVICE,
  VAULT_UNAVAILABLE,
  createLinuxLibsecretVault,
  createMacKeychainVault,
  createSecretVault,
  createWindowsDpapiVault,
  defaultVaultFactory,
  platformVaultBackends,
  spawnCommandRunner
};
