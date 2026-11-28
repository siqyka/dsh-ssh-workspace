window.__ModuleLoader__.load({
  id: '@shiqyka/dsh-ssh-workspace',
  chunk: 'client.history.js',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    /** @chunk client.history.js */
    const CHUNK = Object.freeze({
      name: 'client.history.js',
      borrows: Object.freeze(['API', 'ChevronIcon', 'RefreshIcon', 'fetchJson', 'requestJson']),
    })

    Object.defineProperty(exports, 'CHUNK', { value: CHUNK })

    const React = require('react')
    const { jsx, jsxs } = require('react/jsx-runtime')

    // The strip reads this plugin's own Host route and remembers one fold
    // preference, so it needs very little from the bundle: the route table, the
    // one fetch wrapper, two glyphs, and its own two constants (which live here
    // because nothing else reads them).
    const {
      API,
      ChevronIcon,
      RefreshIcon,
      fetchJson,
      requestJson,
    } = require('@shiqyka/dsh-ssh-workspace')

    /** Rows the strip asks for and shows. */
    const HISTORY_ROW_LIMIT = 20

    /**
     * Where the strip's fold state is remembered.
     *
     * The key names this plugin and this one control, so two plugins sharing the
     * page cannot collide, and a future control adds its own key instead of
     * growing one blob. Only `'1'` means folded: anything else (missing, `'0'`,
     * hand-edited junk) reads as open, which is the safe direction — a strip
     * that unexpectedly hides the commits looks broken.
     */
    const HISTORY_FOLD_KEY = 'dsh-ssh-workspace.commit-history.folded'

    /** Ceiling on a commit subject typed into the toolbar, matching the Host. */
    const COMMIT_MESSAGE_MAX = 500

    /**
     * How long the discard button stays armed for its second click.
     *
     * `discard` restores tracked files to their last commit and this plugin
     * cannot undo that, so it is the one control that asks twice. A timeout
     * rather than a browser `confirm()`: a modal freezes the whole page, cannot
     * be styled, and is frequently suppressed in embedded frames — and an
     * armed button that disarms by itself is a weaker promise than a modal in
     * exactly one respect that matters here (an accidental click is still one
     * click away from arming again).
     */
    const DISCARD_ARM_MS = 5_000

    /** What the toolbar's status line shows; one value, so states cannot mix. */
    function emptyGitBar () {
      return { busy: '', error: '', notice: '', armed: false }
    }

    // =========================================================================
    // Change-request history strip (the appendix under the official panel)
    // =========================================================================

    /** One phase's state; a refresh starts from a clean, explicit phase. */
    function emptyHistoryState (phase) {
      return { phase, commits: [], truncated: false, notRepository: false, message: '' }
    }

    /**
     * Whether the user left the strip folded, from the page's own storage.
     *
     * Storage is a browser facility this module does not own, so every failure
     * is "no preference": a sandboxed frame with no `localStorage`, a browser
     * in private mode that throws on access, a value written by an older build.
     * Returning `false` means the strip opens, and an opening strip can always
     * be folded again — losing the preference is cheap, crashing the tab is not.
     *
     * @returns {boolean} true when the strip was left folded.
     */
    function readHistoryFold () {
      try {
        if (typeof localStorage === 'undefined' || localStorage === null) return false
        return localStorage.getItem(HISTORY_FOLD_KEY) === '1'
      } catch {
        return false
      }
    }

    /**
     * Remember the strip's fold state for the next load.
     *
     * Never throws: a full quota or a blocked origin must not turn a click on a
     * heading into a broken tab. The in-memory state is already updated by the
     * caller, so the current page keeps working either way.
     *
     */
    function writeHistoryFold (folded) {
      try {
        if (typeof localStorage === 'undefined' || localStorage === null) return
        localStorage.setItem(HISTORY_FOLD_KEY, folded === true ? '1' : '0')
      } catch {
        /* the preference is lost, the click still works */
      }
    }

    /**
     * What the strip shows for one disclosure state.
     *
     * Pure, so the folded state is decided in exactly one place and can be
     * exercised without a browser. Folded means the title row and nothing else:
     * no truncation note, no refresh control and no list — "click the title and
     * the whole thing folds down to just the title".
     *
     * @param {boolean} collapsed - whether the user folded the strip.
     * @param {boolean} truncated - whether more commits exist than are listed.
     */
    function historyChrome (collapsed, truncated) {
      const open = collapsed !== true
      return {
        note: open && truncated === true,
        refresh: open,
        body: open,
      }
    }

    /**
     * The added strip: the Session directory's most recent commits, newest
     * first, one row each (short hash, subject, date · author).
     *
     * This is a read of the plugin's own Host route; a failure is one grey line
     * with the reason in its tooltip — never red, never a toast — because the
     * change-request panel above is the tab's purpose and a healthy tab must not
     * look broken because its appendix could not load.
     *
     */
    function CommitHistorySection ({ sessionId, t }) {
      const [state, setState] = React.useState(() => emptyHistoryState('loading'))
      const [requestToken, setRequestToken] = React.useState(0)
      // Disclosure is a reading preference, so it outlives the tab: it is read
      // once on mount (lazily, never during module load — the storage owner is
      // the page, not this bundle) and written back on every toggle. A strip
      // left folded stays folded across reloads and sessions; the value is a
      // single flag, not a settings entry, so there is nothing to sync with the
      // Host and nothing to migrate.
      const [collapsed, setCollapsed] = React.useState(readHistoryFold)
      // The toolbar's own state: which op is running, the last quiet line, and
      // whether discard is armed for its second click.
      const [gitBar, setGitBar] = React.useState(emptyGitBar)
      const [message, setMessage] = React.useState('')
      // `null` until the policy answer lands: an unknown mode must not gray the
      // buttons out (the server would allow the write) and must not promise
      // they work either — so nothing is disabled until the answer arrives.
      const [readOnly, setReadOnly] = React.useState(null)
      const armTimer = React.useRef(undefined)
      const reload = React.useCallback(() => setRequestToken((value) => value + 1), [])
      const fold = React.useCallback(() => setCollapsed((value) => {
        const next = value !== true
        writeHistoryFold(next)
        return next
      }), [])

      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') {
          setState(emptyHistoryState('failed'))
          return undefined
        }
        const controller = new AbortController()
        setState(emptyHistoryState('loading'))
        const url = `${API.gitHistory}?session=${encodeURIComponent(sessionId)}&limit=${HISTORY_ROW_LIMIT}`
        fetchJson(url, { signal: controller.signal }).then(
          (reply) => {
            if (controller.signal.aborted) return
            const commits = Array.isArray(reply?.commits) ? reply.commits : []
            setState({
              phase: commits.length > 0 ? 'ready' : 'empty',
              commits,
              truncated: reply?.truncated === true,
              notRepository: reply?.notRepository === true,
              message: '',
            })
          },
          (error) => {
            if (controller.signal.aborted) return
            setState({
              ...emptyHistoryState('failed'),
              message: error instanceof Error ? error.message : String(error),
            })
          },
        )
        return () => controller.abort()
      }, [sessionId, requestToken])

      // Ask the mode once per Session. A failure is not a refusal: the server
      // gates every write anyway, so an unknown answer leaves the buttons
      // enabled and lets the refusal come back with its own sentence.
      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') {
          setReadOnly(false)
          return undefined
        }
        let cancelled = false
        const url = `${API.mutationPolicy}?sessionId=${encodeURIComponent(sessionId)}`
        fetchJson(url).then(
          (reply) => { if (!cancelled) setReadOnly(reply?.readOnly === true) },
          () => { if (!cancelled) setReadOnly(false) },
        )
        return () => { cancelled = true }
      }, [sessionId])

      // An armed discard disarms itself: the arming is a safety pause, not a
      // mode. Cleared on unmount too, so a closed tab cannot leave a timer that
      // sets state on a gone component.
      React.useEffect(() => () => {
        if (armTimer.current !== undefined) clearTimeout(armTimer.current)
      }, [])

      const runOp = React.useCallback(async (op) => {
        if (gitBar.busy !== '' || typeof sessionId !== 'string' || sessionId === '') return
        const body = { sessionId, op }
        // Every non-commit op acts on the whole working directory. The Host
        // route takes a `paths` array for a future row-level caller; the strip
        // is deliberately file-agnostic because the change list belongs to the
        // Host's own panel, not to this appendix.
        if (op !== 'commit') body.paths = ['.']
        if (op === 'commit') {
          const trimmed = message.trim()
          if (trimmed === '') return
          body.message = trimmed
        }
        if (op === 'discard') body.confirm = true
        if (armTimer.current !== undefined) {
          clearTimeout(armTimer.current)
          armTimer.current = undefined
        }
        setGitBar({ busy: op, error: '', notice: '', armed: false })
        try {
          const reply = await requestJson(API.gitOps, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
          const data = reply?.data ?? {}
          if (reply?.ok === true) {
            const notice = data.nothingToCommit === true
              ? t('git.nothingToCommit')
              : data.notRepository === true
                ? t('git.notRepository')
                : t('git.done', { op: t(`git.${op}`) })
            setGitBar({ busy: '', error: '', notice, armed: false })
            if (op === 'commit') setMessage('')
            reload()
            return
          }
          setGitBar({
            busy: '',
            // The server's sentence is the only one that names the fence that
            // refused; the fallback exists for a body that is not JSON.
            error: typeof data.error === 'string' && data.error !== '' ? data.error : t('git.failed'),
            notice: '',
            armed: false,
          })
        } catch (error) {
          setGitBar({
            busy: '',
            error: error instanceof Error ? error.message : String(error),
            notice: '',
            armed: false,
          })
        }
      }, [gitBar.busy, message, reload, sessionId, t])

      /** First click on discard arms it; the second click within the window runs it. */
      const onDiscard = React.useCallback(() => {
        if (gitBar.armed) {
          if (armTimer.current !== undefined) {
            clearTimeout(armTimer.current)
            armTimer.current = undefined
          }
          void runOp('discard')
          return
        }
        setGitBar((current) => ({ ...current, armed: true, error: '', notice: '' }))
        if (armTimer.current !== undefined) clearTimeout(armTimer.current)
        armTimer.current = setTimeout(() => {
          armTimer.current = undefined
          setGitBar((current) => (current.armed ? { ...current, armed: false } : current))
        }, DISCARD_ARM_MS)
      }, [gitBar.armed, runOp])

      let body
      if (state.phase === 'loading') {
        body = jsx('p', { className: 'sshwsp-cr-history-state', children: t('history.loading') })
      } else if (state.phase === 'failed') {
        body = jsx('p', {
          className: 'sshwsp-cr-history-state',
          title: state.message === '' ? undefined : state.message,
          children: t('history.failed'),
        })
      } else if (state.phase === 'empty') {
        body = jsx('p', {
          className: 'sshwsp-cr-history-state',
          children: state.notRepository ? t('history.notRepository') : t('history.empty'),
        })
      } else {
        body = jsx('ul', {
          className: 'sshwsp-cr-history-list',
          children: state.commits.map((commit) => jsxs('li', {
            className: 'sshwsp-cr-commit',
            title: [commit.date, commit.author, commit.subject]
              .filter((part) => typeof part === 'string' && part !== '')
              .join(' · '),
            children: [
              jsx('span', { className: 'sshwsp-cr-commit-sha', children: commit.shortSha }),
              jsx('span', {
                className: 'sshwsp-cr-commit-subject',
                children: typeof commit.subject === 'string' && commit.subject !== '' ? commit.subject : '—',
              }),
              jsx('span', {
                className: 'sshwsp-cr-commit-meta',
                children: typeof commit.author === 'string' && commit.author !== ''
                  ? `${commit.date} · ${commit.author}`
                  : String(commit.date ?? ''),
              }),
            ],
          }, typeof commit.sha === 'string' ? commit.sha : String(commit.shortSha))),
        })
      }

      const chrome = historyChrome(collapsed, state.truncated)
      const busy = gitBar.busy
      // `null` (no answer yet) is not a refusal — see the policy effect.
      const writable = readOnly !== true
      const blocked = busy !== '' || !writable
      const tooltip = writable ? undefined : t('git.readOnly')
      const opButton = (op, label, title) => jsx('button', {
        type: 'button',
        className: 'sshwsp-cr-gitop',
        disabled: blocked,
        title: title ?? tooltip,
        onClick: () => { void runOp(op) },
        children: busy === op ? t('git.working') : label,
      }, op)
      const gitbar = jsxs('div', { className: 'sshwsp-cr-gitbar', children: [
        opButton('stage', t('git.stage')),
        opButton('unstage', t('git.unstage')),
        jsx('input', {
          type: 'text',
          className: 'sshwsp-cr-gitmsg',
          value: message,
          maxLength: COMMIT_MESSAGE_MAX,
          placeholder: t('git.messagePlaceholder'),
          'aria-label': t('git.messagePlaceholder'),
          disabled: blocked,
          onChange: (event) => setMessage(event.target.value),
          onKeyDown: (event) => {
            if (event.key !== 'Enter') return
            if (message.trim() === '' || blocked) return
            event.preventDefault()
            void runOp('commit')
          },
        }),
        jsx('button', {
          type: 'button',
          className: 'sshwsp-cr-gitop sshwsp-cr-gitcommit',
          disabled: blocked || message.trim() === '',
          title: writable ? t('git.commitHint') : t('git.readOnly'),
          onClick: () => { void runOp('commit') },
          children: busy === 'commit' ? t('git.working') : t('git.commit'),
        }),
        // Discard is set apart from the other three on purpose: it is the only
        // irreversible one, so it must not sit where a rushed "stage" click
        // lands. Its label changes for the second click instead of opening a
        // modal — see DISCARD_ARM_MS.
        jsx('button', {
          type: 'button',
          className: gitBar.armed ? 'sshwsp-cr-gitop sshwsp-cr-gitdiscard sshwsp-cr-gitarmed' : 'sshwsp-cr-gitop sshwsp-cr-gitdiscard',
          disabled: blocked,
          title: writable ? t('git.discardHint') : t('git.readOnly'),
          onClick: onDiscard,
          children: busy === 'discard'
            ? t('git.working')
            : gitBar.armed ? t('git.discardConfirm') : t('git.discard'),
        }),
      ]})
      const statusLine = gitBar.error !== ''
        ? jsx('p', { className: 'sshwsp-cr-gitstate', role: 'status', title: gitBar.error, children: t('git.failed') })
        : gitBar.notice !== ''
          ? jsx('p', { className: 'sshwsp-cr-gitstate', role: 'status', children: gitBar.notice })
          : null
      return jsxs('section', { className: 'sshwsp-cr-history', 'aria-label': t('history.title'), children: [
        jsxs('div', { className: 'sshwsp-cr-history-head', children: [
          // The heading carries one button, so the disclosure is a real control:
          // Enter and Space come from the platform and `aria-expanded` tells a
          // screen reader which state the strip is in.
          jsx('h3', { className: 'sshwsp-cr-history-title', children: jsxs('button', {
            type: 'button',
            className: 'sshwsp-cr-history-toggle',
            'aria-expanded': collapsed !== true,
            title: collapsed ? t('history.expand') : t('history.collapse'),
            onClick: fold,
            children: [
              jsx(ChevronIcon, { size: 12, className: 'sshwsp-cr-history-chevron' }),
              jsx('span', { className: 'sshwsp-cr-history-toggletext', children: t('history.title') }),
            ],
          }) }),
          chrome.note
            ? jsx('span', { className: 'sshwsp-cr-history-note', children: t('history.truncated', { count: state.commits.length }) })
            : null,
          chrome.refresh
            ? jsx('button', {
              type: 'button',
              className: 'sshwsp-cr-history-refresh',
              title: t('history.refresh'),
              'aria-label': t('history.refresh'),
              disabled: state.phase === 'loading',
              onClick: reload,
              children: jsx(RefreshIcon, { size: 12 }),
            })
            : null,
        ]}),
        // The toolbar only exists when the strip is open: it drives the list
        // directly below it, and a folded strip is a title row by contract.
        chrome.body ? gitbar : null,
        statusLine,
        chrome.body ? body : null,
      ]})
    }

    exports.CommitHistorySection = CommitHistorySection
    return module.exports
  },
})
