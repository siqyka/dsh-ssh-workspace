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
export {
  CONFIG_LINE,
  DEFERRED_CRITERIA,
  EVALUABLE_CRITERIA,
  REFUSED_CRITERIA,
  isExact,
  matchSelects,
  parseMatchConditions,
  patternMatches,
  sectionsOf,
  selects
};
