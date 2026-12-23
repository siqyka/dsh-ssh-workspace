import { probeShapes } from "./host-shapes.js";
function installSeam({ engine, logger, id, absent, install, shapes = [], resolve, onFailedInstall }) {
  let verified = "";
  if (shapes.length > 0) {
    const verdict = probeShapes(shapes, resolve);
    const mismatched = verdict.verdicts.filter((entry) => entry.state === "mismatch");
    if (mismatched.length > 0) {
      engine.noteSeam(id, "failed", verdict.detail);
      logger?.warn?.(`ssh-workspace: ${id} was not installed: ${verdict.detail}`);
      return void 0;
    }
    const unverified = verdict.verdicts.filter((entry) => entry.state !== "ok");
    if (unverified.length > 0) {
      verified = `shape unverified: ${unverified.map((entry) => `${entry.key} [${entry.state}] ${entry.detail}`).join("; ")}`;
      logger?.warn?.(`ssh-workspace: ${id} installed with unverified shapes: ${verified}`);
    } else {
      verified = `shape ok: ${shapes.join(", ")}`;
    }
  }
  try {
    const router = install();
    if (router === void 0) {
      engine.noteSeam(id, "absent", absent);
      return void 0;
    }
    engine.noteSeam(id, "installed", verified);
    return router;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (typeof onFailedInstall === "function") {
      try {
        onFailedInstall();
      } catch {
      }
    }
    engine.noteSeam(id, "failed", detail);
    logger?.warn?.(`ssh-workspace: ${id} could not be installed: ${detail}`);
    return void 0;
  }
}
export {
  installSeam
};
