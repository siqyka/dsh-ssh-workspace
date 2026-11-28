/**
 * The background-jobs section: what this plugin is still doing on the remote
 * side, and the one button that stops it.
 *
 * It is a chunk of its own because the panel polls it every two seconds while
 * the hosts tab is open — the code should not be paid for by people who never
 * open that tab, and the polling state (and its stop condition) stays in the
 * panel, where the status poll already lives.
 *
 * ## What it shows, and what it refuses to show
 *
 * Only channels THIS plugin opened: a background `ssh_workspace_exec`, a
 * persistent-shell command that backgrounded a child (`cmd &`), and nothing
 * else. The Host has its own jobs registry with its own panel; merging the two
 * here would give one panel two sources that disagree the moment a job ends.
 *
 * The state wording follows the plugin's exec contract: `unknown` is "the
 * connection is gone, the outcome is unknown", never "stopped" — the remote side
 * may have finished the work. The same reasoning is why a shell job's detail
 * says "approximate".
 */

window.__ModuleLoader__.load({
  id: '@shiqyka/dsh-ssh-workspace',
  chunk: 'client.jobs.js',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    /** @chunk client.jobs.js */
    const CHUNK = Object.freeze({
      name: 'client.jobs.js',
      borrows: Object.freeze([]),
    })

    Object.defineProperty(exports, 'CHUNK', { value: CHUNK })
    const { jsx, jsxs } = require('react/jsx-runtime')

    /** Which states can still be stopped. Kept here so the button cannot drift. */
    function canTerminate (job) {
      return job?.state === 'running' && job?.canTerminate === true
    }

    /**
     * How long ago a job started, in whole seconds/minutes.
     *
     * Computed from the row's own timestamps against `now` (passed in by the
     * panel, refreshed by its poll) rather than from a clock read here: a pure
     * function is what lets the smoke suite assert the wording without freezing
     * the machine.
     */
    function elapsedLabel (startedAt, now) {
      if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return ''
      const seconds = Math.max(0, Math.round((now - startedAt) / 1000))
      if (seconds < 60) return `${seconds}s`
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return `${minutes}m`
      return `${Math.floor(minutes / 60)}h`
    }

    /**
     * One job row.
     *
     * `outputTail` is collapsed behind its own button: eight kilobytes of PTY
     * chatter under every running job would bury the terminate button the row
     * exists for.
     */
    function JobRow ({ t, job, now, expanded, busy, onToggle, onTerminate }) {
      const running = job.state === 'running'
      return jsxs('li', {
        className: `sshwsp-job sshwsp-job-${job.state}`,
        'data-job-id': job.id,
        children: [
          jsxs('div', { className: 'sshwsp-job-head', children: [
            jsx('span', { className: `sshwsp-job-state sshwsp-job-state-${job.state}`, children: t(`jobs.state.${job.state}`) }),
            jsx('code', { className: 'sshwsp-job-command', title: job.command, children: job.command }),
            jsx('span', { className: 'sshwsp-job-meta', children: `${job.alias} · ${t(`jobs.kind.${job.kind}`)} · ${elapsedLabel(job.startedAt, now)}` }),
          ]}),
          job.state === 'unknown' && job.detail !== undefined
            ? jsx('p', { className: 'sshwsp-job-hint', children: t('jobs.unknownNote') })
            : null,
          job.detail !== undefined && job.state !== 'unknown'
            ? jsx('p', { className: 'sshwsp-job-hint', children: job.detail })
            : null,
          jsxs('div', { className: 'sshwsp-job-actions', children: [
            jsx('button', {
              type: 'button',
              className: 'sshwsp-btn sshwsp-job-output-toggle',
              onClick: () => onToggle(job.id),
              'aria-expanded': expanded === true,
              children: expanded === true ? t('jobs.hideOutput') : t('jobs.showOutput'),
            }),
            running
              ? jsx('button', {
                  type: 'button',
                  className: 'sshwsp-btn sshwsp-job-terminate',
                  // Disabled while a terminate is in flight, not when the row
                  // merely says running: the registry is the authority, the row
                  // is a stale copy of it.
                  disabled: busy === true || !canTerminate(job),
                  onClick: () => onTerminate(job.id),
                  children: t('jobs.terminate'),
                })
              : null,
          ]}),
          expanded === true
            ? jsx('pre', {
                className: 'sshwsp-job-tail',
                children: (job.outputTail ?? '') === '' ? t('jobs.noOutput') : job.outputTail,
              })
            : null,
        ],
      })
    }

    /**
     * The whole section.
     *
     * All the data arrives as props (`jobs`, `now`, `busyId`, `error`): this
     * chunk never fetches, so it can be rendered by a test with a plain object
     * and the polling can stop in one place (the panel's visibility check).
     */
    function JobsSection ({ t, jobs, now, busyId, error, expanded, onRefresh, onToggleOutput, onTerminate }) {
      const rows = Array.isArray(jobs) ? jobs : []
      const running = rows.filter(job => job.state === 'running').length
      return jsxs('section', { className: 'sshwsp-section sshwsp-jobs', 'aria-label': t('jobs.group'), children: [
        jsxs('div', { className: 'sshwsp-section-head', children: [
          jsx('h3', { children: t('jobs.group') }),
          jsxs('span', { className: 'sshwsp-jobs-summary', children: [
            running === 0 ? t('jobs.noneRunning') : t('jobs.running').replace('{count}', String(running)),
          ]}),
          jsx('button', {
            type: 'button',
            className: 'sshwsp-btn',
            onClick: () => onRefresh(),
            children: t('jobs.refresh'),
          }),
        ]}),
        error !== undefined && error !== null && error !== ''
          ? jsx('p', { className: 'sshwsp-job-hint sshwsp-job-error', children: error })
          : null,
        rows.length === 0
          ? jsx('p', { className: 'sshwsp-hint', children: t('jobs.empty') })
          : jsx('ul', { className: 'sshwsp-job-list', children: rows.map(job => jsx(JobRow, {
              t,
              job,
              now,
              expanded: expanded?.[job.id] === true,
              busy: busyId === job.id,
              onToggle: onToggleOutput,
              onTerminate,
            }, job.id)) }),
      ]})
    }

    exports.JobsSection = JobsSection
    exports.canTerminate = canTerminate
    exports.elapsedLabel = elapsedLabel
    return module.exports
  },
})
