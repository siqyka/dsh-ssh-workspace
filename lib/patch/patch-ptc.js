import { substituteWorkspaceRoot } from "./patch-sandbox.js";
import { isRemotePath } from "../core/protocol.js";
const INSTALLED = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.ptc-installed");
const ORIGINAL = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.ptc-original");
const ORIGINAL_OWN = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.ptc-original-own");
class RemotePtcRouter {
  constructor(options) {
    this.local = options.local;
    this.logger = options.logger;
    this.localized = 0;
  }
  /**
   * Resolve the spec, then make sure its cwd is a directory the worker can
   * actually enter on this machine.
   *
   * @returns {object} the provider's spec, with a localized cwd when needed.
   */
  resolve(request) {
    const spec = this.local(request);
    if (spec === null || typeof spec !== "object") return spec;
    const cwd = spec.cwd;
    if (!isRemotePath(cwd)) return spec;
    const localized = substituteWorkspaceRoot();
    this.localized += 1;
    this.logger?.debug?.(
      `ssh-workspace: evaluating a PTC program for remote cwd ${JSON.stringify(cwd)} from the local substitute root ${JSON.stringify(localized)}`
    );
    return { ...spec, cwd: localized };
  }
}
function installRemotePtc(ctx, options) {
  const target = ctx.get("ptcRuntime");
  if (target === void 0 || target === null) return void 0;
  if (target[INSTALLED] !== void 0) return target[INSTALLED];
  const originalResolve = target.resolve;
  if (typeof originalResolve !== "function") {
    throw new Error("ssh-workspace: the mounted ctx.ptcRuntime service has no resolve() to wrap");
  }
  const router = new RemotePtcRouter({ local: originalResolve.bind(target), logger: options?.logger });
  const wasOwn = Object.hasOwn(target, "resolve");
  const resolve = function(request) {
    return router.resolve(request);
  };
  Object.defineProperty(target, "resolve", { value: resolve, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(target, INSTALLED, { value: router, writable: false, configurable: true, enumerable: false });
  Object.defineProperty(target, ORIGINAL, { value: originalResolve, writable: false, configurable: true, enumerable: false });
  Object.defineProperty(target, ORIGINAL_OWN, { value: wasOwn, writable: false, configurable: true, enumerable: false });
  options?.logger?.info?.("ssh-workspace: took over ctx.ptcRuntime.resolve for ssh:// working directories");
  return router;
}
function uninstallRemotePtc(target) {
  if (target === void 0 || target === null) return;
  if (target[INSTALLED] === void 0) return;
  const original = target[ORIGINAL];
  const wasOwn = target[ORIGINAL_OWN] === true;
  if (original !== void 0 && wasOwn) {
    Object.defineProperty(target, "resolve", { value: original, writable: true, configurable: true, enumerable: false });
  } else if (Object.hasOwn(target, "resolve")) {
    delete target.resolve;
  }
  delete target[ORIGINAL];
  delete target[ORIGINAL_OWN];
  delete target[INSTALLED];
}
export {
  INSTALLED,
  installRemotePtc,
  uninstallRemotePtc
};
