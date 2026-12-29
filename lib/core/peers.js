import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const localRequire = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
function profileRoots() {
  const roots = [];
  roots.push(join(here, "..", "node_modules"));
  const explicit = process.env.DSH_PEER_ROOT;
  if (typeof explicit === "string" && explicit !== "") {
    for (const root of explicit.split(delimiter)) {
      if (root !== "") roots.push(root);
    }
  }
  const coreRoot = process.env.DSH_CORE_ROOT;
  if (typeof coreRoot === "string" && coreRoot !== "") roots.push(coreRoot);
  const dshHome = process.env.DSH_HOME ?? join(homedir(), ".dsh");
  const profileDir = process.env.DSH_PROFILE_DIR;
  if (typeof profileDir === "string" && profileDir !== "") roots.push(join(profileDir, "node_modules"));
  const profile = process.env.DSH_PROFILE;
  if (typeof profile === "string" && profile !== "") roots.push(join(dshHome, "profiles", profile, "node_modules"));
  for (const name of ["desktop", "default", "web"]) {
    roots.push(join(dshHome, "profiles", name, "node_modules"));
  }
  for (const resources of resourcesRoots()) {
    roots.push(join(resources, "app.asar", "dsh", "node_modules"));
    roots.push(join(resources, "app.asar", "node_modules"));
    roots.push(join(resources, "app.asar.unpacked", "dsh", "node_modules"));
  }
  return roots.filter((root) => existsSync(root));
}
function resourcesRoots() {
  const candidates = [];
  if (typeof process.resourcesPath === "string" && process.resourcesPath !== "") {
    candidates.push(process.resourcesPath);
  }
  if (typeof process.execPath === "string" && process.execPath !== "") {
    candidates.push(join(dirname(process.execPath), "resources"));
  }
  return candidates.filter((root) => existsSync(root));
}
const cache = /* @__PURE__ */ new Map();
const ROLES = {
  peer: {
    subject: "the DSH peer package",
    advice: "The running DSH host supplies this package; check that this plugin is installed into a DSH profile whose Host ships it."
  },
  dependency: {
    subject: "this plugin's own dependency",
    advice: `This plugin's package manager installs this package; run "npm ci" (or "npm install") in the directory holding this plugin, or reinstall the plugin.`
  }
};
function requirePeer(specifier, { kind = "peer", presence = false } = {}) {
  if (!presence && cache.has(specifier)) return cache.get(specifier);
  try {
    const direct = localRequire(specifier);
    if (!presence) cache.set(specifier, direct);
    return direct;
  } catch (directError) {
    if (presence && directError?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED") return true;
    const attempts = [];
    for (const root of profileRoots()) {
      try {
        const requireFromRoot = createRequire(join(root, "noop.cjs"));
        const loaded = requireFromRoot(specifier);
        if (!presence) cache.set(specifier, loaded);
        return loaded;
      } catch (error) {
        if (presence && error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED") return true;
        attempts.push(`${root}: ${error.code ?? error.message}`);
      }
    }
    const role = ROLES[kind] ?? ROLES.peer;
    const detail = attempts.length === 0 ? "no candidate node_modules root exists" : attempts.join("; ");
    throw new Error(`ssh-workspace: cannot resolve ${role.subject} ${JSON.stringify(specifier)} (${detail}). ${role.advice}`, { cause: directError });
  }
}
export {
  requirePeer
};
