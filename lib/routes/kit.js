import os from "node:os";
import { isIP } from "node:net";
function isLoopbackRequest(req) {
  const addr = req.socket?.remoteAddress ?? req.connection?.remoteAddress ?? "";
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1" || addr === "localhost";
}
function isLoopbackHostHeader(req) {
  const port = req.socket?.localPort;
  const host = req.headers?.host;
  if (typeof host !== "string" || host === "" || !Number.isInteger(port)) return false;
  const allowed = /* @__PURE__ */ new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
  return allowed.has(host.toLowerCase());
}
function mappedIpv4Of(address) {
  const match = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/u.exec(address);
  return match === null ? void 0 : match[1];
}
function isLoopbackAddress(address) {
  const bare = address.split("%", 1)[0];
  if (bare === "127.0.0.1" || bare === "::1" || bare === "localhost") return true;
  return mappedIpv4Of(bare) === "127.0.0.1";
}
function isRfc1918(address) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(address);
  if (match === null) return false;
  const first = Number(match[1]);
  const second = Number(match[2]);
  return first === 10 || first === 172 && second >= 16 && second <= 31 || first === 192 && second === 168;
}
function isPrivateNetworkAddress(address) {
  const bare = address.split("%", 1)[0].toLowerCase();
  const v4 = mappedIpv4Of(bare) ?? bare;
  if (isRfc1918(v4)) return true;
  return /^f[cd][0-9a-f]{2}:/u.test(bare) || /^fe[89ab][0-9a-f]:/u.test(bare);
}
const SERVER_HOST_TTL_MS = 3e4;
let serverAddressCache;
function localInterfaceAddresses() {
  const now = Date.now();
  if (serverAddressCache !== void 0 && now >= serverAddressCache.sampledAt && now - serverAddressCache.sampledAt < SERVER_HOST_TTL_MS) {
    return serverAddressCache.addresses;
  }
  const addresses = [];
  for (const interfaces of Object.values(os.networkInterfaces())) {
    for (const entry of interfaces ?? []) {
      if (entry?.internal === true) continue;
      if (typeof entry?.address !== "string" || entry.address === "") continue;
      addresses.push(entry.address);
    }
  }
  serverAddressCache = { sampledAt: now, addresses };
  return addresses;
}
function serverHostCandidates(port) {
  const allowed = /* @__PURE__ */ new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
  for (const address of localInterfaceAddresses()) {
    allowed.add(address.includes(":") ? `[${address.toLowerCase()}]:${port}` : `${address.toLowerCase()}:${port}`);
  }
  return allowed;
}
function isLanHostHeader(req, extraHosts) {
  const port = req.socket?.localPort;
  const host = req.headers?.host;
  if (typeof host !== "string" || host === "" || !Number.isInteger(port)) return false;
  const lowered = host.toLowerCase();
  if (serverHostCandidates(port).has(lowered)) return true;
  return extraHosts.some((entry) => lowered === entry || lowered === `${entry}:${port}`);
}
function accessRefusal(req, policy) {
  if (policy.allowLan !== true) {
    if (!isLoopbackRequest(req)) return { error: "forbidden: loopback-only" };
    if (!isLoopbackHostHeader(req)) {
      return { error: `forbidden: unexpected Host header ${JSON.stringify(req.headers?.host ?? "")}` };
    }
    return void 0;
  }
  const addr = req.socket?.remoteAddress ?? req.connection?.remoteAddress ?? "";
  if (!isLoopbackAddress(addr) && !isPrivateNetworkAddress(addr)) {
    return { error: `forbidden: remote address ${JSON.stringify(addr)} is neither loopback nor a private network address` };
  }
  if (!isLanHostHeader(req, policy.allowedHosts)) {
    return { error: `forbidden: unexpected Host header ${JSON.stringify(req.headers?.host ?? "")}` };
  }
  return void 0;
}
function isJsonContentType(req) {
  return mediaTypeOf(req) === "application/json";
}
function isRawContentType(req) {
  return mediaTypeOf(req) === "application/octet-stream";
}
function mediaTypeOf(req) {
  const header = req.headers?.["content-type"];
  if (typeof header !== "string") return "";
  return header.split(";", 1)[0].trim().toLowerCase();
}
function statusForDownloadError(error) {
  switch (error?.code) {
    case "FS_NOT_FOUND":
      return 404;
    case "FS_PERMISSION_DENIED":
      return 403;
    case "FS_SANDBOX_DENIED":
      return 403;
    // The mount fence: the target exists in principle, but this deployment is
    // not serving that directory, so the request is forbidden rather than absent.
    case "FS_OUTSIDE_WORKSPACE":
      return 403;
    // A malformed request (e.g. no path) is the caller's error, not a server
    // fault — keep this in step with `statusForActionError`, which already
    // answers 400 for FS_INVALID.
    case "FS_INVALID":
      return 400;
    case "FS_NOT_REGULAR_FILE":
      return 400;
    case "FS_NOT_DIRECTORY":
      return 400;
    // A file past the shared limit is not a server fault; see the same case in
    // `statusForActionError`.
    case "FS_TOO_LARGE":
      return 413;
    default:
      return 500;
  }
}
function writeJson(res, status, body) {
  try {
    res.removeHeader?.("content-length");
    res.removeHeader?.("content-disposition");
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  } catch {
  }
}
function statusForActionError(error, fallback = 500) {
  switch (error?.code) {
    // ---- caller-side: the request asked for something impossible
    case "FS_NOT_FOUND":
    case "ENOENT":
      return 404;
    case "FS_INVALID":
      return 400;
    case "EEXIST":
      return 409;
    case "FS_NOT_REGULAR_FILE":
    case "FS_NOT_DIRECTORY":
    case "EISDIR":
      return 400;
    // The text-editing routes' caller-side refusals: the file is not UTF-8, the
    // literal to replace is not there, or it is there more than once. All three
    // are things the caller can fix by choosing another file or a longer
    // snippet, so none of them is a server fault.
    case "FS_NOT_TEXT":
    case "FS_EDIT_NOT_FOUND":
    case "FS_AMBIGUOUS_EDIT":
      return 400;
    // A save whose tokens no longer describe the file on disk. 409 is the whole
    // point of the two-token check: the client must re-read, not retry.
    case "FS_STALE_VERSION":
      return 409;
    // Too large is the CALLER's problem, and 413 is the status that says so.
    // Answering 500 would render a deliberate limit as a broken server, which
    // is exactly the confusion `statusForDownloadError` exists to avoid.
    case "FS_TOO_LARGE":
      return 413;
    // ---- fences: the request is well-formed but this deployment refuses it
    case "FS_PERMISSION_DENIED":
    case "FS_SANDBOX_DENIED":
    case "FS_OUTSIDE_WORKSPACE":
    case "FS_PERMISSION_DENIED_READONLY":
      return 403;
    // ---- store-side: the request is fine, the stored document is not
    case "STORE_INVALID":
      return 400;
    case "STORE_CONFLICT":
      return 409;
    case "STORE_UNREADABLE":
      return 500;
    // ---- host-key trust: the caller asked to pin something the server never
    // presented (no pending row) or a key that differs from the pending one.
    // Both are conflicts with the current trust state, not server faults.
    case "HOST_KEY_INVALID":
      return 400;
    case "HOST_KEY_NOT_PENDING":
    case "HOST_KEY_PENDING_MISMATCH":
      return 409;
    // ---- transport / host-side
    case "ECONNRESET":
    case "ETIMEDOUT":
    case "EHOSTUNREACH":
    case "ECONNREFUSED":
      return 502;
    default:
      return fallback;
  }
}
const JSON_BODY_MAX_BYTES = 4 * 1024 * 1024;
const BODY_TOO_LARGE = Object.freeze({ tooLarge: true });
async function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > JSON_BODY_MAX_BYTES) {
        chunks.length = 0;
        req.resume?.();
        settle(BODY_TOO_LARGE);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      try {
        settle(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        settle(null);
      }
    });
    req.on("error", () => settle(null));
    req.on("aborted", () => settle(null));
    req.on("close", () => settle(null));
  });
}
function refuseJsonBody(res, body) {
  if (body === BODY_TOO_LARGE) {
    writeJson(res, 413, { error: "request body is too large", code: "PAYLOAD_TOO_LARGE" });
    return true;
  }
  if (body === null) {
    writeJson(res, 400, { error: "invalid JSON body" });
    return true;
  }
  return false;
}
function queryParam(url, name) {
  const value = url.searchParams.get(name);
  return value === null ? void 0 : value;
}
function trimmedParam(url, name) {
  return (queryParam(url, name) ?? "").trim();
}
function makeGuards(accessPolicy) {
  const guard = (req, res, method) => {
    const refusal = accessRefusal(req, accessPolicy);
    if (refusal !== void 0) {
      writeJson(res, 403, refusal);
      return false;
    }
    if (req.method !== method) {
      writeJson(res, 405, { error: `method not allowed: ${req.method}` });
      return false;
    }
    if (method === "POST" && !isJsonContentType(req)) {
      writeJson(res, 415, { error: "unsupported media type: POST endpoints require content-type: application/json" });
      return false;
    }
    return true;
  };
  const guardRaw = (req, res, method) => {
    if (!refuseUnlessAllowed(req, res)) return false;
    if (req.method !== method) {
      writeJson(res, 405, { error: `method not allowed: ${req.method}` });
      return false;
    }
    if (method === "POST" && !isRawContentType(req)) {
      writeJson(res, 415, {
        error: "unsupported media type: this endpoint accepts raw bytes and requires content-type: application/octet-stream"
      });
      return false;
    }
    return true;
  };
  function refuseUnlessAllowed(req, res) {
    const refusal = accessRefusal(req, accessPolicy);
    if (refusal === void 0) return true;
    writeJson(res, 403, { error: "forbidden" });
    return false;
  }
  return { guard, guardRaw, refuseUnlessAllowed };
}
function abortOnClientGone(res) {
  const controller = new AbortController();
  const onClose = () => {
    if (res.writableFinished !== true) controller.abort();
  };
  res.once?.("close", onClose);
  controller.signal.addEventListener("abort", () => {
    try {
      res.off?.("close", onClose);
    } catch {
    }
  }, { once: true });
  return controller.signal;
}
function codedError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}
function hostKeyMismatchFields(error) {
  if (error?.code !== "hostKeyMismatch" || error.mismatch == null) return {};
  return { code: error.code, mismatch: error.mismatch };
}
function hostKeyUnpinnedFields(error) {
  if (error?.code !== "hostKeyUnpinned" || error.unpinned == null) return {};
  return { code: error.code, unpinned: error.unpinned };
}
function isLoopbackBindHost(host) {
  if (host === "localhost" || host === "::1") return true;
  if (/^127(?:\.\d{1,3}){3}$/u.test(host)) return true;
  return /^::ffff:127(?:\.\d{1,3}){3}$/u.test(host);
}
function resolveAllowLan(input = {}) {
  const { configAllowLan, bindHost } = input ?? {};
  if (configAllowLan === true) return true;
  if (configAllowLan === false) return false;
  if (typeof bindHost !== "string") return false;
  let host = bindHost.trim().toLowerCase();
  if (host === "") return false;
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  const zoneIndex = host.indexOf("%");
  if (zoneIndex >= 0) host = host.slice(0, zoneIndex);
  if (isIP(host) === 0) return false;
  if (host === "0.0.0.0" || host === "::") return true;
  return !isLoopbackBindHost(host);
}
export {
  BODY_TOO_LARGE,
  abortOnClientGone,
  accessRefusal,
  codedError,
  hostKeyMismatchFields,
  hostKeyUnpinnedFields,
  isJsonContentType,
  isRawContentType,
  makeGuards,
  mediaTypeOf,
  queryParam,
  readJsonBody,
  refuseJsonBody,
  resolveAllowLan,
  statusForActionError,
  statusForDownloadError,
  trimmedParam,
  writeJson
};
