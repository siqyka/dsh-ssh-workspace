const REMOTE_METHODS = [
  "resolve",
  "processPath",
  "processPathFromHostPath",
  "fileUrl",
  "contains",
  "stat",
  "lstat",
  "readText",
  "streamText",
  "readBytes",
  "readByteRange",
  "listDir",
  "writeText",
  "writeBytes",
  "editText",
  "patchText",
  "deleteFile",
  "moveFile",
  "watch"
];
const INSTALLED = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.installed");
const PATH_METHODS = /* @__PURE__ */ new Set(["resolve", "lstat"]);
function targetSpelling(value) {
  if (typeof value === "string") return value;
  return String(value?.targetKey ?? value?.displayPath ?? "");
}
function routingSpelling(name, args) {
  const first = args[0];
  const cwd = args[1]?.cwd;
  const cwdSpelling = typeof cwd === "string" ? cwd : "";
  if (PATH_METHODS.has(name)) {
    if (typeof first === "string" && first.startsWith("ssh://")) return first;
    if (cwdSpelling !== "") return cwdSpelling;
    return typeof first === "string" ? first : "";
  }
  const source = targetSpelling(first);
  if (name === "moveFile" && !source.startsWith("ssh://")) {
    const destination = targetSpelling(args[1]);
    if (destination.startsWith("ssh://")) return destination;
  }
  return source;
}
function originalMethodOf(target, proto) {
  const cache = /* @__PURE__ */ new Map();
  return (name) => {
    if (cache.has(name)) return cache.get(name);
    const fn = proto?.[name];
    const bound = typeof fn === "function" ? fn.bind(target) : void 0;
    cache.set(name, bound);
    return bound;
  };
}
function installRemoteFileSystem(ctx, options, RemoteFileSystemClass) {
  const target = ctx.get("fs");
  if (target === void 0 || target === null) return void 0;
  if (target[INSTALLED] !== void 0) {
    if (options.passthrough !== void 0) target[INSTALLED].passthrough = options.passthrough;
    return target[INSTALLED];
  }
  const proto = Object.getPrototypeOf(target);
  if (proto === null) throw new Error("ssh-workspace: the mounted ctx.fs service has no prototype to wrap");
  const original = originalMethodOf(target, proto);
  const router = new RemoteFileSystemClass({
    engine: options.engine,
    base: target,
    baseProto: proto,
    passthrough: options.passthrough
  });
  for (const name of REMOTE_METHODS) {
    const remote = router[name];
    if (typeof remote !== "function") continue;
    const local = original(name);
    if (local === void 0) {
      const fn2 = function(...args) {
        if (routingSpelling(name, args).startsWith("ssh://")) return remote.apply(router, args);
        throw new Error(`ssh-workspace: the mounted filesystem backend does not implement ${name}()`);
      };
      Object.defineProperty(target, name, { value: fn2, writable: true, configurable: true, enumerable: false });
      continue;
    }
    const fn = function(...args) {
      if (routingSpelling(name, args).startsWith("ssh://")) return remote.apply(router, args);
      return local.apply(null, args);
    };
    Object.defineProperty(target, name, { value: fn, writable: true, configurable: true, enumerable: false });
  }
  Object.defineProperty(target, INSTALLED, { value: router, writable: false, configurable: true, enumerable: false });
  return router;
}
function uninstallRemoteFileSystem(target) {
  if (target === void 0 || target === null) return;
  if (target[INSTALLED] === void 0) return;
  for (const name of REMOTE_METHODS) {
    if (Object.hasOwn(target, name)) delete target[name];
  }
  delete target[INSTALLED];
}
export {
  INSTALLED,
  PATH_METHODS,
  REMOTE_METHODS,
  installRemoteFileSystem,
  routingSpelling,
  uninstallRemoteFileSystem
};
