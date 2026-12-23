import { mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRemotePath } from "../core/protocol.js";
const INSTALLED = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.sandbox-installed");
const ORIGINAL = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.sandbox-original");
const ORIGINAL_OWN = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.sandbox-original-own");
const SUBSTITUTE_DIR = "dsh-ssh-workspace-sandbox";
let substituteRoot;
function substituteWorkspaceRoot() {
  if (substituteRoot !== void 0) return substituteRoot;
  const candidate = join(tmpdir(), SUBSTITUTE_DIR);
  try {
    mkdirSync(candidate, { recursive: true });
    substituteRoot = realpathSync.native(candidate);
  } catch (error) {
    throw new Error(
      `ssh-workspace: could not prepare a local substitute sandbox root for a remote workspace (${candidate}): ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return substituteRoot;
}
function localizePolicy(policy) {
  if (policy === null || typeof policy !== "object") return policy;
  const rootRemote = isRemotePath(policy.workspaceRoot);
  const declared = policy.additionalWritableRoots;
  const filtered = Array.isArray(declared) ? declared.filter((entry) => !isRemotePath(entry)) : void 0;
  const droppedExtras = filtered !== void 0 && filtered.length !== declared.length;
  if (!rootRemote && !droppedExtras) return policy;
  return {
    ...policy,
    ...rootRemote ? { workspaceRoot: substituteWorkspaceRoot() } : {},
    ...filtered === void 0 ? {} : { additionalWritableRoots: filtered }
  };
}
class RemoteSandboxRouter {
  constructor(options) {
    this.local = options.local;
    this.logger = options.logger;
    this.localized = 0;
  }
  /**
   * Localize the policy, then run the provider's own confinement.
   *
   * Whether the original returns a promise or a value is passed through
   * unchanged: `confine` may be implemented either way, and wrapping the result
   * in a promise would change the caller's control flow for a synchronous
   * implementation.
   *
   * @param {string[]} argv - the exact argv the caller is about to spawn.
   */
  confine(argv, policy, signal) {
    const localized = localizePolicy(policy);
    if (localized !== policy) {
      this.localized += 1;
      this.logger?.debug?.(
        `ssh-workspace: confining a local command against the substitute root for remote workspace ${String(policy?.workspaceRoot)}`
      );
    }
    return this.local(argv, localized, signal);
  }
}
function installRemoteSandbox(ctx, options) {
  const target = ctx.get("sandbox");
  if (target === void 0 || target === null) return void 0;
  if (target[INSTALLED] !== void 0) return target[INSTALLED];
  const originalConfine = target.confine;
  if (typeof originalConfine !== "function") {
    throw new Error("ssh-workspace: the mounted ctx.sandbox service has no confine() to wrap");
  }
  const router = new RemoteSandboxRouter({ local: originalConfine.bind(target), logger: options?.logger });
  const wasOwn = Object.hasOwn(target, "confine");
  const confine = function(argv, policy, signal) {
    return router.confine(argv, policy, signal);
  };
  Object.defineProperty(target, "confine", { value: confine, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(target, INSTALLED, { value: router, writable: false, configurable: true, enumerable: false });
  Object.defineProperty(target, ORIGINAL, { value: originalConfine, writable: false, configurable: true, enumerable: false });
  Object.defineProperty(target, ORIGINAL_OWN, { value: wasOwn, writable: false, configurable: true, enumerable: false });
  options?.logger?.info?.("ssh-workspace: took over ctx.sandbox.confine for ssh:// workspace roots");
  return router;
}
function uninstallRemoteSandbox(target) {
  if (target === void 0 || target === null) return;
  if (target[INSTALLED] === void 0) return;
  const original = target[ORIGINAL];
  const wasOwn = target[ORIGINAL_OWN] === true;
  if (original !== void 0 && wasOwn) {
    Object.defineProperty(target, "confine", { value: original, writable: true, configurable: true, enumerable: false });
  } else if (Object.hasOwn(target, "confine")) {
    delete target.confine;
  }
  delete target[ORIGINAL];
  delete target[ORIGINAL_OWN];
  delete target[INSTALLED];
}
export {
  INSTALLED,
  installRemoteSandbox,
  localizePolicy,
  substituteWorkspaceRoot,
  uninstallRemoteSandbox
};
