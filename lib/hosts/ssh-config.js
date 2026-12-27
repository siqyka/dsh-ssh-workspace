import { escapeRegExp } from "../core/shared.js";
const CONFIG_LINE = /^([A-Za-z][A-Za-z0-9]*)[\s=]+(.+)$/u;
function sectionsOf(text) {
  let current = { kind: "top", patterns: [], entries: [] };
  const sections = [current];
  for (const rawLine of String(text ?? "").split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = CONFIG_LINE.exec(line);
    if (match === null) continue;
    const keyword = match[1].toLowerCase();
    if (keyword === "host" || keyword === "match") {
      current = { kind: keyword, patterns: match[2].trim().split(/\s+/u).filter(Boolean), entries: [] };
      sections.push(current);
      continue;
    }
    current.entries.push({ keyword, value: match[2].trim() });
  }
  return sections;
}
function patternMatches(pattern, alias) {
  const source = pattern.split("*").map((part) => part.split("?").map(escapeRegExp).join(".")).join(".*");
  return new RegExp(`^${source}$`, "u").test(alias);
}
function selects(section, alias) {
  if (section.kind === "match") return matchSelects(section.patterns, alias).selects;
  if (section.kind === "top") return true;
  if (section.kind !== "host") return false;
  const positive = section.patterns.filter((pattern) => !pattern.startsWith("!"));
  const negative = section.patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1));
  return positive.some((pattern) => patternMatches(pattern, alias)) && !negative.some((pattern) => patternMatches(pattern, alias));
}
function isExact(section, alias) {
  return section.kind === "host" && section.patterns.includes(alias) && selects(section, alias);
}
const EVALUABLE_CRITERIA = Object.freeze(/* @__PURE__ */ new Set(["host", "originalhost", "all"]));
const REFUSED_CRITERIA = Object.freeze(/* @__PURE__ */ new Set(["exec"]));
const DEFERRED_CRITERIA = Object.freeze(/* @__PURE__ */ new Set([
  "user",
  "localuser",
  "address",
  "localaddress",
  "port",
  "final"
]));
function parseMatchConditions(tokens) {
  const conditions = [];
  const problems = [];
  let index = 0;
  while (index < tokens.length) {
    const token = String(tokens[index]);
    const criterion = token.toLowerCase();
    index += 1;
    if (criterion === "all") {
      conditions.push({ criterion: "all" });
      continue;
    }
    if (!EVALUABLE_CRITERIA.has(criterion) && !REFUSED_CRITERIA.has(criterion) && !DEFERRED_CRITERIA.has(criterion)) {
      problems.push(`unknown Match criterion ${JSON.stringify(token)}`);
      continue;
    }
    const values = [];
    while (index < tokens.length) {
      const candidate = String(tokens[index]);
      if (EVALUABLE_CRITERIA.has(candidate.toLowerCase()) || REFUSED_CRITERIA.has(candidate.toLowerCase()) || DEFERRED_CRITERIA.has(candidate.toLowerCase())) break;
      values.push(candidate);
      index += 1;
    }
    if (criterion === "host" || criterion === "originalhost") {
      const patterns = values.flatMap((value) => value.split(",").map((part) => part.trim()).filter(Boolean));
      if (patterns.length === 0) problems.push(`Match ${criterion} has no pattern`);
      conditions.push({ criterion, patterns });
      continue;
    }
    conditions.push({ criterion, value: values.join(" ") });
  }
  return { conditions, problems };
}
function matchSelects(tokens, alias) {
  const { conditions, problems } = parseMatchConditions(tokens);
  if (problems.length > 0) return { selects: false, undecidable: problems[0] };
  if (conditions.length === 0) return { selects: false, undecidable: "the Match line has no condition" };
  for (const condition of conditions) {
    if (condition.criterion === "all") continue;
    if (REFUSED_CRITERIA.has(condition.criterion)) {
      return { selects: false, refused: `Match ${condition.criterion} would run a local command, which this plugin does not do` };
    }
    if (DEFERRED_CRITERIA.has(condition.criterion)) {
      return { selects: false, undecidable: `Match ${condition.criterion} needs a live connection` };
    }
    const patterns = condition.patterns ?? [];
    const negative = patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1));
    const positive = patterns.filter((pattern) => !pattern.startsWith("!"));
    const matched = positive.some((pattern) => patternMatches(pattern, alias));
    if (!matched || negative.some((pattern) => patternMatches(pattern, alias))) return { selects: false };
  }
  return { selects: true };
}
const MAX_JUMPS = 8;
function parseHop(token) {
  const text = String(token).trim();
  if (text === "") return void 0;
  let user;
  let rest = text;
  const at = rest.lastIndexOf("@");
  if (at >= 0) {
    user = rest.slice(0, at);
    rest = rest.slice(at + 1);
    if (user === "") throw new Error(`invalid jump hop ${JSON.stringify(text)}: the user part is empty`);
  }
  let host = rest;
  let port;
  const bracket = /^\[([^\]]+)\](?::(\d+))?$/u.exec(rest);
  if (bracket !== null) {
    host = bracket[1];
    if (bracket[2] !== void 0) port = Number.parseInt(bracket[2], 10);
  } else {
    const colon = rest.lastIndexOf(":");
    if (colon >= 0) {
      host = rest.slice(0, colon);
      const portText = rest.slice(colon + 1);
      if (!/^\d+$/u.test(portText)) {
        throw new Error(`invalid jump hop ${JSON.stringify(text)}: ${JSON.stringify(portText)} is not a port number`);
      }
      port = Number.parseInt(portText, 10);
    }
  }
  if (host === "") throw new Error(`invalid jump hop ${JSON.stringify(text)}: the host part is empty`);
  if (port !== void 0 && (port < 1 || port > 65535)) {
    throw new Error(`invalid jump hop ${JSON.stringify(text)}: port ${port} is out of range`);
  }
  return { host, ...port === void 0 ? {} : { port }, ...user === void 0 ? {} : { user } };
}
function parseJumpChain(value) {
  if (value === void 0 || value === null) return { kind: "direct" };
  const tokens = Array.isArray(value) ? value.flatMap((item) => String(item).split(",")) : String(value).split(",");
  const trimmed = tokens.map((token) => token.trim()).filter((token) => token !== "");
  if (trimmed.length === 0) return { kind: "direct" };
  if (trimmed.length === 1 && trimmed[0].toLowerCase() === "none") return { kind: "direct" };
  if (trimmed.length > MAX_JUMPS) {
    throw new Error(`ProxyJump lists ${trimmed.length} hops, more than the ${MAX_JUMPS} this plugin supports`);
  }
  const hops = [];
  for (const token of trimmed) {
    if (token.toLowerCase() === "none") {
      throw new Error("ProxyJump mixes `none` into a list of hops; `none` must be the whole value");
    }
    const hop = parseHop(token);
    if (hop !== void 0) hops.push(hop);
  }
  if (hops.length === 0) return { kind: "direct" };
  return { kind: "chain", hops };
}
function checkJumpChain(chain, alias) {
  if (chain?.kind !== "chain") return { ok: true };
  const target = String(alias).toLowerCase();
  const seen = /* @__PURE__ */ new Set();
  for (const hop of chain.hops) {
    const key = hop.host.toLowerCase();
    if (hop.host.toLowerCase() === target) {
      return { ok: false, error: `host ${JSON.stringify(alias)} lists itself as a ProxyJump hop, which cannot terminate` };
    }
    if (seen.has(key)) {
      return { ok: false, error: `host ${JSON.stringify(alias)} lists ${JSON.stringify(hop.host)} twice in its ProxyJump chain` };
    }
    seen.add(key);
  }
  return { ok: true };
}
function describeChain(chain) {
  if (chain?.kind !== "chain" || chain.hops === void 0 || chain.hops.length === 0) return "direct connection";
  const hops = chain.hops.map((hop) => `${hop.user === void 0 ? "" : `${hop.user}@`}${hop.host}${hop.port === void 0 ? "" : `:${hop.port}`}`);
  return `via ${hops.join(" → ")}`;
}
function normalizeJumpChain(value, alias) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error("proxyJump must be an array of strings");
  }
  const tokens = value.flatMap((item) => item.split(",")).map((item) => item.trim()).filter((item) => item !== "");
  const chain = parseJumpChain(tokens);
  const verdict = checkJumpChain(chain, alias);
  if (verdict.ok !== true) throw new Error(verdict.error);
  return chain.kind === "chain" ? tokens : [];
}
export {
  CONFIG_LINE,
  DEFERRED_CRITERIA,
  EVALUABLE_CRITERIA,
  MAX_JUMPS,
  REFUSED_CRITERIA,
  checkJumpChain,
  describeChain,
  isExact,
  matchSelects,
  normalizeJumpChain,
  parseHop,
  parseJumpChain,
  parseMatchConditions,
  patternMatches,
  sectionsOf,
  selects
};
