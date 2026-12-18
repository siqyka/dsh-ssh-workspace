/**
 * Inputs and expected outputs of `unfoldRemoteSpelling`, shared by the Node
 * protocol suite and the suite that runs the browser half's kernel mirror.
 *
 * One table, two implementations: the protocol suite pins the Node function and
 * `remote-mark-smoke` compares the kernel chunk's hand-written copy against it
 * vector by vector, so the two cannot drift apart without one suite going red.
 *
 * @module tests/support/unfold-vectors
 */

/**
 * The spelling-repair vectors, in the order the suites report them.
 *
 * `input` may be any value the function can receive, not only a string: the
 * non-string cases are part of the contract.
 *
 * @type {ReadonlyArray<{label: string, input: unknown, expected: unknown}>}
 */
export const UNFOLD_VECTORS = Object.freeze([
  {
    label: 'a doubled spelling collapses to its tail',
    input: 'ssh://box/srv/app/ssh://box/srv/app/a.ts',
    expected: 'ssh://box/srv/app/a.ts',
  },
  {
    label: 'the tail wins even when it names another host',
    input: 'ssh://box/srv/app/ssh://other/x/a.ts',
    expected: 'ssh://other/x/a.ts',
  },
  {
    label: 'triple doubling keeps the innermost spelling',
    input: 'ssh://box/ssh://box/ssh://box/x/a.ts',
    expected: 'ssh://box/x/a.ts',
  },
  {
    label: 'the tail after a two-level join still wins',
    input: 'ssh://box/srv/ssh://x/a.ts',
    expected: 'ssh://x/a.ts',
  },
  {
    label: 'the innermost complete tail wins beside an earlier ssh:// segment',
    input: 'ssh://box/srv/app/ssh://other/x/ssh://bad/a.ts',
    expected: 'ssh://bad/a.ts',
  },
  {
    label: 'a malformed innermost tail leaves the whole spelling unchanged',
    input: 'ssh://box/srv/app/ssh://other/x/ssh://bad',
    expected: 'ssh://box/srv/app/ssh://other/x/ssh://bad',
  },
  {
    label: 'a single spelling is untouched',
    input: 'ssh://box/srv/app/a.ts',
    expected: 'ssh://box/srv/app/a.ts',
  },
  {
    label: 'the alias root is untouched',
    input: 'ssh://box/',
    expected: 'ssh://box/',
  },
  {
    label: 'a bare POSIX path is untouched',
    input: '/srv/app/a.ts',
    expected: '/srv/app/a.ts',
  },
  {
    label: 'a Windows path is untouched',
    input: 'E:/work/a.ts',
    expected: 'E:/work/a.ts',
  },
  {
    label: 'a non-string is untouched',
    input: undefined,
    expected: undefined,
  },
  {
    label: 'a directory named ssh: is not a nested spelling',
    input: 'ssh://box/srv/ssh:/app/a.ts',
    expected: 'ssh://box/srv/ssh:/app/a.ts',
  },
  {
    label: 'a doubled scheme with no alias is left for parseRemotePath to reject',
    input: 'ssh://box/srv/app/ssh://',
    expected: 'ssh://box/srv/app/ssh://',
  },
  {
    label: 'a tail naming an alias but no path is not a spelling either',
    input: 'ssh://box/srv/app/ssh://other',
    expected: 'ssh://box/srv/app/ssh://other',
  },
])
