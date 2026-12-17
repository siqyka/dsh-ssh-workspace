/** Assemble the plugin's prompt and tool contributions for concurrent sessions. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHost } from './support/plugin-host.mjs'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'ssh-agent-scope-'))
const { apply, SSH_WORKSPACE_GUIDANCE, LOCAL_PASSTHROUGH_GUIDANCE } = await import('../lib/index.js')
const local = { session: { header: { cwd: '/project' } } }
const remote = { session: { header: { cwd: 'ssh://box/project' } } }
const malformed = { session: { header: { cwd: 'ssh://' } } }
const windows = { session: { header: { cwd: 'C:\\project' } } }
let passed = 0

function run (version, announceToAgent = true) {
  let section
  let registry
  const conditions = []
  const host = createHost({ services: {
    systemPrompt: { section (value) { section = value } },
    workingDirectory: { get: session => session.cwd ?? session.header?.cwd },
  } })
  const { ctx } = host
  if (version === '0.3') {
    ctx.tools.include = source => { registry = source; return () => { registry = undefined } }
  } else if (version === '0.2.2') {
    ctx.tools.resolve = () => {}
    ctx.tools.register = (tool, options) => {
      conditions.push(options.when)
      return () => {}
    }
  }
  try {
    ctx.provide('fs', host.local)
    host.apply(apply, { announceToAgent })
    if (announceToAgent) {
      const guidance = SSH_WORKSPACE_GUIDANCE + '\n\n' + LOCAL_PASSTHROUGH_GUIDANCE
      assert.equal(section.text({ session: remote.session }), guidance)
      assert.equal(section.text({ scope: remote }), guidance)
      for (const scope of [local, windows, malformed, undefined]) assert.equal(section.text({ scope }), '')
    } else assert.equal(section, undefined)

    if (version === '0.3') {
      const tools = registry.getAll(remote)
      assert.equal(tools.length, 11)
      for (const tool of tools) assert.equal(registry.get(tool.name, remote), tool)
      // The unscoped view lists every registered tool: DSH reads it for
      // restriction allow-lists, tool order and include conflict checks.
      assert.deepEqual(registry.getAll(), tools)
      for (const tool of tools) assert.equal(registry.get(tool.name), tool)
      for (const scope of [local, windows, malformed]) {
        assert.deepEqual(registry.getAll(scope), [])
        assert.equal(registry.get('ssh_workspace_exec', scope), undefined)
      }
      // The live directory can change while the session header stays put.
      const moved = { session: { cwd: 'ssh://box/other', header: local.session.header } }
      assert.equal(registry.getAll(moved).length, 11)
      if (announceToAgent) assert.equal(section.text({ scope: moved }), section.text({ scope: remote }))
      moved.session.cwd = '/local'
      assert.deepEqual(registry.getAll(moved), [])
      if (announceToAgent) assert.equal(section.text({ scope: moved }), '')
    } else if (version === '0.2.2') {
      assert.equal(conditions.length, 11)
      for (const when of conditions) {
        assert.equal(when({ agent: local }), false)
        assert.equal(when({ agent: remote }), true)
      }
    } else {
      const denied = []
      const agentCtx = { get: () => ({ restrict: ({ deny }) => denied.push(...deny) }) }
      ctx.emit('agent/created', { agent: { ...remote, ctx: agentCtx } })
      assert.deepEqual(denied, [])
      ctx.emit('agent/created', { agent: { ...local, ctx: agentCtx } })
      assert.equal(denied.length, 11)
      assert.deepEqual(denied, [...host.tools.keys()])
      // A name the registry does not know yet is left out instead of being
      // thrown into the serial agent/created listener.
      const unknown = [...host.tools.keys()][0]
      host.tools.delete(unknown)
      denied.length = 0
      ctx.emit('agent/created', { agent: { ...local, ctx: agentCtx } })
      assert.equal(denied.length, 10)
      assert.ok(!denied.includes(unknown))
      // A refusing host also must not turn agent creation into a failure.
      const refusing = { get: () => ({ restrict: () => { throw new Error('refused') } }) }
      assert.doesNotThrow(() => ctx.emit('agent/created', { agent: { ...local, ctx: refusing } }))
    }
  } finally {
    // The fs teardown reads ctx.get('fs') while the fiber is still live.
    while (host.effects.length) host.effects.pop().dispose()
    host.dispose()
  }
  assert.equal(registry, undefined)
  passed++
}

try {
  run('0.3')
  run('0.3', false)
  run('0.2.2')
  run('0.2.1')
  console.log(`=== agent scope: ${passed} passed, 0 failed ===`)
} finally {
  rmSync(process.env.DSH_HOME, { recursive: true, force: true })
}
