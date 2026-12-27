/**
 * Live bindings published by the boot chunks.
 *
 * The chunks are fetched after this entry evaluates; these declarations keep
 * the factory-level names live without recreating the hand-written publish
 * stubs. `installBootBindings` copies the chunk exports into them once the
 * manifest batches have loaded.
 */
export {
  API,
  ArrowLeftIcon,
  BROWSE_LIST_LIMIT,
  COMPOSER_CARD_SELECTOR,
  ChevronIcon,
  CloseIcon,
  DELETE_COUNT_LIMIT,
  DRAG_MIME,
  DownloadIcon,
  ExternalLinkIcon,
  FLOW_MENU_WIDTH,
  FLOW_MENU_WIDTH_ROOMY,
  FLOW_PRIORITY,
  FORGE_TAB_GRACE_MS,
  FORGE_TAB_KEYS,
  FORGE_TAB_SHADOW_PRIORITY,
  FileIcon,
  FolderIcon,
  GitHubIcon,
  GlobeIcon,
  HostKeyFirstTrustCard,
  HostKeyMismatchCard,
  MENU_GLYPH_PATHS,
  NS,
  OS_TREE_SELECTOR,
  PANEL_ID,
  PANEL_ORDER,
  PATH_PREVIEW_DEBOUNCE_MS,
  PauseIcon,
  PlayIcon,
  REMOTE_MARK_VIEWBOX,
  RefreshIcon,
  RemoteMarkIcon,
  SELECTION_EMPTY,
  ServerIcon,
  TASK_MENU_ATTR,
  TOAST_DISMISS_MS,
  TRANSFER_QUEUE_LIMIT_PER_HOST,
  TRANSFER_QUEUE_LIMIT_TOTAL,
  TRANSFER_QUEUE_UPLOAD_LIMIT,
  TRAY_ARROW_PATHS,
  TRAY_BASE_PATH,
  TREE_BODY_SELECTOR,
  TREE_ROW_SELECTOR,
  TransferProgressIcon,
  UploadIcon,
  absentForgeHook,
  aliasOfSession,
  applyParams,
  applyTreeSelection,
  backdropDismiss,
  blankMenuScopeOf,
  capabilityNotes,
  childDirectoryPath,
  clearOsDropHighlight,
  clearTreeTextSelection,
  countDeleteContents,
  createMenuSeparator,
  createOperationController,
  createSessionCatchUp,
  dictionaryForLocale,
  directoryDraft,
  directoryPath,
  draftDirectoryTarget,
  dragPayloadFrom,
  dropFolderNames,
  dropOffsetFromEvent,
  dropPointFromEvent,
  en,
  entryNameOf,
  fetchJson,
  fetchReportText,
  filesTransferOf,
  firstClaim,
  focusSoleComposer,
  focusTreeCursor,
  focusableWithin,
  focusedElement,
  forgeFaceOf,
  forgeHookCache,
  forgeTabShadowDisposers,
  forgetHostKeyFor,
  trustHostKeyFor,
  formatBytes,
  hasForwardingDirectoryFlow,
  hasSlotTabHook,
  hideDropCaret,
  identity,
  injectStyles,
  installBootBindings,
  installRemoteWorkspaceMarks,
  isForgeTabEntry,
  isNetworkFailure,
  isUsableForgeSplit,
  joinLocalPath,
  joinRemoteDir,
  lastPreviewDecision,
  localBlankTargetOf,
  makeLocalPicker,
  makeTranslate,
  mentionToken,
  mismatchOf,
  unpinnedOf,
  modalLayer,
  mutationPolicyOf,
  narrowDirectoryEntries,
  nextMenuIndex,
  normalizeRoot,
  officialTranslateSeat,
  orderedTransferQueueItems,
  osDropPlan,
  pickDirTarget,
  pickFileTarget,
  pickLocalFiles,
  pollUntil,
  postFileInChunks,
  postUploadChunk,
  provenanceText,
  queueDrain,
  queueItemPercent,
  queueReduce,
  randomHexId,
  readComposerRoot,
  readResponseBlob,
  referenceFor,
  refreshFilesPanel,
  refreshRemoteWorkspaceMarks,
  relativeDirOf,
  relativeTimeText,
  rememberTreeSelection,
  remoteDirOf,
  remoteTargetOf,
  renameAnchorOf,
  requestJson,
  resolveBrowseFlow,
  resolveComposerTarget,
  resolveTargets,
  resolveTreeAnchor,
  responseErrorText,
  rowOfPath,
  rowReferenceKind,
  saveViaAnchor,
  scheduleRemoteMarks,
  selectReduce,
  selectToastDetail,
  selectionRange,
  setForgeTabShadowDisposers,
  setLastPreviewDecision,
  setOsDropHighlight,
  showDropCaret,
  sortPickerEntries,
  splitForgeFace,
  splitOversizeFiles,
  streamIntoHandle,
  subscribeTransferActionsSlot,
  subscribeTransferQueue,
  syncRemoteWorkspaceMarks,
  toastActionOf,
  toastCopyText,
  toastError,
  toastModel,
  transferActionsSlotListeners,
  transferCancelledError,
  transferPausedError,
  transferQueueActiveCount,
  transferQueueIsTerminal,
  transferQueueListeners,
  transferQueueNextSpeed,
  transferQueueProgress,
  transferQueueWorkers,
  treeAnchorPath,
  treeContainerOf,
  treeRootOf,
  treeRootOfContainer,
  treeRowModel,
  treeRowSelectable,
  treeScopeKeyOf,
  treeSelectableRows,
  treeSelectedItems,
  treeSelectionContainers,
  treeSelectionScopes,
  treeSelectionStates,
  treeSessionOfContainer,
  truncateTransferName,
  unfoldRemoteSpelling,
  walkDroppedTree,
  zh,
}

let API = undefined
let BROWSE_LIST_LIMIT = undefined
let COMPOSER_CARD_SELECTOR = undefined
let DELETE_COUNT_LIMIT = undefined
let DRAG_MIME = undefined
let FLOW_MENU_WIDTH = undefined
let FLOW_MENU_WIDTH_ROOMY = undefined
let FLOW_PRIORITY = undefined
let FORGE_TAB_GRACE_MS = undefined
let FORGE_TAB_KEYS = undefined
let FORGE_TAB_SHADOW_PRIORITY = undefined
let MENU_GLYPH_PATHS = undefined
let OS_TREE_SELECTOR = undefined
let PANEL_ID = undefined
let PANEL_ORDER = undefined
let PATH_PREVIEW_DEBOUNCE_MS = undefined
let TASK_MENU_ATTR = undefined
let TOAST_DISMISS_MS = undefined
let TREE_BODY_SELECTOR = undefined
let TREE_ROW_SELECTOR = undefined
let absentForgeHook = undefined
let applyTreeSelection = undefined
let backdropDismiss = undefined
let blankMenuScopeOf = undefined
let capabilityNotes = undefined
let childDirectoryPath = undefined
let clearOsDropHighlight = undefined
let clearTreeTextSelection = undefined
let countDeleteContents = undefined
let createMenuSeparator = undefined
let createOperationController = undefined
let createSessionCatchUp = undefined
let directoryDraft = undefined
let directoryPath = undefined
let draftDirectoryTarget = undefined
let dropFolderNames = undefined
let dragPayloadFrom = undefined
let dropOffsetFromEvent = undefined
let dropPointFromEvent = undefined
let entryNameOf = undefined
let fetchJson = undefined
let fetchReportText = undefined
let filesTransferOf = undefined
let HostKeyMismatchCard = undefined
let HostKeyFirstTrustCard = undefined
let forgetHostKeyFor = undefined
let trustHostKeyFor = undefined
let mismatchOf = undefined
let unpinnedOf = undefined
let firstClaim = undefined
let focusSoleComposer = undefined
let focusTreeCursor = undefined
let focusableWithin = undefined
let focusedElement = undefined
let forgeFaceOf = undefined
let forgeHookCache = undefined
let formatBytes = undefined
let hasSlotTabHook = undefined
let hideDropCaret = undefined
let identity = undefined
let isForgeTabEntry = undefined
let isNetworkFailure = undefined
let isUsableForgeSplit = undefined
let joinLocalPath = undefined
let joinRemoteDir = undefined
let localBlankTargetOf = undefined
let makeLocalPicker = undefined
let mentionToken = undefined
let modalLayer = undefined
let mutationPolicyOf = undefined
let narrowDirectoryEntries = undefined
let sortPickerEntries = undefined
let nextMenuIndex = undefined
let normalizeRoot = undefined
let officialTranslateSeat = undefined
let osDropPlan = undefined
let pickDirTarget = undefined
let pickFileTarget = undefined
let pickLocalFiles = undefined
let pollUntil = undefined
let postFileInChunks = undefined
let postUploadChunk = undefined
let randomHexId = undefined
let readComposerRoot = undefined
let readResponseBlob = undefined
let referenceFor = undefined
let refreshFilesPanel = undefined
let relativeDirOf = undefined
let rememberTreeSelection = undefined
let remoteDirOf = undefined
let remoteTargetOf = undefined
let renameAnchorOf = undefined
let requestJson = undefined
let hasForwardingDirectoryFlow = undefined
let resolveBrowseFlow = undefined
let resolveComposerTarget = undefined
let resolveTargets = undefined
let resolveTreeAnchor = undefined
let responseErrorText = undefined
let rowOfPath = undefined
let rowReferenceKind = undefined
let saveViaAnchor = undefined
let selectToastDetail = undefined
let setOsDropHighlight = undefined
let showDropCaret = undefined
let splitForgeFace = undefined
let streamIntoHandle = undefined
let subscribeTransferActionsSlot = undefined
let subscribeTransferQueue = undefined
let toastActionOf = undefined
let toastCopyText = undefined
let toastError = undefined
let toastModel = undefined
let transferActionsSlotListeners = undefined
let transferCancelledError = undefined
let transferPausedError = undefined
let transferQueueListeners = undefined
let transferQueueWorkers = undefined
let treeAnchorPath = undefined
let treeContainerOf = undefined
let treeRootOf = undefined
let treeRootOfContainer = undefined
let treeRowModel = undefined
let treeRowSelectable = undefined
let treeScopeKeyOf = undefined
let treeSelectableRows = undefined
let treeSelectedItems = undefined
let treeSelectionContainers = undefined
let treeSelectionScopes = undefined
let treeSelectionStates = undefined
let treeSessionOfContainer = undefined
let unfoldRemoteSpelling = undefined
let walkDroppedTree = undefined
let NS = 'dsh-ssh-workspace'
let zh = {}
let en = {}
let applyParams = (text) => text
let makeTranslate = () => (key) => key
let dictionaryForLocale = (active, zhTable, enTable) => zhTable
let relativeTimeText = () => ''
let provenanceText = () => undefined
let injectStyles = () => {}
let REMOTE_MARK_VIEWBOX = ''
let RemoteMarkIcon = () => null
let ServerIcon = () => null
let FolderIcon = () => null
let FileIcon = () => null
let GlobeIcon = () => null
let ArrowLeftIcon = () => null
let CloseIcon = () => null
let PauseIcon = () => null
let PlayIcon = () => null
let RefreshIcon = () => null
let ChevronIcon = () => null
let TRAY_BASE_PATH = ''
let TRAY_ARROW_PATHS = {}
let DownloadIcon = () => null
let UploadIcon = () => null
let TransferProgressIcon = () => null
let GitHubIcon = () => null
let ExternalLinkIcon = () => null
let installRemoteWorkspaceMarks = () => {}
let refreshRemoteWorkspaceMarks = async () => {}
let syncRemoteWorkspaceMarks = () => {}
let scheduleRemoteMarks = () => {}
let aliasOfSession = () => ''
let SELECTION_EMPTY = Object.freeze({ ids: Object.freeze([]), anchor: null, cursor: null, navigate: null })
let selectionRange = (rows, from, to) => []
let selectReduce = (state) => state
let TRANSFER_QUEUE_LIMIT_TOTAL = 2
let TRANSFER_QUEUE_LIMIT_PER_HOST = 1
let TRANSFER_QUEUE_UPLOAD_LIMIT = 1024 * 1024 * 1024
let queueReduce = () => ({ items: [] })
let queueDrain = () => []
let queueItemPercent = () => null
let orderedTransferQueueItems = (items) => items
let transferQueueActiveCount = () => 0
let transferQueueIsTerminal = () => false
let transferQueueNextSpeed = (item) => item
let transferQueueProgress = (items) => ({ direction: null, percent: null, live: false, done: 0, total: 0 })
let truncateTransferName = (name) => name
let splitOversizeFiles = (files) => ({ accepted: files, rejected: [] })
let forgeTabShadowDisposers = null
let lastPreviewDecision = null

function installBootBindings (loaded) {
  const kernel = loaded.get('client.kernel.js')
  const icons = loaded.get('client.icons.js')
  // Every name below must also appear in `client.kernel.js`'s own
  // `Object.assign(exports, {…})`. A name the kernel defines but forgets to
  // export arrives as `undefined` here, and nothing complains until a caller
  // invokes it — that is how "sortPickerEntries is not a function" surfaced
  // from the directory pickers. The file-preview suite diffs these two lists.
  ;({
    API, BROWSE_LIST_LIMIT, COMPOSER_CARD_SELECTOR, DELETE_COUNT_LIMIT,
    DRAG_MIME, FLOW_MENU_WIDTH, FLOW_MENU_WIDTH_ROOMY, FLOW_PRIORITY,
    FORGE_TAB_GRACE_MS, FORGE_TAB_KEYS, FORGE_TAB_SHADOW_PRIORITY,
    MENU_GLYPH_PATHS, OS_TREE_SELECTOR, PANEL_ID, PANEL_ORDER,
    PATH_PREVIEW_DEBOUNCE_MS, TASK_MENU_ATTR, TOAST_DISMISS_MS,
    TREE_BODY_SELECTOR, TREE_ROW_SELECTOR, absentForgeHook,
    applyTreeSelection, backdropDismiss, blankMenuScopeOf, capabilityNotes,
    childDirectoryPath, clearOsDropHighlight, clearTreeTextSelection,
    countDeleteContents, createMenuSeparator, createOperationController, createSessionCatchUp,
    directoryDraft, directoryPath, draftDirectoryTarget, dragPayloadFrom,
    dropFolderNames,
    dropOffsetFromEvent, dropPointFromEvent, entryNameOf, fetchJson,
    fetchReportText, filesTransferOf, firstClaim, focusSoleComposer,
    focusTreeCursor, focusableWithin, focusedElement, forgeFaceOf,
    forgeHookCache, forgetHostKeyFor, formatBytes, HostKeyMismatchCard, HostKeyFirstTrustCard, hasSlotTabHook, hideDropCaret, identity,
    isForgeTabEntry, isNetworkFailure, isUsableForgeSplit, joinLocalPath, joinRemoteDir,
    localBlankTargetOf, makeLocalPicker, mentionToken, modalLayer,
    mismatchOf, unpinnedOf, trustHostKeyFor, mutationPolicyOf, narrowDirectoryEntries, sortPickerEntries,
    nextMenuIndex, normalizeRoot,
    officialTranslateSeat, osDropPlan, pickDirTarget, pickFileTarget,
    pickLocalFiles, pollUntil, postFileInChunks, postUploadChunk, randomHexId,
    readComposerRoot, readResponseBlob, referenceFor, refreshFilesPanel, relativeDirOf,
    rememberTreeSelection, remoteDirOf, remoteTargetOf, renameAnchorOf,
    requestJson,
    hasForwardingDirectoryFlow, resolveBrowseFlow, resolveComposerTarget, resolveTargets,
    resolveTreeAnchor, responseErrorText, rowOfPath, rowReferenceKind,
    saveViaAnchor, selectToastDetail, setOsDropHighlight, showDropCaret,
    splitForgeFace, streamIntoHandle,
    subscribeTransferActionsSlot, subscribeTransferQueue, toastActionOf,
    toastCopyText, toastError, toastModel, transferActionsSlotListeners,
    transferCancelledError, transferPausedError, transferQueueListeners,
    transferQueueWorkers, treeAnchorPath, treeContainerOf, treeRootOf,
    treeRootOfContainer, treeRowModel, treeRowSelectable, treeScopeKeyOf,
    treeSelectableRows, treeSelectedItems, treeSelectionContainers,
    treeSelectionScopes, treeSelectionStates, treeSessionOfContainer,
    unfoldRemoteSpelling, walkDroppedTree,
  } = kernel)

  // `REMOTE_MARK_VIEWBOX` is a value read when marks initialize, not a lazy
  // component; `client.marks.js` names icons in `after` so marks never build
  // with an empty viewBox and draw every path outside the visible box.
  ;({
    REMOTE_MARK_VIEWBOX, RemoteMarkIcon, ServerIcon, FolderIcon, FileIcon, GlobeIcon,
    ArrowLeftIcon, CloseIcon, PauseIcon, PlayIcon, RefreshIcon, ChevronIcon, TRAY_BASE_PATH,
    TRAY_ARROW_PATHS, DownloadIcon, UploadIcon, TransferProgressIcon, GitHubIcon, ExternalLinkIcon,
  } = icons)

  // The rest of the boot set. `marks` is in a batch of its own (it names the
  // kernel and the icons in `after`); the other four borrow nothing, so they
  // were fetched alongside the kernel and the icons above.
  const locale = loaded.get('client.locale.js')
  const styles = loaded.get('client.styles.js')
  const queue = loaded.get('client.queue.js')
  const selection = loaded.get('client.selection.js')
  const marks = loaded.get('client.marks.js')
  ;({ NS, zh, en, applyParams, makeTranslate, dictionaryForLocale, relativeTimeText, provenanceText } = locale)
  ;({ injectStyles } = styles)
  ;({
    TRANSFER_QUEUE_LIMIT_TOTAL, TRANSFER_QUEUE_LIMIT_PER_HOST, TRANSFER_QUEUE_UPLOAD_LIMIT,
    queueReduce, queueDrain, queueItemPercent, orderedTransferQueueItems,
    splitOversizeFiles, transferQueueActiveCount, transferQueueIsTerminal,
    transferQueueNextSpeed, transferQueueProgress, truncateTransferName,
  } = queue)
  ;({ SELECTION_EMPTY, selectReduce, selectionRange } = selection)
  ;({
    installRemoteWorkspaceMarks, refreshRemoteWorkspaceMarks,
    syncRemoteWorkspaceMarks, scheduleRemoteMarks, aliasOfSession,
  } = marks)
}

function setLastPreviewDecision (value) {
  lastPreviewDecision = value
}

function setForgeTabShadowDisposers (value) {
  forgeTabShadowDisposers = value
}
