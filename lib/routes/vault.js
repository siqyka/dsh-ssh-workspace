import { maskText } from "../core/diagnostics.js";
import { readJsonBody, refuseJsonBody, statusForActionError, writeJson } from "./kit.js";
import { ROUTES } from "./routes.js";
const VAULT_ACTIONS = /* @__PURE__ */ new Set(["enable", "disable"]);
const NO_STORE_VAULT = Object.freeze({ mode: "file", available: false, reason: "credential store unavailable" });
function vaultStoreOf(engine) {
  const store = engine?.store?.entryStore;
  return typeof store?.vaultStatus === "function" ? store : void 0;
}
function safeVaultStatus(store, options) {
  if (store === void 0) return { ...NO_STORE_VAULT };
  try {
    return store.vaultStatus(options);
  } catch (error) {
    return { mode: "file", available: false, reason: error instanceof Error ? maskText(error.message) : "credential vault status unavailable" };
  }
}
function vaultFailureStatus(error) {
  return error?.code === "VAULT_UNAVAILABLE" ? 503 : statusForActionError(error, 500);
}
function vaultRoutes({ engine, guard }) {
  return [
    {
      kind: "exact",
      path: ROUTES.vault,
      handler: async (req, res) => {
        const method = req.method === "POST" ? "POST" : "GET";
        if (!guard(req, res, method)) return;
        const store = vaultStoreOf(engine);
        if (method === "GET") {
          writeJson(res, 200, { ok: true, vault: safeVaultStatus(store) });
          return;
        }
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const action = typeof body?.action === "string" ? body.action.trim() : "";
        if (!VAULT_ACTIONS.has(action)) {
          writeJson(res, 400, {
            ok: false,
            error: 'action must be "enable" or "disable"',
            vault: safeVaultStatus(store)
          });
          return;
        }
        if (store === void 0) {
          writeJson(res, 500, { ok: false, error: "credential vault is unavailable in this composition", vault: { ...NO_STORE_VAULT } });
          return;
        }
        try {
          if (action === "enable") store.enableVault();
          else store.disableVault();
          writeJson(res, 200, { ok: true, vault: safeVaultStatus(store, { refresh: true }) });
        } catch (error) {
          const message = maskText(error instanceof Error ? error.message : String(error));
          writeJson(res, vaultFailureStatus(error), {
            ok: false,
            error: message,
            vault: safeVaultStatus(store, { refresh: true })
          });
        }
      }
    }
  ];
}
export {
  vaultRoutes
};
