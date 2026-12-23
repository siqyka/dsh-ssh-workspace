const CONNECT_ERROR_KINDS = Object.freeze({
  timeout: "timeout",
  refused: "refused",
  dns: "dns",
  unreachable: "unreachable",
  reset: "reset",
  protocol: "protocol",
  auth: "auth",
  hostkey: "hostkey",
  unknown: "unknown"
});
function messageOf(error) {
  return typeof error?.message === "string" ? error.message : "";
}
function codeOf(error) {
  return typeof error?.code === "string" ? error.code : void 0;
}
function levelOf(error) {
  return typeof error?.level === "string" ? error.level : void 0;
}
function classifyConnectError(error) {
  const message = messageOf(error);
  const code = codeOf(error);
  const level = levelOf(error);
  if (/host denied \(verification failed\)|host key verification failed/iu.test(message)) {
    return {
      kind: CONNECT_ERROR_KINDS.hostkey,
      summary: "the server presented a host key that was rejected",
      hint: 'The key does not match the one recorded for this host. Verify that a key change is legitimate, then use "forget host key" for this host in the remote-workspace panel and connect again; if you did not expect a key change, treat it as a possible man-in-the-middle and do not proceed.'
    };
  }
  if (level === "client-timeout" || code === "ETIMEDOUT" || /timed out while waiting for handshake/iu.test(message)) {
    return {
      kind: CONNECT_ERROR_KINDS.timeout,
      summary: "no answer from the server while connecting",
      hint: 'The host did not answer in time. Either the host was unreachable (wrong IP or port in the panel, the host is powered off, a firewall drops the packets, or a VPN / overlay tunnel between this machine and the host is down), or the port answered but the SSH handshake stalled (something that is not sshd owns the port, sshd is hung or badly overloaded, or a middle box interferes). Check the host is online and reachable — try "ssh -p <port> <user>@<host>" or "ping <host>" from this machine — then reconnect.'
    };
  }
  if (code === "ECONNREFUSED") {
    return {
      kind: CONNECT_ERROR_KINDS.refused,
      summary: "the server actively refused the connection on that port",
      hint: 'The host is reachable, but nothing is listening on the configured port: sshd may not be running, or the port saved in the panel is wrong. Check the sshd service on the host (e.g. "systemctl status sshd") and confirm the port in the panel matches the port sshd listens on.'
    };
  }
  if (level === "client-dns" || code === "ENOTFOUND" || code === "EAI_AGAIN" || /getaddrinfo /iu.test(message)) {
    return {
      kind: CONNECT_ERROR_KINDS.dns,
      summary: "the host name could not be resolved to an address",
      hint: 'This machine could not look up the host name: check the spelling of the host name or IP in the panel, and that it resolves from THIS machine (try "ping <host>" locally) — a name that resolves elsewhere but not here is still this failure.'
    };
  }
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH") {
    return {
      kind: CONNECT_ERROR_KINDS.unreachable,
      summary: "no network route to the host",
      hint: "Nothing routes to the host from this machine: confirm both are on the same network or subnet, that the VPN / tunnel carrying the route is up, and that the host is powered on."
    };
  }
  if (code === "ECONNRESET" || code === "ECONNABORTED") {
    return {
      kind: CONNECT_ERROR_KINDS.reset,
      summary: "the connection was cut while being established",
      hint: "Something reset the connection mid-way — transient network trouble, a strict firewall, or an intermediary device dropping the session. Retry once; if it keeps failing, check the network path (VPN, tunnel, firewall) between this machine and the host."
    };
  }
  if (/all configured authentication methods failed|authentication failed/iu.test(message)) {
    return {
      kind: CONNECT_ERROR_KINDS.auth,
      summary: "the server rejected the configured credentials",
      hint: 'Every authentication method the plugin offered was refused: check the user name, and the password / private key / agent configured for this host in the panel. A local "ssh <user>@<host>" with the same credentials shows whether the credentials or the plugin configuration is at fault.'
    };
  }
  if (level === "handshake" || level === "protocol" || /handshake|banner exchange|key exchange|algorithm negotiation|protocol mismatch/iu.test(message)) {
    return {
      kind: CONNECT_ERROR_KINDS.protocol,
      summary: "the SSH handshake broke before it completed",
      hint: 'The port answered but not with a working SSH server: another service may own the port, sshd may have crashed or be overloaded, or a middle box intercepts the session. "ssh -p <port> <user>@<host> -v" from this machine shows exactly where the handshake stops.'
    };
  }
  return {
    kind: CONNECT_ERROR_KINDS.unknown,
    summary: message !== "" ? message : "the connection failed",
    hint: 'No known failure pattern matched. Check the host is reachable and the credentials are right; the recent events in "ssh_workspace_status" often show when the failures started.'
  };
}
function enrichConnectError(alias, resolved, error, waitMs = void 0) {
  const { kind, summary, hint } = classifyConnectError(error);
  const user = typeof resolved?.user === "string" && resolved.user !== "" ? resolved.user : "unknown-user";
  const host = typeof resolved?.host === "string" && resolved.host !== "" ? resolved.host : "unknown-host";
  const port = resolved?.port ?? "?";
  const headline = kind === CONNECT_ERROR_KINDS.timeout && Number.isFinite(waitMs) && waitMs > 0 ? `${summary} (waited ${Math.round(waitMs / 1e3)}s)` : summary;
  const enriched = new Error(
    `host ${JSON.stringify(alias)} (${user}@${host}:${port}): ${headline}
${hint}`,
    { cause: error }
  );
  enriched.kind = kind;
  return enriched;
}
export {
  CONNECT_ERROR_KINDS,
  classifyConnectError,
  enrichConnectError
};
