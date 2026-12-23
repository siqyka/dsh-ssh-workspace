import { isRemotePath } from "../core/protocol.js";
import { SHAPE_STATE, detectHostGeneration, probeShape } from "../core/host-shapes.js";
const WORKAROUND_ID = "UPSTREAM-1-working-directory-isAbsolute";
const RELAXED_KEY = "workingDirectory";
const UPSTREAM_FIX = Object.freeze({
  id: WORKAROUND_ID,
  package: "@deepseek-ai/dsh-working-directory",
  file: "lib/index.js",
  defect: "const directorySchema = z$1.string().min(1).refine(isAbsolute).nullable()",
  fix: "const directorySchema = z$1.string().min(1).refine((value) => isAbsolute(value)).nullable()",
  reason: "refine(isAbsolute) captures the predicate as a VALUE; the plugin patches the ESM BINDING only",
  removeWhen: "the registered schema accepts an ssh:// value on its own (this module then installs nothing)",
  runbook: "docs/upstream-workarounds.md"
});
const DISABLE_ENV = "DSH_SSH_WORKSPACE_DISABLE_UPSTREAM_WORKAROUNDS";
const RELAXED_SCHEMA = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.projection.schema");
const RELAXED_REGISTRY = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.projection.registry");
const REMOTE_PROBE = "ssh://upstream-probe/absolute/path";
function workaroundsDisabled(env = process.env) {
  const raw = env?.[DISABLE_ENV];
  if (raw === void 0 || raw === null) return false;
  return /^(?:1|true|yes|on)$/iu.test(String(raw).trim());
}
function acceptsRemotePath(schema) {
  if (schema === null || typeof schema !== "object") return false;
  if (typeof schema.parse !== "function") return false;
  try {
    schema.parse(REMOTE_PROBE);
    return true;
  } catch {
    return false;
  }
}
function acceptsByReadingBinding(schema) {
  let accepted = false;
  const observed = observePathBindingReads(() => {
    try {
      accepted = schema.parse(REMOTE_PROBE) === REMOTE_PROBE;
    } catch {
      accepted = false;
    }
  });
  if (observed === void 0) return accepted;
  return accepted && observed;
}
function isRelaxed(schema) {
  return schema !== null && typeof schema === "object" && schema[RELAXED_SCHEMA] === true;
}
const PROBE = Object.freeze({
  /** The Host's own schema accepts an `ssh://` value: the workaround is obsolete. */
  fixed: "fixed",
  /** The Host's schema still rejects it: the workaround is doing its job. */
  broken: "broken",
  /** The unit has not registered yet — normal on a reload; `register` will catch it. */
  pending: "pending",
  /** This plugin already relaxed the schema in another context of this process. */
  already: "already",
  /** The registry does not look the way this probe needs. It CANNOT judge. */
  unprobeable: "unprobeable",
  /** The operator asked for the workarounds to be skipped. */
  disabled: "disabled"
});
function relaxSchema(schema) {
  if (schema === void 0 || schema === null) return schema;
  if (schema[RELAXED_SCHEMA] === true) return schema;
  if (typeof schema.parse !== "function") return schema;
  if (acceptsRemotePath(schema) && acceptsByReadingBinding(schema)) return schema;
  const relaxed = Object.create(schema);
  Object.defineProperty(relaxed, RELAXED_SCHEMA, { value: true, enumerable: false });
  Object.defineProperty(relaxed, "parse", {
    value: function parse(value) {
      if (isRemotePath(value)) return value;
      return schema.parse(value);
    },
    writable: true,
    configurable: true,
    enumerable: false
  });
  return relaxed;
}
function relaxDefinition(definition) {
  if (definition === null || typeof definition !== "object") return definition;
  if (definition.key !== RELAXED_KEY) return definition;
  const wire = definition.wire;
  const hasWire = wire !== null && typeof wire === "object";
  const stateSchema = relaxSchema(definition.stateSchema);
  const viewSchema = hasWire ? relaxSchema(wire.viewSchema) : void 0;
  const stateChanged = stateSchema !== definition.stateSchema;
  const wireChanged = hasWire && viewSchema !== wire.viewSchema;
  if (!stateChanged && !wireChanged) return definition;
  return {
    ...definition,
    stateSchema,
    wire: hasWire ? { ...wire, viewSchema } : wire
  };
}
function registeredDefinition(registry) {
  const detected = detectHostGeneration(registry);
  if (detected.generation === SHAPE_STATE.unprobeable || detected.registryKey === void 0) return void 0;
  const def = registry[detected.registryKey].get(RELAXED_KEY)?.def;
  return def !== null && typeof def === "object" ? def : void 0;
}
function probeUpstream(registry) {
  const legacy = probeShape("sessionProjections.registrations", registry).state === SHAPE_STATE.ok;
  if (!legacy) {
    const modern = probeShape("sessionProjections.viewCells", registry);
    if (modern.state !== SHAPE_STATE.ok) {
      return {
        state: PROBE.unprobeable,
        detail: "the projection registry exposes neither a `registrations` nor a `viewCells` Map, so the workingDirectory schema cannot be inspected"
      };
    }
  }
  const def = registeredDefinition(registry);
  if (def === void 0) {
    return {
      state: PROBE.pending,
      detail: "the workingDirectory unit is not registered yet; the register wrapper will relax it on arrival"
    };
  }
  const wire = def.wire;
  const candidates = [def.stateSchema, wire !== null && typeof wire === "object" ? wire.viewSchema : void 0].filter((schema) => schema !== void 0 && schema !== null);
  if (candidates.length === 0) {
    return {
      state: PROBE.unprobeable,
      detail: legacy ? "the registered workingDirectory unit carries neither a stateSchema nor a viewSchema" : "the registered workingDirectory unit carries no wire.viewSchema"
    };
  }
  if (candidates.some(isRelaxed)) {
    return { state: PROBE.already, detail: "this process already relaxed the workingDirectory schema" };
  }
  if (candidates.every((schema) => acceptsRemotePath(schema) && acceptsByReadingBinding(schema))) {
    return {
      state: PROBE.fixed,
      detail: "the Host's own workingDirectory schema accepts an ssh:// value and reads the isAbsolute binding at call time"
    };
  }
  const stillCaptured = candidates.filter((schema) => acceptsRemotePath(schema)).length;
  if (stillCaptured > 0) {
    return {
      state: PROBE.broken,
      detail: "the workingDirectory schema accepts an ssh:// value only because it captured this plugin's patched isAbsolute; it still holds the predicate as a value, so the defect remains"
    };
  }
  return {
    state: PROBE.broken,
    detail: "the Host's workingDirectory schema still rejects an ssh:// value"
  };
}
function relaxRegistered(registry) {
  const def = registeredDefinition(registry);
  if (def === void 0) return false;
  const stateSchema = relaxSchema(def.stateSchema);
  if (stateSchema !== def.stateSchema) def.stateSchema = stateSchema;
  const wire = def.wire;
  if (wire !== null && typeof wire === "object") {
    const viewSchema = relaxSchema(wire.viewSchema);
    if (viewSchema !== wire.viewSchema) wire.viewSchema = viewSchema;
  }
  return true;
}
function installProjectionRelaxation(ctx, { logger, env = process.env } = {}) {
  const registry = ctx?.get?.("sessionProjections") ?? ctx?.sessionProjections;
  if (registry === void 0 || registry === null) return void 0;
  const existing = registry[RELAXED_REGISTRY];
  if (existing !== void 0) return existing;
  const installed = {
    id: WORKAROUND_ID,
    enabled: false,
    relaxedInPlace: false,
    upstreamFixed: false,
    probe: PROBE.disabled,
    detail: "",
    dispose: () => {
    }
  };
  Object.defineProperty(registry, RELAXED_REGISTRY, {
    value: installed,
    writable: false,
    configurable: true,
    enumerable: false
  });
  if (workaroundsDisabled(env)) {
    installed.probe = PROBE.disabled;
    installed.detail = `skipped by ${DISABLE_ENV}`;
    logger?.warn?.(`ssh-workspace: ${WORKAROUND_ID} is disabled by ${DISABLE_ENV}; a stored ssh:// session will fail to load its history`);
    return installed;
  }
  installed.enabled = true;
  const judged = probeUpstream(registry);
  installed.probe = judged.state;
  installed.detail = judged.detail;
  if (judged.state === PROBE.fixed) {
    installed.upstreamFixed = true;
    logger?.info?.(`ssh-workspace: ${WORKAROUND_ID} is no longer needed — ${judged.detail}, so nothing was patched; this workaround can be deleted (see ${UPSTREAM_FIX.runbook})`);
    return installed;
  }
  installed.relaxedInPlace = relaxRegistered(registry);
  const originalRegister = registry.register;
  if (typeof originalRegister === "function") {
    const wrapped = function register(definition) {
      return originalRegister.call(this, relaxDefinition(definition));
    };
    Object.defineProperty(registry, "register", {
      value: wrapped,
      writable: true,
      configurable: true,
      enumerable: false
    });
    installed.dispose = () => {
      if (registry.register === wrapped) delete registry.register;
    };
  }
  if (judged.state === PROBE.unprobeable) {
    logger?.warn?.(`ssh-workspace: ${WORKAROUND_ID} could not judge this Host (${judged.detail}); the relaxation was installed as a precaution, but re-check it after the next DSH upgrade`);
  } else if (installed.relaxedInPlace) {
    logger?.info?.(`ssh-workspace: relaxed the ${RELAXED_KEY} projection schema so an ssh:// cwd validates (${WORKAROUND_ID})`);
  } else if (typeof originalRegister === "function") {
    logger?.debug?.(`ssh-workspace: ${RELAXED_KEY} is not registered yet; its schema will be relaxed when it is`);
  }
  return installed;
}
function uninstallProjectionRelaxation(ctx) {
  const registry = ctx?.get?.("sessionProjections") ?? ctx?.sessionProjections;
  const installed = registry?.[RELAXED_REGISTRY];
  if (installed === void 0) return;
  installed.dispose();
  delete registry[RELAXED_REGISTRY];
}
const BRIDGE = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.fs-shim");
function observePathBindingReads(run) {
  const state = globalThis[BRIDGE];
  const patches = state === void 0 ? [] : Array.isArray(state.pathPatches) ? state.pathPatches : [];
  let observed = false;
  const restore = [];
  for (const entry of patches) {
    const surface = entry.surface;
    if (surface === void 0 || surface === null) continue;
    const current = surface.isAbsolute;
    if (typeof current !== "function") continue;
    restore.push({ surface, current });
    surface.isAbsolute = function isAbsolute(candidate) {
      observed = true;
      return current(candidate);
    };
  }
  if (restore.length === 0) {
    run();
    return void 0;
  }
  try {
    if (typeof state.republish === "function") state.republish();
    run();
  } finally {
    for (const { surface, current } of restore) surface.isAbsolute = current;
    if (typeof state.republish === "function") state.republish();
  }
  return observed;
}
function withOriginalPathBindings(run) {
  const state = globalThis[BRIDGE];
  const patches = state === void 0 ? [] : Array.isArray(state.pathPatches) ? state.pathPatches : [];
  const restore = [];
  for (const entry of patches) {
    const surface = entry.surface;
    if (surface === void 0 || surface === null) continue;
    if (typeof entry.isAbsolute !== "function") continue;
    restore.push({ surface, patched: surface.isAbsolute });
    surface.isAbsolute = entry.isAbsolute;
  }
  try {
    if (typeof state?.republish === "function") state.republish();
    run();
  } finally {
    for (const { surface, patched } of restore) surface.isAbsolute = patched;
    if (typeof state?.republish === "function") state.republish();
  }
}
function acceptsWithoutOurPatch(schema, remoteProbe) {
  let accepted = false;
  withOriginalPathBindings(() => {
    try {
      accepted = schema.parse(remoteProbe) === remoteProbe;
    } catch {
      accepted = false;
    }
  });
  return accepted;
}
export {
  BRIDGE,
  DISABLE_ENV,
  PROBE,
  RELAXED_KEY,
  UPSTREAM_FIX,
  WORKAROUND_ID,
  acceptsRemotePath,
  acceptsWithoutOurPatch,
  installProjectionRelaxation,
  observePathBindingReads,
  probeUpstream,
  relaxDefinition,
  relaxSchema,
  uninstallProjectionRelaxation,
  withOriginalPathBindings,
  workaroundsDisabled
};
