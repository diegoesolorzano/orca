import { dirname } from 'node:path'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { assertNoPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import { invalidateWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { bumpWorktreeScanGeneration } from '../catalog/worktree-scan-cache'
import {
  worktreeAddTimeoutMessage,
  type AddWorktreeOptions,
  type AddWorktreeResult
} from '../worktree-operation-options'
import { isFullGitObjectId } from '../../refs/resolution/commit-object-ref'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { supportsGitHookRun } from './git-hook-run-support'
import {
  configurePushAutoSetupRemote,
  persistWorktreeCreationBase,
  resolveWorktreeAddBaseContext,
  trackReusedBranchRemoteBase,
  trackSameNameRemoteBase,
  type WorktreeAddBaseContext
} from './worktree-add-base-config'
import { runWorktreeAddWithMissingRegistrationRecovery } from './worktree-add-missing-registration'
import { formatWorktreeStartPoint, resolveWorktreeBaseCommitOid } from './worktree-base-ref-probe'
import { createWorktreeCheckoutProgressReader } from './worktree-checkout-progress'
import { addWorktreeWithCowTemplate } from './worktree-cow-add'
import { getReadyCowTemplate } from './worktree-cow-template'
import { finishGitCryptWorktreeCheckout, planGitCryptWorktreeAdd } from './worktree-git-crypt-keys'

export {
  configurePushAutoSetupRemote,
  persistWorktreeCreationBase,
  resolveWorktreeAddBaseContext,
  trackSameNameRemoteBase
} from './worktree-add-base-config'

type AddWorktreeOutcome = {
  result: AddWorktreeResult
  startOid?: string
  updateCheckedOutLocalBase?: () => void
}

/** Create a worktree; new branches record base lineage and may enable repo-wide push.autoSetupRemote. */
export async function addWorktree(
  ...args: Parameters<typeof addWorktreeDeferringLocalBaseUpdate>
): Promise<AddWorktreeResult> {
  const { result, updateCheckedOutLocalBase } = await addWorktreeDeferringLocalBaseUpdate(...args)
  updateCheckedOutLocalBase?.()
  return result
}

/** For callers with checkout work left: they start the checked-out base update once it is done. */
export async function addWorktreeDeferringLocalBaseUpdate(
  ...args: Parameters<typeof performAddWorktree>
): Promise<AddWorktreeOutcome> {
  try {
    return await withRepoRefMaintenancePaused('worktree-add', () =>
      runWithGitReadCacheInvalidation(() => performAddWorktree(...args))
    )
  } finally {
    bumpWorktreeScanGeneration(args[0])
  }
}

async function performAddWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
  baseBranch?: string,
  refreshLocalBaseRef = false,
  noCheckout = false,
  options: AddWorktreeOptions = {}
): Promise<AddWorktreeOutcome> {
  // Wait for background removal ownership to end before reusing its path or branch.
  assertNoPendingWorktreeRemovalConflict(repoPath, { worktreePath, branch })
  let baseContext: WorktreeAddBaseContext | undefined
  let startPoint: string | undefined
  let startOid: string | undefined
  const args = ['worktree', 'add']
  let effectiveBase: string | undefined
  if (options.trackRemoteBranch && !baseBranch) {
    throw new Error('Reuse branch requires a remote-tracking ref when the local branch is missing.')
  }
  // Overlaps base resolution; never rejects.
  const checkoutWorkersArgs = noCheckout ? [] : checkoutWorkersGitArgs(repoPath, options)
  // Why (fork): git-crypt repos defer checkout until the worktree has the keys (see fork notes).
  const gitCrypt = await planGitCryptWorktreeAdd(repoPath, noCheckout, args, options)
  if (options.checkoutExistingBranch) {
    args.push(worktreePath, branch)
  } else {
    // Avoid inheriting the base's upstream; same-name remote bases are tracked explicitly afterward.
    args.push('--no-track', '-b', branch, worktreePath)
    if (baseBranch) {
      baseContext = await resolveWorktreeAddBaseContext(
        repoPath,
        baseBranch,
        refreshLocalBaseRef,
        options,
        branch
      )
      effectiveBase = baseContext.effectiveBase
      if (options.trackRemoteBranch && !effectiveBase.startsWith('refs/remotes/')) {
        throw new Error(
          'Reuse branch requires a remote-tracking ref when the local branch is missing.'
        )
      }
    }
    startOid = noCheckout
      ? await sparseStartOid(repoPath, baseContext, options)
      : baseContext?.effectiveBaseOid
    if (effectiveBase || startOid) {
      startPoint = formatWorktreeStartPoint(effectiveBase ?? 'HEAD', startOid)
      args.push(startPoint)
    }
  }
  const base = startPoint ? { ...baseContext, startPoint } : undefined
  // Read Git's existing stderr meter without requesting extra progress output.
  const checkoutProgress =
    options.onCheckoutProgress && !noCheckout && !gitCrypt.deferCheckout
      ? createWorktreeCheckoutProgressReader(options.onCheckoutProgress)
      : null
  const workspaceRoot = dirname(worktreePath)
  const useCowTemplate =
    !noCheckout &&
    !gitCrypt.deferCheckout && // Why (fork): CoW seeding would check out before the keys exist.
    !options.verifyCheckoutRoot && // CoW seeding replaces the reserved directory.
    getReadyCowTemplate(repoPath, workspaceRoot) !== null &&
    (await supportsGitHookRun(repoPath, options))

  try {
    await (useCowTemplate
      ? addWorktreeWithCowTemplate({
          repoPath,
          workspaceRoot,
          worktreePath,
          branch,
          base,
          gitAddArgs: args,
          checkoutWorkersArgs,
          ...(checkoutProgress ? { onCheckoutStderr: checkoutProgress.read } : {}),
          options
        })
      : runWorktreeAddWithMissingRegistrationRecovery({
          repoPath,
          worktreePath,
          branch,
          base,
          addArgs: args,
          checkoutWorkersArgs,
          // Why (fork): a deferred git-crypt checkout takes the checkout admission later.
          noCheckout: noCheckout || gitCrypt.deferCheckout,
          options,
          onStderr: checkoutProgress?.read
        }))
  } catch (error) {
    // Settle the refresh before leaving the caller's maintenance pause on failure.
    await baseContext?.pendingLocalBaseRefRefresh
    if (error instanceof GitCommandTimeoutError) {
      error.message = worktreeAddTimeoutMessage(error.timeoutMs)
    }
    throw error
  } finally {
    checkoutProgress?.close()
    // Even late failures can rewrite .git; invalidate pre-create routing before follow-up commands.
    invalidateWslLinkedWorktreeGitRouting(worktreePath)
  }

  await finishGitCryptWorktreeCheckout(gitCrypt, worktreePath, branch, await checkoutWorkersArgs)

  if (options.checkoutExistingBranch) {
    // With checkout work left, a failure must not leave the user's branch with a new upstream.
    if (!noCheckout) {
      await trackReusedBranchRemoteBase(worktreePath, branch, options)
    }
    return { result: {} }
  }

  let upstreamWarning: string | undefined
  if (effectiveBase && baseBranch) {
    await persistWorktreeCreationBase(worktreePath, branch, effectiveBase, options)
    const tracked = await trackSameNameRemoteBase(
      worktreePath,
      branch,
      baseBranch,
      effectiveBase,
      options
    )
    if (options.trackRemoteBranch && !tracked) {
      upstreamWarning = `Could not set ${effectiveBase} as the upstream of "${branch}". Check the push destination before pushing; Git may use a different remote.`
    }
  }

  // Git >= 2.37 can set an upstream on first push; --local intentionally writes shared repo config.
  await configurePushAutoSetupRemote(worktreePath, options)
  const localBaseRefRefresh = await baseContext?.pendingLocalBaseRefRefresh
  const { localBaseRefUpdateSuggestion } = baseContext ?? {}
  return {
    result: {
      ...(localBaseRefRefresh ? { localBaseRefRefresh } : {}),
      ...(upstreamWarning ? { upstreamWarning } : {}),
      ...(localBaseRefUpdateSuggestion ? { localBaseRefUpdateSuggestion } : {})
    },
    startOid,
    updateCheckedOutLocalBase: baseContext?.updateCheckedOutLocalBase
  }
}

// Rollback must compare against the commit given to Git, even for an implicit HEAD or a tag.
async function sparseStartOid(
  repoPath: string,
  base: WorktreeAddBaseContext | undefined,
  options: AddWorktreeOptions
): Promise<string> {
  const ref = base?.effectiveBase ?? 'HEAD'
  const oid = base?.effectiveBaseOid ?? (await resolveWorktreeBaseCommitOid(repoPath, ref, options))
  if (!oid || !isFullGitObjectId(oid)) {
    throw new Error(`Could not verify the starting commit for "${ref}".`)
  }
  return oid.trim()
}
