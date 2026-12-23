function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
function positive(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}
function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}
export {
  escapeRegExp,
  positive,
  shellQuote
};
