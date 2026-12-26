const SHAPE_STATE = Object.freeze({
  ok: "ok",
  mismatch: "mismatch",
  unprobeable: "unprobeable"
});
function splitParameters(text) {
  const pieces = [];
  let current = "";
  let depth = 0;
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quote !== null) {
      current += character;
      if (character === "\\") {
        index += 1;
        current += text[index] ?? "";
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      current += character;
      continue;
    }
    if (character === "(" || character === "[" || character === "{") depth += 1;
    if (character === ")" || character === "]" || character === "}") depth -= 1;
    if (character === "," && depth === 0) {
      pieces.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  if (current.trim() !== "" || pieces.length > 0) pieces.push(current);
  return pieces.map((piece) => piece.trim()).filter((piece) => piece !== "");
}
function parameterCount(fn) {
  if (typeof fn !== "function") return null;
  let source;
  try {
    source = Function.prototype.toString.call(fn);
  } catch {
    return null;
  }
  if (typeof source !== "string" || source === "" || source.includes("[native code]")) return null;
  if (/^(?:async\s+)?[A-Za-z_$][\w$]*\s*=>/u.test(source)) return 1;
  const open = source.indexOf("(");
  if (open < 0) return null;
  let depth = 0;
  let quote = null;
  let close = -1;
  for (let index = open; index < source.length; index += 1) {
    const character = source[index];
    if (quote !== null) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close < 0) return null;
  const inner = source.slice(open + 1, close).trim();
  if (inner === "") return 0;
  const parameters = splitParameters(inner);
  if (parameters.some((parameter) => parameter.startsWith("..."))) return null;
  return parameters.length;
}
function declaredParameters(fn) {
  if (typeof fn !== "function") return null;
  const exact = parameterCount(fn);
  if (exact !== null) return { count: exact, exact: true };
  return { count: typeof fn.length === "number" ? fn.length : 0, exact: false };
}
const HOST_SHAPES = Object.freeze({
  // --- ctx.fs (PATCH-fs) ----------------------------------------------------
  //
  // The write-family methods are the places the sandbox mode crosses the seam:
  // `remote-fs.js` forwards the last argument to the local backend for a local
  // path. A Host that drops it makes every local write in a read-only session
  // go through an UNGATED backend — the mode gate would still say "denied" in
  // its own tests, because nothing tests the forwarding position.
  "fs.writeText.sandboxPolicy": {
    service: "fs",
    probe: (fs) => declaredParameters(fs?.writeText),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 5,
    detail: "ctx.fs.writeText must accept the sandbox policy as its 5th argument",
    seam: "PATCH-fs",
    stub: { package: "@deepseek-ai/dsh-fs", export: "FileSystem", method: "writeText", arity: 5 }
  },
  "fs.editText.sandboxPolicy": {
    service: "fs",
    probe: (fs) => declaredParameters(fs?.editText),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 5,
    detail: "ctx.fs.editText must accept the sandbox policy as its 5th argument",
    seam: "PATCH-fs",
    stub: { package: "@deepseek-ai/dsh-fs", export: "FileSystem", method: "editText", arity: 5 }
  },
  "fs.writeBytes.sandboxPolicy": {
    service: "fs",
    probe: (fs) => declaredParameters(fs?.writeBytes),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 5,
    detail: "ctx.fs.writeBytes must accept the sandbox policy as its 5th argument",
    seam: "PATCH-fs",
    stub: { package: "@deepseek-ai/dsh-fs", export: "FileSystem", method: "writeBytes", arity: 5 }
  },
  "fs.patchText.sandboxPolicy": {
    service: "fs",
    probe: (fs) => declaredParameters(fs?.patchText),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 5,
    detail: "ctx.fs.patchText must accept the sandbox policy as its 5th argument",
    seam: "PATCH-fs",
    stub: { package: "@deepseek-ai/dsh-fs", export: "FileSystem", method: "patchText", arity: 5 }
  },
  "fs.deleteFile.sandboxPolicy": {
    service: "fs",
    probe: (fs) => declaredParameters(fs?.deleteFile),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 4,
    detail: "ctx.fs.deleteFile must accept the sandbox policy as its 4th argument",
    seam: "PATCH-fs",
    stub: { package: "@deepseek-ai/dsh-fs", export: "FileSystem", method: "deleteFile", arity: 4 }
  },
  "fs.moveFile.sandboxPolicy": {
    service: "fs",
    probe: (fs) => declaredParameters(fs?.moveFile),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 5,
    detail: "ctx.fs.moveFile must accept the sandbox policy as its 5th argument",
    seam: "PATCH-fs",
    stub: { package: "@deepseek-ai/dsh-fs", export: "FileSystem", method: "moveFile", arity: 5 }
  },
  // `resolve`/`lstat` are routed on a PATH STRING, and a relative one inherits
  // its remote identity from `opts.cwd` — the 2nd argument. A one-argument
  // `resolve(target)` would make every relative remote path look local.
  "fs.resolve.cwd": {
    service: "fs",
    probe: (fs) => declaredParameters(fs?.resolve),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 2,
    detail: "ctx.fs.resolve must accept its options (the cwd a relative path resolves against) as its 2nd argument",
    seam: "PATCH-fs",
    stub: { package: "@deepseek-ai/dsh-fs", export: "FileSystem", method: "resolve", arity: 2 }
  },
  "fs.lstat.cwd": {
    service: "fs",
    probe: (fs) => declaredParameters(fs?.lstat),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 2,
    detail: "ctx.fs.lstat must accept its options (the cwd a relative path resolves against) as its 2nd argument",
    seam: "PATCH-fs",
    stub: { package: "@deepseek-ai/dsh-fs", export: "FileSystem", method: "lstat", arity: 2 }
  },
  // --- ctx.sandbox (PATCH-sandbox) -----------------------------------------
  //
  // The patch rewrites `policy.workspaceRoot`, so it must know where the policy
  // is. Position 2 is that knowledge; a moved parameter means this plugin
  // rewrites an argv element instead and the real policy reaches the provider
  // unchanged — the remote command then fails closed exactly as before, with a
  // `failed` seam the only clue.
  "sandbox.confine.policy": {
    service: "sandbox",
    probe: (sandbox) => declaredParameters(sandbox?.confine),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 2,
    detail: "ctx.sandbox.confine must accept the sandbox policy as its 2nd argument",
    seam: "PATCH-sandbox"
  },
  // --- workspaceFiles (PATCH-workspace-files) ---------------------------------
  //
  // The bridge only rewrites calls whose `location` (2nd argument) is an
  // `ssh://` spelling and whose `readBytes` options are 3rd. A Host that moves
  // `location` or `range`/`options` to another position would make the bridge
  // validate the wrong argument and delegate or refuse the wrong calls.
  "workspaceFiles.list.location": {
    service: "workspaceFiles",
    probe: (files) => declaredParameters(files?.list),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 2,
    detail: "workspaceFiles.list must accept its { path, hostId? } location as its 2nd argument",
    seam: "PATCH-workspace-files"
  },
  "workspaceFiles.stat.location": {
    service: "workspaceFiles",
    probe: (files) => declaredParameters(files?.stat),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 2,
    detail: "workspaceFiles.stat must accept its { path, hostId? } location as its 2nd argument",
    seam: "PATCH-workspace-files"
  },
  "workspaceFiles.read.range": {
    service: "workspaceFiles",
    probe: (files) => declaredParameters(files?.read),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 3,
    detail: "workspaceFiles.read must accept its location as 2nd and line range as 3rd argument",
    seam: "PATCH-workspace-files"
  },
  "workspaceFiles.readBytes.options": {
    service: "workspaceFiles",
    probe: (files) => declaredParameters(files?.readBytes),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 3,
    detail: "workspaceFiles.readBytes must accept its location as 2nd and options as 3rd argument",
    seam: "PATCH-workspace-files"
  },
  "workspaceFiles.changes.location": {
    service: "workspaceFiles",
    probe: (files) => declaredParameters(files?.changes),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 2,
    detail: "workspaceFiles.changes must accept its { path, hostId? } location as its 2nd argument",
    seam: "PATCH-workspace-files"
  },
  // Older Hosts declare `search(scope, request, signal)` (3 params) without a
  // `location` argument; `count >= 3` keeps the bridge installed for them while
  // its runtime guard (`location.path` + 3rd argument `request.query`) delegates
  // every legacy 3-arg call untouched. The bridge itself calls `search` with 4.
  "workspaceFiles.search.location": {
    service: "workspaceFiles",
    probe: (files) => declaredParameters(files?.search),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 3,
    detail: "workspaceFiles.search must accept { path, hostId? } before the request argument (4-param Hosts)",
    seam: "PATCH-workspace-files"
  },
  // --- ctx.shell (PATCH-shell) ---------------------------------------------
  "shell.execute.spec": {
    service: "shell",
    probe: (shell) => declaredParameters(shell?.execute),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 1,
    detail: "ctx.shell.execute must accept the command spec as its 1st argument",
    seam: "PATCH-shell"
  },
  // --- ctx.subprocess (PATCH-subprocess / PATCH-terminal) -------------------
  "subprocess.spawn.spec": {
    service: "subprocess",
    probe: (subprocess) => declaredParameters(subprocess?.spawn),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 1,
    detail: "ctx.subprocess.spawn must accept the spawn spec as its 1st argument",
    seam: "PATCH-subprocess"
  },
  "subprocess.spawnTerminal.spec": {
    service: "subprocess",
    probe: (subprocess) => declaredParameters(subprocess?.spawnTerminal),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 1,
    detail: "ctx.subprocess.spawnTerminal must accept the terminal spec as its 1st argument",
    seam: "PATCH-terminal"
  },
  // --- ctx.ptcRuntime (PATCH-ptc) ------------------------------------------
  "ptcRuntime.resolve.request": {
    service: "ptcRuntime",
    probe: (runtime) => declaredParameters(runtime?.resolve),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 1,
    detail: "ctx.ptcRuntime.resolve must accept the request object as its 1st argument",
    seam: "PATCH-ptc"
  },
  // --- ctx.terminalController (PATCH-shell-discovery) ----------------------
  "terminalController.shells.agent": {
    service: "terminalController",
    probe: (controller) => declaredParameters(controller?.shells),
    expect: (parameters) => typeof parameters?.count === "number" && parameters.count >= 1,
    detail: "ctx.terminalController.shells must accept the agent as its 1st argument",
    seam: "PATCH-shell-discovery"
  },
  // --- ctx.sessionProjections (UPSTREAM-1) ---------------------------------
  //
  // Not installed through `installSeam` (it has its own retirement probe), but
  // it reads the same kind of internals: a `Map` of registration records whose
  // `def` carries the wire schema. DSH 0.2.x named that table `registrations`
  // and stored the full definition (state and wire schemas); 0.3.0 renamed it
  // to `viewCells` and erased `stateSchema` out of the stored copy — the read
  // paths parse through `def.wire.viewSchema` only. `probeUpstream` tries
  // these shapes in order and reports `unprobeable` when neither is there;
  // these entries are where that rule is written down, and the projection
  // module reads them instead of repeating the checks.
  "sessionProjections.registrations": {
    service: "sessionProjections",
    probe: (registry) => registry?.registrations instanceof Map,
    expect: (isMap) => isMap === true,
    detail: "ctx.sessionProjections.registrations must be a Map of registration records",
    seam: "UPSTREAM-1"
  },
  "sessionProjections.viewCells": {
    service: "sessionProjections",
    probe: (registry) => registry?.viewCells instanceof Map,
    expect: (isMap) => isMap === true,
    detail: "ctx.sessionProjections.viewCells must be a Map of view-cell records",
    seam: "UPSTREAM-1"
  }
});
const HOST_GENERATIONS = Object.freeze([
  Object.freeze({
    id: "0.3.0",
    registryKey: "viewCells",
    defShape: Object.freeze({
      stateSchema: "absent (erased)",
      wire: Object.freeze({
        viewSchema: "readable",
        view: "readable",
        summary: "readable"
      })
    }),
    notes: "0.3.0 stores an erased def in viewCells: no stateSchema, and every read parses through wire.viewSchema; wire.view and wire.summary stay readable."
  }),
  Object.freeze({
    id: "0.2.x",
    registryKey: "registrations",
    defShape: Object.freeze({
      stateSchema: "readable",
      wire: Object.freeze({
        viewSchema: "readable"
      })
    }),
    notes: "0.2.x keeps registrations with the full def: stateSchema and wire.viewSchema are both present and replaced in place by the relaxation."
  })
]);
function detectHostGeneration(registry) {
  if (registry === null || typeof registry !== "object") {
    return {
      generation: SHAPE_STATE.unprobeable,
      reason: "the projection registry is not an object, so no registry table can be read"
    };
  }
  if (registry.registrations instanceof Map) {
    return { generation: "0.2.x", registryKey: "registrations" };
  }
  if (registry.viewCells instanceof Map) {
    return { generation: "0.3.0", registryKey: "viewCells" };
  }
  return {
    generation: SHAPE_STATE.unprobeable,
    reason: "neither `registrations` nor `viewCells` is a Map; a missing key does not mean an older generation"
  };
}
const SHAPE_KEYS = Object.freeze(Object.keys(HOST_SHAPES));
function shapesOf(seam) {
  return SHAPE_KEYS.filter((key) => HOST_SHAPES[key].seam === seam);
}
function describeValue(value) {
  if (typeof value === "object" && value !== null && typeof value.count === "number") {
    return value.exact === false ? `at least ${value.count} parameter(s) — the source is a proxy or a rest wrapper, so the count is a lower bound` : `${value.count} parameter(s)`;
  }
  if (typeof value === "function") return "a function of a different shape";
  if (typeof value === "string") return JSON.stringify(value.length > 40 ? `${value.slice(0, 39)}…` : value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  return typeof value;
}
function probeShape(key, resolve) {
  const shape = HOST_SHAPES[key];
  if (shape === void 0) {
    return { key, state: SHAPE_STATE.unprobeable, detail: `no Host shape is declared under ${JSON.stringify(key)}`, seam: "unknown" };
  }
  let subject;
  try {
    subject = typeof resolve === "function" ? resolve(shape.service) : resolve;
  } catch (error) {
    return {
      key,
      state: SHAPE_STATE.unprobeable,
      detail: `${shape.detail} (the ${shape.service} service could not be resolved: ${error instanceof Error ? error.message : String(error)})`,
      seam: shape.seam
    };
  }
  if (subject === void 0 || subject === null) {
    return {
      key,
      state: SHAPE_STATE.unprobeable,
      detail: `${shape.detail} (ctx.${shape.service} is not mounted, so the shape cannot be read)`,
      seam: shape.seam
    };
  }
  let value;
  try {
    value = shape.probe(subject);
  } catch (error) {
    return {
      key,
      state: SHAPE_STATE.unprobeable,
      detail: `${shape.detail} (the probe threw: ${error instanceof Error ? error.message : String(error)})`,
      seam: shape.seam
    };
  }
  if (value === void 0 || value === null) {
    return {
      key,
      state: SHAPE_STATE.unprobeable,
      detail: `${shape.detail} (the probe could not read it — the method is missing, or its signature hides even a lower bound)`,
      seam: shape.seam
    };
  }
  let ok;
  try {
    ok = shape.expect(value) === true;
  } catch {
    ok = false;
  }
  if (!ok) {
    const unproven = typeof value === "object" && value !== null && value.exact === false;
    return {
      key,
      state: unproven ? SHAPE_STATE.unprobeable : SHAPE_STATE.mismatch,
      detail: unproven ? `${shape.detail} (the probe could read only ${describeValue(value)}, which proves nothing — a Cordis proxy hides the source, so the seam installs unverified)` : `${shape.detail} (found ${describeValue(value)})`,
      seam: shape.seam
    };
  }
  return { key, state: SHAPE_STATE.ok, detail: shape.detail, seam: shape.seam };
}
function probeShapes(keys, resolve) {
  const verdicts = keys.map((key) => probeShape(key, resolve));
  const broken = verdicts.filter((verdict) => verdict.state !== SHAPE_STATE.ok);
  if (broken.length === 0) return { ok: true, verdicts, detail: "" };
  return {
    ok: false,
    verdicts,
    detail: broken.map((verdict) => `shape ${verdict.state}: ${verdict.detail}`).join("; ")
  };
}
export {
  HOST_GENERATIONS,
  HOST_SHAPES,
  SHAPE_KEYS,
  SHAPE_STATE,
  declaredParameters,
  detectHostGeneration,
  parameterCount,
  probeShape,
  probeShapes,
  shapesOf
};
