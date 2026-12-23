import { ROUTES } from "./routes.js";
import { SANDBOX_CSP } from "./byte-range.js";
import { hostKeyMismatchFields, hostKeyUnpinnedFields, writeJson } from "./kit.js";
import { readRemoteSlice } from "./transfer-bytes.js";
import { rewriteHtmlReferences } from "./html-rewrite.js";
import { resolveRemoteTarget } from "./remote-target.js";
import { resolveLocalRead } from "./boundary.js";
import { isRemotePath } from "../core/protocol.js";
import { readFile } from "node:fs/promises";
const MAX_HTML_BYTES = 4 * 1024 * 1024;
function byteUrl(alias, path, sessionId) {
  const params = new URLSearchParams({ path, inline: "1" });
  if (alias !== "") params.set("alias", alias);
  else if (sessionId !== "") params.set("sessionId", sessionId);
  return `${ROUTES.download}?${params.toString()}`;
}
function viewRoutes({ engine, router, guard, ctx }) {
  return [
    {
      kind: "exact",
      path: ROUTES.html,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const alias = (url.searchParams.get("alias") ?? "").trim();
        const rawPath = (url.searchParams.get("path") ?? "").trim();
        const sessionId = (url.searchParams.get("sessionId") ?? "").trim();
        if (rawPath === "") {
          writeJson(res, 400, { error: "path is required" });
          return;
        }
        const remote = isRemotePath(rawPath) || alias !== "";
        const target = remote ? resolveRemoteTarget(alias, rawPath) : void 0;
        if (remote && target === void 0) {
          writeJson(res, 400, { error: "alias and path are required" });
          return;
        }
        try {
          const local = remote ? void 0 : await resolveLocalRead(ctx, { sessionId, path: rawPath });
          const { buffer, size } = remote ? await readRemoteSlice(engine, target.alias, target.remotePath, { offset: 0, length: MAX_HTML_BYTES }, router) : { buffer: await readFile(local.absolute), size: local.size };
          if (size > MAX_HTML_BYTES) {
            writeJson(res, 413, {
              error: `document is ${size} bytes; the HTML view serves at most ${MAX_HTML_BYTES}`,
              code: "HTML_TOO_LARGE"
            });
            return;
          }
          const source = buffer.toString("utf8");
          const documentPath = remote ? target.remotePath : rawPath;
          const documentAlias = remote ? target.alias : "";
          const html = rewriteHtmlReferences(source, documentPath, (url2) => byteUrl(documentAlias, url2, sessionId));
          const body = Buffer.from(html, "utf8");
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "content-length": String(body.length),
            "cache-control": "no-store",
            "content-security-policy": SANDBOX_CSP,
            "x-content-type-options": "nosniff"
          });
          res.end(body);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          writeJson(res, 404, {
            error: text,
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    }
  ];
}
export {
  viewRoutes
};
