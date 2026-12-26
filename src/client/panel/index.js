/**
 * @source-order
 * index.js
 * helpers.js
 * panel.js
 * host-card.js
 */
import {
  API,
  fetchJson,
  HostKeyMismatchCard,
  HostKeyFirstTrustCard,
  forgetHostKeyFor,
  trustHostKeyFor,
  mismatchOf,
  unpinnedOf,
  fetchReportText,
  RemoteMarkIcon,
  GitHubIcon,
  ExternalLinkIcon,
  relativeTimeText,
  provenanceText,
  DialogSlot,
  DirectoryBrowser,
  HostEditor,
  HostPowerDialog,
  HostKeyTrustDialog,
  ConnectionFailureDialog,
  ReportDialog,
  notifyUser,
  toastError,
  useTransferActionsSlot,
  syncRemoteWorkspaceMarks,
  capabilityNotes,
  applyPreferences,
  noteServerCompatibility,
} from '@shiqyka/dsh-ssh-workspace'
import {
  RemoteWorkspacePanel,
} from './panel.js'

/** @chunk client.panel.js */
const CHUNK = Object.freeze({
  name: 'client.panel.js',
  borrows: Object.freeze([
    'API',
    'fetchJson',
    'HostKeyMismatchCard',
    'HostKeyFirstTrustCard',
    'forgetHostKeyFor',
    'trustHostKeyFor',
    'mismatchOf',
    'unpinnedOf',
    'fetchReportText',
    'RemoteMarkIcon',
    'GitHubIcon',
    'ExternalLinkIcon',
    'relativeTimeText',
    'provenanceText',
    'DialogSlot',
    'DirectoryBrowser',
    'HostEditor',
    'HostPowerDialog',
    'HostKeyTrustDialog',
    'ConnectionFailureDialog',
    'ReportDialog',
    'notifyUser',
    'toastError',
    'useTransferActionsSlot',
    'syncRemoteWorkspaceMarks',
    'capabilityNotes',
    'applyPreferences',
    'noteServerCompatibility',
  ]),
})

export {
  CHUNK,
  RemoteWorkspacePanel,
}
