import { DEFAULT_LOCAL_TOOL_GROUPS, normalizeLocalToolGroups, validateLocalToolGroups } from "../core/tool-groups.js";
const FILE_VIEW_MODES = ["sidebar", "conversation"];
const TRANSFER_POLICIES = ["overwrite", "ask"];
const DEFAULT_TRANSFER_POLICY = "ask";
const EDITOR_FONT_MIN = 10;
const EDITOR_FONT_MAX = 30;
const EDITOR_FONT_SIZE_DEFAULT = 12;
function fontSizeInRange(value) {
  return Number.isInteger(value) && value >= EDITOR_FONT_MIN && value <= EDITOR_FONT_MAX;
}
function clampFontSize(value) {
  const size = Number(value);
  if (!Number.isFinite(size)) return EDITOR_FONT_SIZE_DEFAULT;
  return Math.min(EDITOR_FONT_MAX, Math.max(EDITOR_FONT_MIN, Math.round(size)));
}
const DEFAULT_PREFERENCES = Object.freeze({
  fileView: "sidebar",
  showFiles: false,
  hideComposer: true,
  editorFontSize: 12,
  transferPolicy: DEFAULT_TRANSFER_POLICY,
  localToolGroups: DEFAULT_LOCAL_TOOL_GROUPS
});
function preferencesOf(document) {
  const section = document?.preferences;
  if (section === null || typeof section !== "object" || Array.isArray(section)) {
    return { ...DEFAULT_PREFERENCES, localToolGroups: [...DEFAULT_LOCAL_TOOL_GROUPS] };
  }
  return {
    fileView: FILE_VIEW_MODES.includes(section.fileView) ? section.fileView : DEFAULT_PREFERENCES.fileView,
    showFiles: section.showFiles === true,
    // Only an explicit `false` opts out: a missing key means "never set", and
    // the default for a never-set key is the default, not the negation.
    hideComposer: section.hideComposer !== false,
    // A hand-edited store must not be able to publish a size the editor cannot
    // draw: clamp it into the editable range instead of trusting the file.
    editorFontSize: clampFontSize(section.editorFontSize),
    transferPolicy: TRANSFER_POLICIES.includes(section.transferPolicy) ? section.transferPolicy : DEFAULT_TRANSFER_POLICY,
    // A hand-edited list may name groups this build does not know; the tolerant
    // reader drops those silently and keeps the user's remaining selection.
    localToolGroups: normalizeLocalToolGroups(section.localToolGroups)
  };
}
function preferencesPatchOf(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "the request body must be a JSON object" };
  }
  const keys = Object.keys(body);
  const known = /* @__PURE__ */ new Set(["fileView", "showFiles", "hideComposer", "editorFontSize", "transferPolicy", "localToolGroups"]);
  const unknown = keys.find((key) => !known.has(key));
  if (unknown !== void 0) return { ok: false, error: `unknown preference: ${unknown}` };
  if (body.fileView !== void 0 && !FILE_VIEW_MODES.includes(body.fileView)) {
    return { ok: false, error: 'fileView must be "sidebar" or "conversation"' };
  }
  if (body.showFiles !== void 0 && typeof body.showFiles !== "boolean") {
    return { ok: false, error: "showFiles must be a boolean" };
  }
  if (body.hideComposer !== void 0 && typeof body.hideComposer !== "boolean") {
    return { ok: false, error: "hideComposer must be a boolean" };
  }
  if (body.editorFontSize !== void 0 && !fontSizeInRange(body.editorFontSize)) {
    return { ok: false, error: `editorFontSize must be an integer between ${EDITOR_FONT_MIN} and ${EDITOR_FONT_MAX}` };
  }
  if (body.transferPolicy !== void 0 && !TRANSFER_POLICIES.includes(body.transferPolicy)) {
    return { ok: false, error: 'transferPolicy must be "overwrite" or "ask"' };
  }
  if (body.localToolGroups !== void 0) {
    const groups = validateLocalToolGroups(body.localToolGroups);
    if (groups.ok !== true) return { ok: false, error: groups.error };
  }
  return {
    ok: true,
    patch: {
      ...body.fileView === void 0 ? {} : { fileView: body.fileView },
      ...body.showFiles === void 0 ? {} : { showFiles: body.showFiles },
      ...body.hideComposer === void 0 ? {} : { hideComposer: body.hideComposer },
      ...body.editorFontSize === void 0 ? {} : { editorFontSize: body.editorFontSize },
      ...body.transferPolicy === void 0 ? {} : { transferPolicy: body.transferPolicy },
      ...body.localToolGroups === void 0 ? {} : { localToolGroups: normalizeLocalToolGroups(body.localToolGroups) }
    }
  };
}
export {
  DEFAULT_PREFERENCES,
  DEFAULT_TRANSFER_POLICY,
  EDITOR_FONT_MAX,
  EDITOR_FONT_MIN,
  EDITOR_FONT_SIZE_DEFAULT,
  FILE_VIEW_MODES,
  TRANSFER_POLICIES,
  clampFontSize,
  fontSizeInRange,
  preferencesOf,
  preferencesPatchOf
};
