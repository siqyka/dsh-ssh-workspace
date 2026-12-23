/**
 * @source-order
 * index.js
 * stateless.js
 * locale.js
 * styles.js
 * icons.js
 * dialogs.js
 * panel.js
 * add-workspace.js
 * panel-icon.js
 * panel-page.js
 * marks.js
 * composer-bridge.js
 * queue.js
 * selection.js
 * file-panel-actions.js
 * tree-selection.js
 * history.js
 * preview.js
 * apply.js
 * bindings.js
 */
// =========================================================================
// Map of this file
// =========================================================================
//
// This bundle holds the API table and behavior installed during `apply`:
// file-tree and composer bridges and the transfer queue. Data and
// gesture-only behavior live in sibling chunks fetched via `require.async`.
//
// Boot chunks load in manifest batches; `client.chunks.js` is fetched
// first, and each chunk declares `borrows` (names exported at the bottom of
// this file) and `after` dependencies, verified by
// scripts/client-map.mjs --check-deps, tests/support/free-names.mjs and
// client-chunk-smoke.mjs. `client.fileview.js` also loads in `apply`
// because the first file click can beat a lazy fetch; its HTML preview is a
// strict sandbox. Other chunks load on demand. Editing this entry bumps
// the chunk URL revision so the host reloads it.
//
// Each section below has a `// ====` banner; keep these entries in matching
// order (checked by scripts/client-map.mjs and client-shape-smoke).
//
//   1. The stateless bottom layer, loaded in apply (all of it; in the chunk)
//   2. Locale, loaded in apply (the bindings; the tables are in the chunk)
//   3. Stylesheet, loaded in apply
//   4. SVG Icons, loaded in apply
//   5. Dialogs, loaded on demand (host editor / directory picker / report)
//   6. Main panel, loaded on demand (the dashboard itself)
//   7. Add-workspace flow, loaded on demand (the picker occupants)
//   8. Panel icon (sidebar row glyph)
//   9. Panel page wrapper
//  10. Remote-workspace marks, loaded in apply (the decoration; the pass is in the chunk)
//  11. Composer file bridge (drag / right-click → @ reference)
//  12. Transfer queue (batch uploads, progress overlay, cancellation)
//  13. Transfers from DSH's own file tree (row rename / delete)
//  14. File-panel header actions
//  15. Host file tree: Windows-style multi-select
//  16. Change-request tab: recent commit history
//  17. Preview in conversation (the file view tab; the view itself is in the chunk)
//  18. Plugin apply
//
// =========================================================================

export {
  API,
  ArrowLeftIcon,
  BROWSE_LIST_LIMIT,
  ChevronIcon,
  CloseIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FLOW_MENU_WIDTH_ROOMY,
  FileIcon,
  FolderIcon,
  GitHubIcon,
  GlobeIcon,
  HostKeyMismatchCard,
  PATH_PREVIEW_DEBOUNCE_MS,
  PauseIcon,
  PlayIcon,
  REMOTE_MARK_VIEWBOX,
  RefreshIcon,
  RemoteMarkIcon,
  TREE_ROW_SELECTOR,
  TransferProgressIcon,
  UploadIcon,
  backdropDismiss,
  capabilityNotes,
  childDirectoryPath,
  directoryDraft,
  directoryPath,
  draftDirectoryTarget,
  fetchJson,
  fetchReportText,
  forgetHostKeyFor,
  formatBytes,
  mismatchOf,
  modalLayer,
  narrowDirectoryEntries,
  orderedTransferQueueItems,
  provenanceText,
  queueItemPercent,
  refreshRemoteWorkspaceMarks,
  relativeTimeText,
  requestJson,
  rowReferenceKind,
  sortPickerEntries,
  syncRemoteWorkspaceMarks,
  toastError,
  transferQueueIsTerminal,
  truncateTransferName,
  unfoldRemoteSpelling,
} from './bindings.js'

export {
  useDialogA11y,
  useMenuKeyboard,
} from './icons.js'

export {
  DialogSlot,
  DirectoryBrowser,
  HostEditor,
  HostPowerDialog,
  ReportDialog,
  usePathDraftPreview,
} from './dialogs.js'

export {
  flowMenuPosition,
} from './add-workspace.js'

export {
  notifyUser,
} from './composer-bridge.js'

export {
  cancelTransferQueueItem,
  clearFinishedTransfers,
  pauseTransferQueueItem,
  resumeTransferQueueItem,
  retryTransferQueueItem,
  transferVerificationNote,
  useTransferActionsSlot,
  useTransferQueue,
} from './queue.js'

export {
  applyPreferences,
  filePreviewDecision,
  noteServerCompatibility,
  pickerShowsFiles,
  viewerOf,
} from './preview.js'

export {
  apply,
  inject,
} from './apply.js'
