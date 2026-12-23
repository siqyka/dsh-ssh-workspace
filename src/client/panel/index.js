import {
  API,
  fetchJson,
  HostKeyMismatchCard,
  forgetHostKeyFor,
  mismatchOf,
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
} from './02-panel.js'

/** @chunk client.panel.js */
const CHUNK = Object.freeze({
  name: 'client.panel.js',
  borrows: Object.freeze([
    'API',
    'fetchJson',
    'HostKeyMismatchCard',
    'forgetHostKeyFor',
    'mismatchOf',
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
