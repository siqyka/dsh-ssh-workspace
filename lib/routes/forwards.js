import { probeLocalPort } from "../forward/forward.js";
import { hostKeyUnpinnedFields, readJsonBody, refuseJsonBody, statusForActionError, trimmedParam, writeJson } from "./kit.js";
import { ROUTES } from "./routes.js";
function requireStoredPort(value, label) {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${label} must be an integer between 1 and 65535`);
  }
  return value;
}
function describeProbeFailure(host, port, code) {
  if (code === "EADDRINUSE") return `local port ${port} on ${host} is already in use`;
  if (code === "EACCES") return `local port ${port} on ${host} is not bindable (permission denied or reserved by the system)`;
  if (code === "EADDRNOTAVAIL") return `local address ${host} does not exist on this machine`;
  return `local port ${port} on ${host} cannot be bound${code === void 0 ? "" : ` (${code})`}`;
}
function forwardRoutes({ forwards, reverseForwards, savedForwards, passthroughSettings, guard }) {
  return [
    // ---- open port forward
    {
      kind: "exact",
      path: ROUTES.forward,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        const asPort = (value, label) => {
          const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : void 0;
          if (numeric === void 0) return void 0;
          if (!Number.isInteger(numeric) || numeric < 0 || numeric > 65535) throw new Error(`${label} must be an integer between 0 and 65535`);
          return numeric;
        };
        try {
          if (body?.direction === "reverse") {
            if (reverseForwards === void 0) throw new Error("reverse forwarding is unavailable in this build");
            const reverseRemotePort = asPort(body?.remotePort, "remotePort");
            if (reverseRemotePort === void 0) throw new Error("remotePort is required (0 for the host to choose)");
            const reverseLocalPort = asPort(body?.localPort, "localPort");
            if (reverseLocalPort === void 0 || reverseLocalPort < 1) throw new Error("localPort is required for a reverse forward (1-65535)");
            const reverse = await reverseForwards.open(alias, {
              localPort: reverseLocalPort,
              remotePort: reverseRemotePort,
              ...typeof body?.remoteHost === "string" && body.remoteHost.trim() !== "" ? { remoteHost: body.remoteHost.trim() } : {},
              ...typeof body?.localHost === "string" && body.localHost.trim() !== "" ? { localHost: body.localHost.trim() } : {}
            });
            writeJson(res, 200, { ok: true, forward: reverse });
            return;
          }
          const remotePort = asPort(body?.remotePort, "remotePort");
          if (remotePort === void 0 || remotePort < 1) throw new Error("remotePort is required (1-65535)");
          const localPort = asPort(body?.localPort, "localPort");
          const forward = await forwards.open(alias, {
            remotePort,
            ...localPort !== void 0 ? { localPort } : {},
            ...typeof body?.remoteHost === "string" && body.remoteHost.trim() !== "" ? { remoteHost: body.remoteHost.trim() } : {},
            ...typeof body?.localHost === "string" && body.localHost.trim() !== "" ? { localHost: body.localHost.trim() } : {}
          });
          writeJson(res, 200, { ok: true, forward });
        } catch (error) {
          writeJson(res, statusForActionError(error, 502), {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    },
    // ---- close port forward
    {
      kind: "exact",
      path: ROUTES.unforward,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (id === "") {
          writeJson(res, 400, { error: "id is required" });
          return;
        }
        try {
          const closedLocal = forwards.close(id);
          const closedReverse = closedLocal || reverseForwards === void 0 ? false : reverseForwards.close(id);
          writeJson(res, 200, { ok: true, closed: closedLocal || closedReverse });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- saved forwards: create / toggle / delete / remember
    //
    // These sit beside the two transient routes above rather than replacing
    // them: the agent tools still open throwaway tunnels, and a user who wants
    // one of those kept can "remember" it afterwards.
    {
      kind: "exact",
      path: ROUTES.forwardSave,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        if (savedForwards === void 0) {
          writeJson(res, 500, { error: "saved forwards are unavailable" });
          return;
        }
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        const asPort = (value, label) => {
          const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : void 0;
          return numeric === void 0 ? void 0 : requireStoredPort(numeric, label);
        };
        try {
          const remotePort = asPort(body?.remotePort, "remotePort");
          const rawLocal = asPort(body?.localPort, "localPort");
          if (remotePort === void 0) throw new Error("remotePort is required (1-65535)");
          if (id !== "") {
            const row2 = await savedForwards.update(id, {
              alias,
              remotePort,
              ...rawLocal === void 0 ? {} : { localPort: rawLocal },
              ...typeof body?.remoteHost === "string" ? { remoteHost: body.remoteHost } : {},
              ...typeof body?.localHost === "string" ? { localHost: body.localHost } : {},
              ...typeof body?.open === "boolean" ? { open: body.open } : {},
              ...typeof body?.autoStart === "boolean" ? { autoStart: body.autoStart } : {}
            });
            writeJson(res, 200, {
              ok: row2.error === void 0,
              forward: row2,
              ...row2.error === void 0 ? {} : { error: row2.error },
              ...hostKeyUnpinnedFields(savedForwards.failureOf?.(row2.id))
            });
            return;
          }
          const localPort = rawLocal ?? remotePort;
          const row = await savedForwards.create({
            alias,
            remotePort,
            localPort,
            ...typeof body?.remoteHost === "string" && body.remoteHost.trim() !== "" ? { remoteHost: body.remoteHost.trim() } : {},
            ...typeof body?.localHost === "string" && body.localHost.trim() !== "" ? { localHost: body.localHost.trim() } : {},
            open: body?.open !== false,
            autoStart: body?.autoStart === true
          });
          writeJson(res, 200, {
            ok: true,
            forward: row,
            ...row.error === void 0 ? {} : { error: row.error },
            ...hostKeyUnpinnedFields(savedForwards.failureOf?.(row.id))
          });
        } catch (error) {
          const forward = error?.forward ?? (id === "" ? void 0 : savedForwards.rowById?.(id));
          const status = error?.code === "FORWARD_NOT_FOUND" ? 404 : error?.rolledBack === true ? 409 : statusForActionError(error, 500);
          writeJson(res, status, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            ...forward === void 0 ? {} : { forward },
            ...error?.restored === void 0 ? {} : { restored: error.restored },
            ...error?.restoreError === void 0 ? {} : { restoreError: error.restoreError },
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    },
    {
      kind: "exact",
      path: ROUTES.forwardToggle,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        if (savedForwards === void 0) {
          writeJson(res, 500, { error: "saved forwards are unavailable" });
          return;
        }
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (id === "") {
          writeJson(res, 400, { error: "id is required" });
          return;
        }
        const hasEnabled = typeof body?.enabled === "boolean";
        const hasAutoStart = typeof body?.autoStart === "boolean";
        if (!hasEnabled && !hasAutoStart) {
          writeJson(res, 400, { error: "enabled or autoStart is required" });
          return;
        }
        try {
          if (hasAutoStart) savedForwards.setRowAutoStart(id, body.autoStart);
          if (!hasEnabled) {
            writeJson(res, 200, { ok: true, forward: savedForwards.rowById(id) });
            return;
          }
          const row = body.enabled === true ? await savedForwards.openById(id) : savedForwards.closeById(id);
          writeJson(res, 200, {
            ok: row.error === void 0,
            forward: row,
            ...row.error === void 0 ? {} : { error: row.error },
            ...hostKeyUnpinnedFields(savedForwards.failureOf?.(id))
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          writeJson(res, statusForActionError(error, 500), {
            ok: false,
            error: message,
            forward: savedForwards.rowById(id),
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    },
    {
      kind: "exact",
      path: ROUTES.forwardDelete,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        if (savedForwards === void 0) {
          writeJson(res, 500, { error: "saved forwards are unavailable" });
          return;
        }
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (id === "") {
          writeJson(res, 400, { error: "id is required" });
          return;
        }
        try {
          writeJson(res, 200, { ok: true, deleted: savedForwards.remove(id) });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    {
      kind: "exact",
      path: ROUTES.forwardRemember,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        if (savedForwards === void 0) {
          writeJson(res, 500, { error: "saved forwards are unavailable" });
          return;
        }
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (id === "") {
          writeJson(res, 400, { error: "id is required" });
          return;
        }
        try {
          writeJson(res, 200, { ok: true, forward: savedForwards.remember(id) });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- check a local port before the user commits to it
    {
      kind: "exact",
      path: ROUTES.forwardProbe,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const host = trimmedParam(url, "localHost") || "127.0.0.1";
        const rawPort = trimmedParam(url, "localPort");
        const port = rawPort === "" ? Number.NaN : Number(rawPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          writeJson(res, 400, { error: "localPort must be an integer between 1 and 65535" });
          return;
        }
        try {
          const verdict = await probeLocalPort(host, port);
          writeJson(res, 200, {
            ok: true,
            available: verdict.ok,
            ...verdict.ok ? {} : { code: verdict.code, error: describeProbeFailure(host, port, verdict.code) }
          });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- saved forward preferences
    {
      kind: "exact",
      path: ROUTES.forwardSettings,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        if (savedForwards === void 0) {
          writeJson(res, 500, { error: "saved forwards are unavailable" });
          return;
        }
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        try {
          const settings = savedForwards.setAutoStart(body?.autoStart === true);
          writeJson(res, 200, { ok: true, settings });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    // ---- the local-passthrough settings (scheme name + remote-miss fallback)
    {
      kind: "exact",
      path: ROUTES.passthroughSettings,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        if (passthroughSettings === void 0) {
          writeJson(res, 500, { error: "local passthrough settings are unavailable" });
          return;
        }
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        try {
          const settings = passthroughSettings.apply({
            ...body?.scheme === void 0 ? {} : { scheme: body.scheme },
            ...body?.remoteMissFallback === void 0 ? {} : { remoteMissFallback: body.remoteMissFallback }
          });
          writeJson(res, 200, { ok: true, settings });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  ];
}
export {
  forwardRoutes
};
