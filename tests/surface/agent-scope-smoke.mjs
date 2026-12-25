/** Assemble the plugin's prompt and tool contributions for concurrent sessions. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHost } from '../support/plugin-host.mjs'
import { HostConfigStore } from '../../src/hosts/store.js'
import { LOCAL_TOOL_GROUP_IDS, TOOL_GROUPS, groupOfTool, localToolEnabled } from '../../src/core/tool-groups.js'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'ssh-agent-scope-'))
const { apply, SSH_WORKSPACE_GUIDANCE, LOCAL_PASSTHROUGH_GUIDANCE } = await import('../../src/index.js')
const local = { session: { header: { cwd: '/project' } } }
const remote = { session: { header: { cwd: 'ssh://box/project' } } }
const malformed = { session: { header: { cwd: 'ssh://' } } }
const windows = { session: { header: { cwd: 'C:\\project' } } }
const entryNames = ['ssh_workspace_hosts', 'ssh_workspace_mount', 'ssh_workspace_status', 'ssh_workspace_exec']
let passed = 0

const store = new HostConfigStore()
const setGroups = groups => store.setPreferences({ localToolGroups: groups })
const namesOf = tools => tools.map(tool => tool.name)

function run (version, announceToAgent = true) {
  setGroups(['entry'])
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
      conditions.push({ name: tool.name, when: options.when })
      return () => {}
    }
  }
  try {
    ctx.provide('fs', host.local)
    host.apply(apply, { announceToAgent })
    if (announceToAgent) {
      const guidance = SSH_WORKSPACE_GUIDANCE + '\n\n' + LOCAL_PASSTHROUGH_GUIDANCE
      assert.equal(section.text({ session: remote.session }), guidance)
      assert.ok(guidance.includes('优先用原生 write / edit / apply_patch'), 'guidance steers file writes to native file tools')
      assert.equal(section.text({ scope: remote }), guidance)
      for (const scope of [local, windows, malformed, undefined]) assert.equal(section.text({ scope }), '')
    } else assert.equal(section, undefined)

    if (version === '0.3') {
      const tools = registry.getAll(remote)
      assert.equal(tools.length, 11)
      const allNames = namesOf(tools)
      for (const tool of tools) assert.equal(registry.get(tool.name, remote), tool)
      // The unscoped view lists every registered tool: DSH reads it for
      // restriction allow-lists, tool order and include conflict checks.
      assert.deepEqual(registry.getAll(), tools)
      for (const tool of tools) assert.equal(registry.get(tool.name), tool)
      for (const name of allNames) assert.ok(groupOfTool(name), `${name} has no tool group`)
      for (const id of LOCAL_TOOL_GROUP_IDS) {
        for (const name of TOOL_GROUPS[id].tools) assert.ok(allNames.includes(name), `${id} names an unknown tool ${name}`)
      }
      for (const scope of [local, windows, malformed]) {
        assert.deepEqual(namesOf(registry.getAll(scope)), entryNames)
        assert.ok(registry.get('ssh_workspace_exec', scope))
        assert.equal(registry.get('ssh_workspace_shell', scope), undefined)
      }
      // The live directory can change while the session header stays put.
      const moved = { session: { cwd: 'ssh://box/other', header: local.session.header } }
      assert.equal(registry.getAll(moved).length, 11)
      if (announceToAgent) assert.equal(section.text({ scope: moved }), section.text({ scope: remote }))
      moved.session.cwd = '/local'
      assert.deepEqual(namesOf(registry.getAll(moved)), entryNames)
      assert.ok(registry.get('ssh_workspace_exec', moved))
      if (announceToAgent) assert.equal(section.text({ scope: moved }), '')
      // Live group changes apply on the next listing without reloading.
      setGroups(['entry', 'shell', 'forward'])
      assert.deepEqual(namesOf(registry.getAll(local)), [
        'ssh_workspace_hosts', 'ssh_workspace_mount', 'ssh_workspace_status', 'ssh_workspace_exec',
        'ssh_workspace_shell', 'ssh_workspace_forward', 'ssh_workspace_unforward', 'ssh_workspace_reverse_forward',
      ])
      assert.ok(registry.get('ssh_workspace_shell', local))
      assert.equal(registry.get('ssh_workspace_transfer', local), undefined)
      assert.equal(registry.getAll(remote).length, 11)
      // Turning every group off leaves a local session with no SSH tools.
      setGroups([])
      assert.deepEqual(namesOf(registry.getAll(local)), [])
      assert.equal(registry.get('ssh_workspace_exec', local), undefined)
      assert.equal(registry.getAll(remote).length, 11)
      // Selecting only a non-entry group works too.
      setGroups(['shell'])
      assert.deepEqual(namesOf(registry.getAll(local)), ['ssh_workspace_shell'])
      assert.equal(registry.get('ssh_workspace_exec', local), undefined)
      setGroups([...LOCAL_TOOL_GROUP_IDS])
      assert.equal(registry.getAll(local).length, 11)
      setGroups(['entry'])
    } else if (version === '0.2.2') {
      assert.equal(conditions.length, 11)
      const names = conditions.map(condition => condition.name)
      for (const name of names) assert.ok(groupOfTool(name), `${name} has no tool group`)
      for (const id of LOCAL_TOOL_GROUP_IDS) {
        for (const name of TOOL_GROUPS[id].tools) assert.ok(names.includes(name), `${id} names an unknown tool ${name}`)
      }
      for (const condition of conditions) {
        assert.equal(condition.when({ agent: local }), localToolEnabled(condition.name, ['entry']))
        assert.equal(condition.when({ agent: remote }), true)
        assert.equal(condition.when({ agent: undefined }), false)
      }
      setGroups(['entry', 'shell', 'forward'])
      for (const condition of conditions) {
        assert.equal(condition.when({ agent: local }), localToolEnabled(condition.name, ['entry', 'shell', 'forward']))
        assert.equal(condition.when({ agent: remote }), true)
      }
      setGroups([])
      for (const condition of conditions) assert.equal(condition.when({ agent: local }), false)
      setGroups(['shell'])
      for (const condition of conditions) assert.equal(condition.when({ agent: local }), localToolEnabled(condition.name, ['shell']))
      setGroups(['entry'])
    } else {
      const allNames = [...host.tools.keys()]
      const defaultDenied = allNames.filter(name => !localToolEnabled(name, ['entry']))
      const denied = []
      const agentCtx = { get: () => ({ restrict: ({ deny }) => denied.push(...deny) }) }
      ctx.emit('agent/created', { agent: { ...remote, ctx: agentCtx } })
      assert.deepEqual(denied, [])
      ctx.emit('agent/created', { agent: { ...local, ctx: agentCtx } })
      assert.ok(defaultDenied.length > 0 && defaultDenied.length < allNames.length)
      assert.deepEqual(denied, defaultDenied)
      // A name the registry does not know yet is left out instead of being
      // thrown into the serial agent/created listener.
      const unknown = defaultDenied[0]
      host.tools.delete(unknown)
      denied.length = 0
      ctx.emit('agent/created', { agent: { ...local, ctx: agentCtx } })
      assert.deepEqual(denied, defaultDenied.filter(name => name !== unknown))
      // A refusing host also must not turn agent creation into a failure.
      const refusing = { get: () => ({ restrict: () => { throw new Error('refused') } }) }
      assert.doesNotThrow(() => ctx.emit('agent/created', { agent: { ...local, ctx: refusing } }))
      // With every optional group enabled a later local agent needs no deny list.
      setGroups([...LOCAL_TOOL_GROUP_IDS])
      const enabledDenied = []
      const enabledCtx = { get: () => ({ restrict: ({ deny }) => enabledDenied.push(...deny) }) }
      ctx.emit('agent/created', { agent: { ...local, ctx: enabledCtx } })
      assert.deepEqual(enabledDenied, [])
      // With every group disabled a new local agent must hide all SSH tools.
      setGroups([])
      const noneDenied = []
      const noneCtx = { get: () => ({ restrict: ({ deny }) => noneDenied.push(...deny) }) }
      ctx.emit('agent/created', { agent: { ...local, ctx: noneCtx } })
      assert.deepEqual(noneDenied, [...host.tools.keys()])
      setGroups(['entry'])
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
  assert.ok(SSH_WORKSPACE_GUIDANCE.includes('[a.txt](src/a.txt)') && SSH_WORKSPACE_GUIDANCE.includes('ssh://build-host/srv/app/src/a.txt'), 'guidance shows native file-link format and neutral example')
  assert.ok(!SSH_WORKSPACE_GUIDANCE.includes('](ssh://') && !SSH_WORKSPACE_GUIDANCE.includes('qiyk'), 'guidance never puts ssh:// inside a markdown link target and uses no user example')
  passed++
  console.log(`=== agent scope: ${passed} passed, 0 failed ===`)
} finally {
  rmSync(process.env.DSH_HOME, { recursive: true, force: true })
}
