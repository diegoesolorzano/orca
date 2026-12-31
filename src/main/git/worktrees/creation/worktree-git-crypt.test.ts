import type * as FsPromises from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { gitExecFileAsyncMock, gitExecFileSyncMock, translateWslOutputPathsMock } = vi.hoisted(
  () => ({
    gitExecFileAsyncMock: vi.fn(),
    gitExecFileSyncMock: vi.fn(),
    translateWslOutputPathsMock: vi.fn((output: string) => output)
  })
)

const { statMock, cpMock, resolveGitDirMock } = vi.hoisted(() => ({
  statMock: vi.fn(),
  cpMock: vi.fn(),
  resolveGitDirMock: vi.fn()
}))

vi.mock('../../command-runner/git-exec-file', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  gitExecFileAsync: gitExecFileAsyncMock
}))
vi.mock('../../command-runner/git-exec-file-sync', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  gitExecFileSync: gitExecFileSyncMock
}))
vi.mock('../../command-runner/wsl-path-translation', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  translateWslOutputPaths: translateWslOutputPathsMock
}))
// Keep the ordered runner queue; checkout.workers has its own real-git coverage upstream.
vi.mock('./checkout-workers-git-args', () => ({
  checkoutWorkersGitArgs: async () => []
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, stat: statMock, cp: cpMock }
})

vi.mock('../../source-control/resolve-git-dir', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveGitDir: resolveGitDirMock
}))
vi.mock('../../source-control/git-read-cache-invalidation', () => ({
  runWithGitReadCacheInvalidation: <T>(run: () => Promise<T>) => run()
}))

import { join } from 'node:path'
import { addWorktree } from './worktree-add'

const REPO = '/repo'
const WORKTREE = '/repo-feature'
const BRANCH = 'feature/test'
const REPO_GIT_CRYPT = join(REPO, '.git', 'git-crypt')
const WORKTREE_GIT_DIR = join(REPO, '.git', 'worktrees', 'repo-feature')

const statDirectory = { isDirectory: () => true }
const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' })

// An exact tracking ref keeps base resolution to one for-each-ref probe.
const BASE = 'refs/remotes/origin/main'
const BASE_OID = 'abc123'.padEnd(40, '0')
const resolveRemoteBase = () => {
  gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: `${BASE}\tcommit\t${BASE_OID}\t\t\n` }) // for-each-ref exact probe
}

describe('addWorktree on git-crypt repos', () => {
  beforeEach(() => {
    gitExecFileAsyncMock.mockReset()
    gitExecFileSyncMock.mockReset()
    translateWslOutputPathsMock.mockClear()
    statMock.mockReset()
    cpMock.mockReset()
    resolveGitDirMock.mockReset()
    resolveGitDirMock.mockResolvedValue(WORKTREE_GIT_DIR)
    cpMock.mockResolvedValue(undefined)
  })

  it('keeps plain creation untouched when the repo has no git-crypt dir', async () => {
    statMock.mockRejectedValue(enoent()) // both layout probes miss
    resolveRemoteBase()
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // worktree add
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // config --local --replace-all branch.<branch>.base
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: 'true\n' }) // push.autoSetupRemote already set

    await addWorktree(REPO, WORKTREE, BRANCH, BASE)

    expect(gitExecFileAsyncMock.mock.calls[1]?.[0]).toEqual([
      'worktree',
      'add',
      '--no-track',
      '-b',
      BRANCH,
      WORKTREE,
      `${BASE_OID}^{commit}` // pinned to the probed base OID
    ])
    expect(cpMock).not.toHaveBeenCalled()
    expect(gitExecFileAsyncMock.mock.calls.map((call) => call[0])).not.toContainEqual([
      'checkout',
      BRANCH
    ])
  })

  it('defers checkout, copies the keys into the worktree git dir, then checks out', async () => {
    statMock.mockResolvedValueOnce(statDirectory) // <repo>/.git/git-crypt exists
    resolveRemoteBase()
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // worktree add --no-checkout
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // checkout in worktree
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // config --local --replace-all branch.<branch>.base
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: 'true\n' }) // push.autoSetupRemote already set

    await addWorktree(REPO, WORKTREE, BRANCH, BASE)

    expect(gitExecFileAsyncMock.mock.calls[1]).toEqual([
      [
        'worktree',
        'add',
        '--no-checkout',
        '--no-track',
        '-b',
        BRANCH,
        WORKTREE,
        `${BASE_OID}^{commit}` // pinned to the probed base OID
      ],
      { cwd: REPO, timeout: 180_000 }
    ])
    expect(cpMock).toHaveBeenCalledWith(REPO_GIT_CRYPT, join(WORKTREE_GIT_DIR, 'git-crypt'), {
      recursive: true,
      force: false
    })
    expect(gitExecFileAsyncMock.mock.calls[2]).toEqual([
      ['checkout', BRANCH],
      { cwd: WORKTREE, admissionClass: 'checkout' }
    ])
  })

  it('probes the bare-repo layout when <repo>/.git has no git-crypt dir', async () => {
    statMock.mockRejectedValueOnce(enoent()) // <repo>/.git/git-crypt missing
    statMock.mockResolvedValueOnce(statDirectory) // <repo>/git-crypt exists (bare)
    resolveRemoteBase()
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // worktree add --no-checkout
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // checkout in worktree
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // config --local --replace-all branch.<branch>.base
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: 'true\n' }) // push.autoSetupRemote already set

    await addWorktree(REPO, WORKTREE, BRANCH, BASE)

    expect(cpMock).toHaveBeenCalledWith(
      join(REPO, 'git-crypt'),
      join(WORKTREE_GIT_DIR, 'git-crypt'),
      {
        recursive: true,
        force: false
      }
    )
  })

  it('copies keys but leaves checkout to the caller when noCheckout is requested', async () => {
    statMock.mockResolvedValueOnce(statDirectory) // <repo>/.git/git-crypt exists
    resolveRemoteBase()
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // worktree add --no-checkout
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // config --local --replace-all branch.<branch>.base
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: 'true\n' }) // push.autoSetupRemote already set

    await addWorktree(REPO, WORKTREE, BRANCH, BASE, false, true)

    const worktreeAddArgs = gitExecFileAsyncMock.mock.calls[1]?.[0] as string[]
    expect(worktreeAddArgs.filter((arg) => arg === '--no-checkout')).toHaveLength(1)
    expect(cpMock).toHaveBeenCalledWith(REPO_GIT_CRYPT, join(WORKTREE_GIT_DIR, 'git-crypt'), {
      recursive: true,
      force: false
    })
    // Why: sparse creation runs its own checkout after sparse-checkout setup.
    expect(gitExecFileAsyncMock.mock.calls.map((call) => call[0])).not.toContainEqual([
      'checkout',
      BRANCH
    ])
  })

  it('copies keys when checking out an existing branch into a worktree', async () => {
    statMock.mockResolvedValueOnce(statDirectory) // <repo>/.git/git-crypt exists
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // worktree add --no-checkout
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // checkout in worktree

    await addWorktree(REPO, WORKTREE, BRANCH, BRANCH, false, false, {
      checkoutExistingBranch: true
    })

    expect(gitExecFileAsyncMock.mock.calls).toEqual([
      [['worktree', 'add', '--no-checkout', WORKTREE, BRANCH], { cwd: REPO, timeout: 180_000 }],
      [['checkout', BRANCH], { cwd: WORKTREE, admissionClass: 'checkout' }]
    ])
    expect(cpMock).toHaveBeenCalledWith(REPO_GIT_CRYPT, join(WORKTREE_GIT_DIR, 'git-crypt'), {
      recursive: true,
      force: false
    })
  })

  it('rolls back the half-created worktree when the deferred checkout fails', async () => {
    const beforeRemoval = `worktree ${REPO}\0HEAD ${BASE_OID}\0branch refs/heads/main\0\0worktree ${WORKTREE}\0HEAD ${BASE_OID}\0branch refs/heads/${BRANCH}\0\0`
    statMock.mockResolvedValueOnce(statDirectory) // <repo>/.git/git-crypt exists
    resolveRemoteBase()
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // worktree add --no-checkout
    gitExecFileAsyncMock.mockRejectedValueOnce(new Error('smudge filter git-crypt failed')) // checkout
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: beforeRemoval }) // worktree list before remove
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // worktree remove
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' }) // branch -D (rollback force-deletes the fresh branch)

    await expect(addWorktree(REPO, WORKTREE, BRANCH, BASE)).rejects.toThrow(
      'smudge filter git-crypt failed'
    )

    expect(gitExecFileAsyncMock.mock.calls.map((call) => call[0])).toContainEqual([
      'worktree',
      'remove',
      '--force',
      '--',
      WORKTREE
    ])
    expect(gitExecFileAsyncMock.mock.calls.map((call) => call[0])).toContainEqual([
      'branch',
      '-D',
      '--',
      BRANCH
    ])
  })
})
