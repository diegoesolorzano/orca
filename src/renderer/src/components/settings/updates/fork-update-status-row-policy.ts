import { FORK_SELF_UPDATE_DISABLED } from '../../../../../shared/fork-build'
import type { UpdateStatusRowModel } from './update-status-row-model'

type UpdateStatusActionKind = UpdateStatusRowModel['action']['kind']

// Why (fork): installing the official release would drop the local patches, so the About row
// never offers download/install; the fork updates by merging upstream and rebuilding.
const SELF_UPDATE_ACTIONS = new Set<UpdateStatusActionKind>([
  'download',
  'progress',
  'restart',
  'retry-install',
  'quit'
])

export function applyForkUpdatePolicy(model: UpdateStatusRowModel): UpdateStatusRowModel {
  if (!FORK_SELF_UPDATE_DISABLED || !SELF_UPDATE_ACTIONS.has(model.action.kind)) {
    return model
  }
  return {
    ...model,
    action: { kind: 'check', busy: false, disabled: false },
    secondaryCheck: null
  }
}

export function showsForkUpdateNotice(model: UpdateStatusRowModel): boolean {
  const kind = model.line.kind
  return (
    FORK_SELF_UPDATE_DISABLED &&
    (kind === 'available' || kind === 'downloading' || kind === 'ready' || kind === 'installing')
  )
}
