/**
 * @source-order
 * index.js
 * core.js
 * highlight.js
 * tab-store.js
 * editor-panel.js
 * pager.js
 */
import {
  API,
  ChevronIcon,
  CloseIcon,
  formatBytes,
  modalLayer,
  requestJson,
} from '@shiqyka/dsh-ssh-workspace'
import {
  EDITOR_FONT_MAX,
  EDITOR_FONT_MIN,
  EDITOR_FONT_SIZE_DEFAULT,
  EDITOR_LINE_HEIGHT,
  FIND_MATCH_CAP,
  FileEditAction,
  clampFontSize,
  expectedTokens,
  findMatches,
  fontSizeOf,
  gutterNumbers,
  gutterWidth,
  isDirty,
  lineCount,
  lineHeightFor,
  lineIndexOf,
  movedTokenOnly,
  paneBoxOf,
  refusalKey,
  revealScrollTop,
  stepMatchIndex,
  useSelfCorrectingOffset,
} from './core.js'
import {
  HIGHLIGHT_MAX_CHARS,
  HIGHLIGHT_OVERSCAN,
  LANGUAGES,
  createHighlightCache,
  firstChangedLine,
  highlightEnabled,
  highlightLine,
  languageOfPath,
  syncHighlightCache,
  tokenSpans,
  tokensAt,
  visibleLineRange,
} from './highlight.js'
import {
  createTabStore,
} from './tab-store.js'
import {
  FileEditorPanel,
} from './editor-panel.js'
import {
  EditIcon,
  FilePagerPanel,
  PAGE_BYTES,
  pageOf,
} from './pager.js'

/** @chunk client.editor.js */
const CHUNK = Object.freeze({
  name: 'client.editor.js',
  borrows: Object.freeze([
    'API',
    'ChevronIcon',
    'CloseIcon',
    'formatBytes',
    'modalLayer',
    'requestJson',
  ]),
})

export {
  CHUNK,
  EDITOR_FONT_MAX,
  EDITOR_FONT_MIN,
  EDITOR_FONT_SIZE_DEFAULT,
  EDITOR_LINE_HEIGHT,
  EditIcon,
  FIND_MATCH_CAP,
  FileEditAction,
  FileEditorPanel,
  FilePagerPanel,
  HIGHLIGHT_MAX_CHARS,
  HIGHLIGHT_OVERSCAN,
  LANGUAGES,
  PAGE_BYTES,
  clampFontSize,
  createHighlightCache,
  createTabStore,
  expectedTokens,
  findMatches,
  firstChangedLine,
  fontSizeOf,
  gutterNumbers,
  gutterWidth,
  highlightEnabled,
  highlightLine,
  isDirty,
  languageOfPath,
  lineCount,
  lineHeightFor,
  lineIndexOf,
  movedTokenOnly,
  pageOf,
  paneBoxOf,
  refusalKey,
  revealScrollTop,
  stepMatchIndex,
  syncHighlightCache,
  tokenSpans,
  tokensAt,
  useSelfCorrectingOffset,
  visibleLineRange,
}
