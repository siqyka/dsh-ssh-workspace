function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
function positive(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}
function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}
function isValidHostKeyType(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9@._+-]{0,127}$/u.test(value) && !value.includes("..");
}
export {
  escapeRegExp,
  isValidHostKeyType,
  positive,
  shellQuote
};
