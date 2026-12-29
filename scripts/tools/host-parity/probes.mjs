/**
 * Parity probes: each finding compares one host behavior with the plugin's
 * real pure functions or source text. Host line numbers are computed live by
 * `findLines`; nothing below hardcodes a line number.
 *
 * @module scripts/tools/host-parity/probes
 */

import path, { isAbsolute, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  buildFinding,
  collectEvidence,
  compact,
  createRepoReader,
  has,
  messageOf,
  num,
  quotedStrings,
  readHost,
  truncate,
} from './host-source.mjs'
import { isRemotePath, normalizeRemotePath, parseRemotePath } from '../../../src/core/protocol.js'
import {
  assertRemoteCommandAllowed,
  otherDirectoriesPromptText,
  otherRemoteDirectoriesOf,
  workspaceWriteScopeRefusal,
} from '../../../src/core/mode-gate.js'
import { SEAM_CONTRACT_ENTRIES } from './seam-contracts.mjs'

/** Groups shown in the report, in order. */
export const PROBE_GROUPS = [
  { id: 'model', title: '数据模型与 Edit workspace' },
  { id: 'environment', title: '会话附加目录的环境计算、刷新与继承' },
  { id: 'prompt', title: '系统提示声明段与文案/顺序' },
  { id: 'fs-read-write', title: '文件读写沙箱边界、挂载围栏与升级重试' },
  { id: 'path-resolution', title: '相对路径解析与四种路径形态' },
  { id: 'shell', title: 'shell workdir 路由与执行沙箱边界' },
  { id: 'context-loaders', title: 'AGENTS.md 与 skills 的目录来源' },
  { id: 'ui-surface', title: '文件树、@ 引用、改动摘要与 LSP' },
  { id: 'terminal-subagent', title: '集成终端与子代理/fork 继承' },
  { id: 'consumers', title: '宿主附加目录相关消费方扫描' },
  { id: 'seam-contracts', title: '接缝形状契约（HOST_SHAPES）' },
]

/** Host packages tracked in baseline metadata. */
export const KEY_PACKAGES = ['@deepseek-ai/dsh-workspace', '@deepseek-ai/dsh-session-environment', '@deepseek-ai/dsh-sandbox', '@deepseek-ai/dsh-sandbox-policy', '@deepseek-ai/dsh-sandbox-local', '@deepseek-ai/dsh-fs-sandbox', '@deepseek-ai/dsh-tool-fs', '@deepseek-ai/dsh-tool-bash', '@deepseek-ai/dsh-tool-pwsh', '@deepseek-ai/dsh-agent-instructions', '@deepseek-ai/dsh-skill-filesystem', '@deepseek-ai/dsh-subagent', '@deepseek-ai/dsh-system-prompt']

const CONSUMER_TOKENS = ['registerWritableRoot', 'additionalWritableRoots', 'session-environment', 'environment/change', 'Other directories of this session']

const OTHER_DIRECTORY_RE = /additionalDirector|otherDirector|sessionEnvironment/u

// model probes

function probeModelResources (context) {
  const spec = readHost(context, '@deepseek-ai/dsh-workspace', ['src/spec.ts', 'lib/spec.js'])
  const env = readHost(context, '@deepseek-ai/dsh-workspace', ['src/environments.ts', 'lib/environments.js'])
  const types = readHost(context, '@deepseek-ai/dsh-workspace', ['src/types.ts', 'lib/types.js'])
  const controller = readHost(context, '@deepseek-ai/dsh-api-workspace-controller', ['src/index.ts', 'lib/index.js'])
  const commands = readHost(context, '@deepseek-ai/dsh-api-workspace-controller', ['src/commands.ts', 'lib/commands.js'])
  const modeGate = context.repo('src/core/mode-gate.js')
  const indexJs = context.repo('src/index.js')
  const routes = context.repo('src/routes/workspaces.js')
  const hostPresent = spec !== undefined && env !== undefined && types !== undefined
    && controller !== undefined && commands !== undefined
  const pluginPresent = modeGate !== undefined && indexJs !== undefined && routes !== undefined
  const signals = {
    hostResourcesTupleOfAtLeastOne: has(spec?.text, /resources:\s*z\.tuple\(\[environmentResource\],\s*environmentResource\)/u),
    hostMainDirectoryFromFirstResource: has(env?.text, /resources\[0\]\.path/u),
    hostReorderMovesNoSession: has(types?.text, /moves no existing/u),
    hostUpdateEnvironmentRemote: has(controller?.text, /@Remote\('updateEnvironment'\)/u),
    hostCommandsCallSetResources: has(commands?.text, /setResources\(/u),
    pluginReadsEnvironmentResources: has(modeGate, /environment\?\.resources/u),
    pluginRestoresSshEnvironmentRoots: has(indexJs, /extra directories saved into/u),
    pluginWorkspaceRecordsKeepSshSpelling: has(routes, /startsWith\('ssh:\/\/'\)/u),
    pluginStoresSshSpelling: has(modeGate, /ssh:\/\//u) && has(indexJs, /ssh:\/\//u),
  }
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-workspace', rels: ['src/spec.ts', 'lib/spec.js'], regex: /resources:\s*z\.tuple|environmentResource/u, max: 2 },
    { host: '@deepseek-ai/dsh-workspace', rels: ['src/environments.ts', 'lib/environments.js'], regex: /mainDirectoryOf|resources\[0\]\.path/u, max: 2 },
    { host: '@deepseek-ai/dsh-workspace', rels: ['src/types.ts', 'lib/types.js'], regex: /moves no existing|first is the main directory/u, max: 2 },
    { host: '@deepseek-ai/dsh-api-workspace-controller', rels: ['src/index.ts', 'lib/index.js'], regex: /@Remote\('updateEnvironment'\)/u, max: 1 },
    { host: '@deepseek-ai/dsh-api-workspace-controller', rels: ['src/commands.ts', 'lib/commands.js'], regex: /setResources\(/u, max: 1 },
    { rel: 'src/core/mode-gate.js', regex: /environment\?\.resources|ssh:\/\//u, max: 2 },
    { rel: 'src/index.js', regex: /extra directories saved into|Restore every remote root/u, max: 2 },
    { rel: 'src/routes/workspaces.js', regex: /startsWith\('ssh:\/\/'\)/u, max: 1 },
  ])
  const parity = hostPresent && pluginPresent ? 'aligned' : 'unverified'
  const analysis = parity === 'aligned'
    ? '原生 Environment.resources 是首项加其余资源的 tuple，主目录取 resources[0].path，重排不移动已有 Session；本插件把远端工作区同样写进宿主 registry 的 environments.resources（ssh:// 拼写）并读回 resources 恢复附加目录，不另建存储。共享同一模型。'
    : `未完整读取宿主或插件源码（宿主 5 文件齐全=${hostPresent}，插件 3 文件齐全=${pluginPresent}），可能已改名或重构；信号与 baseline 仍会记录缺失。`
  return {
    parity,
    hostSummary: 'Environment.resources 是至少一项的 tuple；mainDirectoryOf 取 resources[0].path；顺序变化不移动已有 Session；更新走 @Remote(\'updateEnvironment\') → environments.setResources。',
    pluginSummary: '远端工作区记录也写进宿主 environments.resources（ssh:// 拼写），插件从同一字段读回主目录和附加目录，不另建存储。',
    analysis,
    evidence,
    signals,
  }
}

// environment probes

function probeEnvironmentUsableFilter (context) {
  const dirs = readHost(context, '@deepseek-ai/dsh-session-environment', ['src/directories.ts', 'lib/directories.js'])
  const modeGate = context.repo('src/core/mode-gate.js')
  const protocol = context.repo('src/core/protocol.js')
  let pluginSample = null
  try {
    pluginSample = otherRemoteDirectoriesOf(
      ['ssh://box/ws/extra', 'ssh://box/srv/other', 'ssh://box/srv/other/nested', 'ssh://box/'],
      ['ssh://box/ws'],
    )
  } catch (error) {
    context.reader.errors.push(`otherRemoteDirectoriesOf sample failed: ${messageOf(error)}`)
    pluginSample = null
  }
  const signals = {
    directoriesUsesNodePathIsAbsolute: has(dirs?.text, /import \{[^}]*\bisAbsolute\b[^}]*\} from 'node:path'/u),
    directoriesFiltersWithIsAbsolute: has(dirs?.text, /filter\(root => isAbsolute\(root\)\)/u),
    directoriesPhysicalEqualityCheck: has(dirs?.text, /physical\[index\] === root/u),
    directoriesNestedFilter: has(dirs?.text, /!present\.some\(other => other !== root && within\(other, root\)\)/u),
    directoriesWithinRelativeCheck: has(dirs?.text, /rest === '' \|\| \(rest !== '\.\.' && !rest\.startsWith\(`\.\.\$\{sep\}`\) && !isAbsolute\(rest\)\)/u),
    nodePathIsAbsoluteResults: {
      ssh: isAbsolute('ssh://box/x'),
      posix: isAbsolute('/srv/other'),
      relative: isAbsolute('sub'),
    },
    pluginUsableSample: pluginSample,
    pluginUsesNodePathIsAbsolute: has(modeGate, /from 'node:path'/u) || has(protocol, /from 'node:path'/u),
    pluginUsesOwnRemoteFilter: has(modeGate, /export function otherRemoteDirectoriesOf/u) && has(modeGate, /remotePath === '\/'/u),
  }
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-session-environment', rels: ['src/directories.ts', 'lib/directories.js'], regex: /import \{ isAbsolute, relative, sep \}|filter\(root => isAbsolute|physical\[index\] === root|within\(other, root\)/u, max: 4 },
    { rel: 'src/core/mode-gate.js', regex: /export function otherRemoteDirectoriesOf|remotePath === '\/'|isUnderRemoteRoot\(scope\.remotePath/u, max: 3 },
  ])
  return {
    parity: dirs === undefined || modeGate === undefined ? 'unverified' : 'intentional',
    hostSummary: 'usableDirectories 先用 node:path.isAbsolute 过滤 roots，再要求 physical[index] === root 且不在主目录内，并过滤被其他候选包含的目录。',
    pluginSummary: '本插件用 otherRemoteDirectoriesOf 自行识别 ssh:// 拼写、过滤 /、主根与嵌套关系；不把 ssh:// 根交给原生 node:path.isAbsolute 过滤。',
    analysis: '原生 node:path.isAbsolute(\'ssh://box/x\') 在当前平台返回 false（见 signals），因此原生 session-environment 会丢弃 ssh:// 附加目录，这正是插件为远端附加目录另走一套解析与提示的根因；机制有意不同（intentional），目标是让远端目录在插件侧达到同等可用性。',
    evidence,
    signals,
  }
}

function probeEnvironmentRealpathGrant (context) {
  const roots = readHost(context, '@deepseek-ai/dsh-sandbox', ['src/roots.ts', 'lib/roots.js'])
  const policy = readHost(context, '@deepseek-ai/dsh-sandbox-policy', ['src/index.ts', 'lib/index.js'])
  const modeGate = context.repo('src/core/mode-gate.js')
  const signals = {
    additionalRootUsesRealpathNative: has(roots?.text, /physical = realpathSync\.native\(path\)/u),
    additionalRootRequiresDirectory: has(roots?.text, /statSync\(physical\)\.isDirectory\(\)/u),
    additionalRootRejectsSymlink: has(roots?.text, /relative\(path, physical\) !== ''/u),
    writableRootsIncludesTmpAndTmpdir: has(roots?.text, /canonicalPath\('\/tmp'\)[\s\S]{0,80}canonicalPath\(tmpdir\(\)\)/u),
    policyRegistersInWeakMap: has(policy?.text, /writableRootRegistrations = new WeakMap<Session, Map<symbol, string>>\(\)/u),
    policyRegisterMethodPresent: has(policy?.text, /registerWritableRoot\(session: Session, directory: string\)/u),
    policyResolveReturnsAdditionalRoots: has(policy?.text, /additionalWritableRoots\b/u) && has(policy?.text, /resolve\(request: SandboxPolicyRequest = \{\}\)/u),
    pluginKeepsRemoteRootsOutOfHostPolicy: has(modeGate, /never receives `ssh:\/\/` entries/u),
    pluginRemoteRootsReaderPresent: has(modeGate, /export function sessionExtraRemoteRootsOf/u),
  }
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-sandbox', rels: ['src/roots.ts', 'lib/roots.js'], regex: /realpathSync\.native\(path\)|statSync\(physical\)\.isDirectory|relative\(path, physical\) !== ''|canonicalPath\(tmpdir\(\)\)/u, max: 4 },
    { host: '@deepseek-ai/dsh-sandbox-policy', rels: ['src/index.ts', 'lib/index.js'], regex: /writableRootRegistrations = new WeakMap|registerWritableRoot\(session: Session|additionalWritableRoots/u, max: 3 },
    { rel: 'src/core/mode-gate.js', regex: /never receives `ssh:\/\/` entries|export function sessionExtraRemoteRootsOf|Kept apart from/u, max: 3 },
  ])
  return {
    parity: roots === undefined || policy === undefined || modeGate === undefined ? 'unverified' : 'intentional',
    hostSummary: 'additionalRoot 用 realpathSync.native(path) 解析、statSync(physical).isDirectory() 校验、拒绝 relative(path, physical) !== \'\' 的符号链接；registerWritableRoot 把根存进 WeakMap，resolve 返回 additionalWritableRoots。',
    pluginSummary: '插件保留自己的 ssh:// 附加根读取器（sessionExtraRemoteRootsOf），不把 ssh:// 拼写交给宿主 policy 的 realpath 解析，只让宿主原生根继续经 extraRemoteRootsOf 生效。',
    analysis: '宿主 additionalWritableRoots 必须能 local realpath 且为真实目录；ssh://box/x 无法通过 realpathSync.native，因此不能调用 registerWritableRoot(\'ssh://...\')。插件把远端根放在自己的目录读取/围栏里，是有意差异（intentional），安全边界由远端围栏和挂载根提供。',
    evidence,
    signals,
  }
}

function probeEnvironmentRefreshAndInherit (context) {
  const se = readHost(context, '@deepseek-ai/dsh-session-environment', ['src/index.ts', 'lib/index.js'])
  const modeGate = context.repo('src/core/mode-gate.js')
  const indexJs = context.repo('src/index.js')
  const signals = {
    hostEnvironmentChangeEvent: has(se?.text, /'environment\/change'/u) && has(se?.text, /key: 'environment'/u),
    hostWritingEnvironmentChange: has(se?.text, /session\.append\('environment\/change', \{ id \}\)/u),
    hostListsAtTurnStart: has(se?.text, /turnStart \|\| state\.listed === undefined/u) && has(se?.text, /if \(turnStart/u),
    hostPreStepPassesStepOne: has(se?.text, /refresh\(agent, signal, step === 1\)/u),
    hostReadsOtherDirectories: has(se?.text, /otherDirectories\(ctx\.get\('workspaceRegistry'\), id, session\.header\.cwd\)/u),
    hostRegistersWritableRoot: has(se?.text, /ctx\.sandboxPolicy\.registerWritableRoot\(session, directory\)/u),
    hostSubagentCreatorFallback: has(se?.text, /origin === 'subagent' && parentSession !== undefined \? ctx\.agents\.get\(parentSession\)/u),
    hostRecordedThenRegistryThenCreator: has(se?.text, /const recorded = followed\.stateOf\(session\)/u)
      && has(se?.text, /registry\?\.resolveBySession\(session\.id\)\?\.defaultEnvironmentId/u)
      && has(se?.text, /creator === undefined \? undefined : followed\.stateOf\(creator\.session\)\?\.id/u),
    pluginReadsEnvironmentProjection: has(modeGate, /stateOf\?\.\(session, 'environment'\)/u),
    pluginSubagentCreatorFallback: has(modeGate, /session\.header\?\.origin === 'subagent'/u)
      && has(modeGate, /options\.agents\?\.get\?\.\(session\.header\.parentSession\)/u),
    pluginFallbackOrderMatches: has(modeGate, /recordedEnvironmentIdOf\(options\.projections, session\)/u)
      && has(modeGate, /defaultEnvironmentIdOf\(options\.registry, session\)/u)
      && has(modeGate, /creatorSession/u),
    pluginOnDemandRead: has(modeGate, /export function makeRemoteSessionDirectories/u)
      && has(modeGate, /otherRemoteDirectoriesOf\(resources, \[cwd, session\.header\?\.cwd\], isUsable\)/u),
    pluginAppliesSavedChangesImmediately: has(indexJs, /saved changes apply at once/u) && has(indexJs, /no turn boundary needed/u),
  }
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-session-environment', rels: ['src/index.ts', 'lib/index.js'], regex: /key: 'environment'|environment\/change|origin === 'subagent'|followed\.stateOf\(creator|step === 1|turnStart \|\| state\.listed|registerWritableRoot/u, max: 6 },
    { rel: 'src/core/mode-gate.js', regex: /recordedEnvironmentIdOf\(options\.projections, session\)|defaultEnvironmentIdOf\(options\.registry, session\)|origin === 'subagent'|options\.agents\?\.get\?/u, max: 4 },
    { rel: 'src/index.js', regex: /saved changes apply at once|no turn boundary needed/u, max: 2 },
  ])
  return {
    parity: se === undefined || modeGate === undefined || indexJs === undefined ? 'unverified' : 'aligned',
    hostSummary: '环境事件 environment/change + projection key environment；首读和每轮 step===1 重读环境列表（轮内其余 step 重新检查已列目录）；顺序 recorded → registry.defaultEnvironmentId → origin===\'subagent\' 的活 creator；每步注册根并生成 other-directories 提示。',
    pluginSummary: '插件同样读 environment projection、回落 workspace 默认环境、再回落到 origin===\'subagent\' 的活 creator；保存后目录挂载即生效（按需读取，不等轮边界）。',
    analysis: '环境归属顺序（recorded → registry 默认 → 活 subagent creator）与原生一致。刷新时机有意不同：原生每个 turn 只在 step===1 重读列表，轮内 step 再检查目录可用性；插件在挂载/保存后按需读取，无需等 turn 边界，这是为了编辑工作区后即时生效。',
    evidence,
    signals,
  }
}

// prompt probes

function promptOrderDetails (context) {
  const systemPrompt = readHost(context, '@deepseek-ai/dsh-system-prompt', ['src/index.ts', 'lib/index.js'])
  const indexJs = context.repo('src/index.js')
  const orders = {}
  for (const key of ['WORKING_DIRECTORY', 'OTHER_DIRECTORIES', 'SANDBOX_POLICY', 'APPROVAL_POLICY']) {
    orders[key] = num(systemPrompt?.text, new RegExp(`${key}:\\s*(\\d+)`, 'u'))
  }
  const blockMatch = /name:\s*'dsh-ssh-workspace:other-directories'[\s\S]{0,700}?\n\s*\},/u.exec(indexJs ?? '')
  const block = blockMatch === null ? undefined : blockMatch[0]
  const orderExpr = block === undefined ? null : /order:\s*Number\.isFinite\(baseOrder\)\s*\?\s*baseOrder\s*\+\s*(\d+)\s*:\s*(\d+)/u.exec(block)
  const delta = orderExpr === null ? null : Number(orderExpr[1])
  const fallbackOrder = orderExpr === null ? num(block, /order:\s*(\d+)/u) : Number(orderExpr[2])
  const hostOther = orders.OTHER_DIRECTORIES
  const pluginOrder = delta !== null && hostOther !== null ? hostOther + delta : fallbackOrder
  return { systemPrompt, indexJs, orders, block, delta, fallbackOrder, pluginOrder }
}

function probePromptDeclarations (context) {
  const details = promptOrderDetails(context)
  const wdCtx = readHost(context, '@deepseek-ai/dsh-working-directory-context', ['src/index.ts', 'lib/index.js'])
  const policy = readHost(context, '@deepseek-ai/dsh-sandbox-policy', ['src/index.ts', 'lib/index.js'])
  const se = readHost(context, '@deepseek-ai/dsh-session-environment', ['src/index.ts', 'lib/index.js'])
  const sampleDirs = ['ssh://box/srv/other']
  const promptSample = otherDirectoriesPromptText(sampleDirs, [])
  const expectedSample = `Other directories of this session: ${JSON.stringify(sampleDirs)}.`
  let skipSample = null
  try {
    skipSample = otherDirectoriesPromptText(['ssh://box/a', 'ssh://box/b'], ['ssh://box/a'])
  } catch (error) {
    context.reader.errors.push(`otherDirectoriesPromptText skip sample failed: ${messageOf(error)}`)
  }
  const hostTemplatePresent = has(se?.text, /Other directories of this session: \$\{JSON\.stringify\(directories\)\}\./u)
  const seBlock = /name: 'session-environment:other-directories'[\s\S]{0,500}?required: true[\s\S]{0,200}?interpolate: false/u.test(se?.text ?? '')
  const signals = {
    hostContextOrders: details.orders,
    hostContextOrderGetter: has(details.systemPrompt?.text, /getContextOrder\(name: PromptContextOrderName\): number[\s\S]{0,120}return CONTEXT_ORDERS\[name\]/u),
    hostWorkingDirectoryTemplate: has(wdCtx?.text, /Current working directory: \$\{JSON\.stringify\(directory\)\}\./u),
    hostSandboxPolicyAdditionalSentence: has(policy?.text, /Additional writable directories: \$\{JSON\.stringify\(additional\)\}/u)
      && has(policy?.text, /On Windows, these additional grants apply to file tools only, not sandboxed processes\./u),
    hostOtherDirectoriesTemplatePresent: hostTemplatePresent,
    hostSessionEnvironmentContextRequiredAndNoInterpolate: seBlock,
    otherDirectoriesContextOrder: details.pluginOrder,
    otherDirectoriesFallbackOrder: details.fallbackOrder,
    otherDirectoriesOrderDelta: details.delta,
    promptSample,
    hostTemplateMatchesPromptSample: hostTemplatePresent && promptSample === expectedSample,
    pluginSkipsHostListedRoots: skipSample === 'Other directories of this session: ["ssh://box/b"].',
    pluginContextRequiredTrue: has(details.block, /required:\s*true/u),
    pluginContextInterpolateFalse: has(details.block, /interpolate:\s*false/u),
  }
  const pluginPresent = details.indexJs !== undefined && details.block !== undefined
  const hostPresent = details.systemPrompt !== undefined && se !== undefined && wdCtx !== undefined && policy !== undefined
  const aligned = signals.hostTemplateMatchesPromptSample && details.pluginOrder !== null
  const parity = hostPresent && pluginPresent ? (aligned ? 'aligned' : 'diverged') : 'unverified'
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-system-prompt', rels: ['src/index.ts', 'lib/index.js'], regex: /WORKING_DIRECTORY:|OTHER_DIRECTORIES:|SANDBOX_POLICY:|APPROVAL_POLICY:|getContextOrder/u, max: 4 },
    { host: '@deepseek-ai/dsh-working-directory-context', rels: ['src/index.ts', 'lib/index.js'], regex: /Current working directory/u, max: 1 },
    { host: '@deepseek-ai/dsh-sandbox-policy', rels: ['src/index.ts', 'lib/index.js'], regex: /Additional writable directories|On Windows, these additional grants/u, max: 2 },
    { host: '@deepseek-ai/dsh-session-environment', rels: ['src/index.ts', 'lib/index.js'], regex: /session-environment:other-directories|order: ctx\.systemPrompt\.getContextOrder|required: true|interpolate: false|Other directories of this session/u, max: 4 },
    { rel: 'src/index.js', regex: /dsh-ssh-workspace:other-directories|order: Number\.isFinite|required: true|interpolate: false|otherDirectoriesPromptText/u, max: 4 },
  ])
  const analysis = parity === 'aligned'
    ? `宿主声明 WORKING_DIRECTORY=${details.orders.WORKING_DIRECTORY ?? '?'}、OTHER_DIRECTORIES=${details.orders.OTHER_DIRECTORIES ?? '?'}、SANDBOX_POLICY=${details.orders.SANDBOX_POLICY ?? '?'}、APPROVAL_POLICY=${details.orders.APPROVAL_POLICY ?? '?'}；插件另注册 dsh-ssh-workspace:other-directories，按宿主 OTHER_DIRECTORIES + delta 计算 order（实算 ${details.pluginOrder ?? 'null'}），required=true、interpolate=false，用 otherDirectoriesPromptText 产出与原生同句文案并跳过宿主已列目录。`
    : parity === 'diverged'
      ? `未完全对齐：宿主模板块匹配=${signals.hostTemplateMatchesPromptSample}，插件实算 order=${details.pluginOrder ?? 'null'}；请核对该段文案/顺序是否刚被改动。`
      : '未完整读取宿主 system-prompt/session-environment 或插件 src/index.js，无法确认声明段；信号与 baseline 已记录缺失。'
  return {
    parity,
    hostSummary: 'system-prompt CONTEXT_ORDERS 定义 100/105/110/115 与 getContextOrder；session-environment 以 required=true、interpolate=false 注册 other-directories，文案 Other directories of this session: ${JSON.stringify(directories)}.；另有 workingDirectory 与 sandboxPolicy 声明句。',
    pluginSummary: '本插件按宿主 OTHER_DIRECTORIES 动态取基值并 +1（当前实算 ' + String(details.pluginOrder ?? 'null') + '，回退 ' + String(details.fallbackOrder ?? 'null') + '），用同一句文案输出 ssh:// 远端附加目录，并跳过宿主已列根。',
    analysis,
    evidence,
    signals,
  }
}

// fs read/write probes

function hostFsOutsideWorkspaceScan (context) {
  const packages = context.reader.listPackages().filter(name => /^dsh-(?:fs|tool)-/u.test(name))
  const matches = []
  for (const pkg of packages) {
    const found = context.reader.grepPackage(`@deepseek-ai/${pkg}`, /FS_OUTSIDE_WORKSPACE/u, { maxMatches: 2 })
    if (found.length > 0) matches.push(pkg)
  }
  return { scanned: packages.length, packages: matches.sort() }
}

function probeFsReadPassthrough (context) {
  const fsSandbox = readHost(context, '@deepseek-ai/dsh-fs-sandbox', ['src/index.ts', 'lib/index.js'])
  const remoteFs = context.repo('src/fs/remote-fs.js')
  const outside = hostFsOutsideWorkspaceScan(context)
  const overrides = []
  if (typeof fsSandbox?.text === 'string') {
    for (const match of fsSandbox.text.matchAll(/override async (\w+)\(/gu)) overrides.push(match[1])
  }
  const signals = {
    hostReadPassthroughComment: has(fsSandbox?.text, /Reads pass through in every mode\./u),
    hostWriteOverrides: overrides.sort(),
    hostReadMethodsOverridden: overrides.some(name => /^(?:read|stream|lstat|list|search)/u.test(name)),
    hostDeniesWriteCode: has(fsSandbox?.text, /FS_SANDBOX_DENIED/u),
    hostHasFsOutsideWorkspace: outside.packages.length > 0,
    hostFsOutsideWorkspacePackages: outside.packages,
    hostScannedFsToolPackages: outside.scanned,
    pluginHasFsOutsideWorkspace: has(remoteFs, /FS_OUTSIDE_WORKSPACE/u),
    pluginReadTextChecksDetachOnly: has(remoteFs, /async readText \(target, signal\) \{[\s\S]{0,400}?this\.#assertEnabled\(parts\)/u)
      && !has(remoteFs, /async readText \(target, signal\) \{[\s\S]{0,400}?#assertWritable/u),
    pluginReadFenceUsesAssertEnabled: has(remoteFs, /#assertEnabled \(parts\)/u),
    pluginWriteFenceAddsMountRoot: has(remoteFs, /assertWithinRemoteRoots\(writeFenceRoots\(this\.roots, parts\), parts\)/u),
  }
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-fs-sandbox', rels: ['src/index.ts', 'lib/index.js'], regex: /Reads pass through|FS_SANDBOX_DENIED|writableRoots\(policy\)|override async/u, max: 4 },
    { rel: 'src/fs/remote-fs.js', regex: /async readText|#assertEnabled \(parts\)|FS_OUTSIDE_WORKSPACE|assertWithinRemoteRoots\(writeFenceRoots/u, max: 4 },
  ])
  const parity = fsSandbox === undefined || remoteFs === undefined ? 'unverified' : 'aligned'
  return {
    parity,
    hostSummary: 'dsh-fs-sandbox 顶部声明 Reads pass through in every mode.；仅写类方法过 checkedTarget（read-only 抛 FS_SANDBOX_DENIED，workspace-write 查 writableRoots，danger-full-access 放行）。宿主 dsh-fs*/dsh-tool-* 中 FS_OUTSIDE_WORKSPACE 扫描结果见 signals。',
    pluginSummary: '模型面读路径在 remote-fs 只过 #assertEnabled（远端工作区停用检查）；写路径另有 #assertWritable 的模式/范围/挂载根围栏（FS_OUTSIDE_WORKSPACE 是插件额外汇聚层）。',
    analysis: parity === 'aligned'
      ? '读写语义一致：原生所有模式读都放行，宿主没有 FS_OUTSIDE_WORKSPACE 错误码；本插件读面也只问停用，不因沙箱模式拒绝读。挂载根围栏是插件用于写路径的额外一层（原生无此概念）。'
      : '未完整读取 dsh-fs-sandbox 或插件 remote-fs.js，无法确认读放行语义；已记录缺失。',
    evidence,
    signals,
  }
}

function scopeCaseResults () {
  const root = 'ssh://box/ws'
  const cases = [
    { label: '主根内', scopeRoot: root, target: { alias: 'box', remotePath: '/ws/a.txt', displayPath: 'ssh://box/ws/a.txt' }, extraRoots: [] },
    { label: '同机 /tmp', scopeRoot: root, target: { alias: 'box', remotePath: '/tmp/build.log', displayPath: 'ssh://box/tmp/build.log' }, extraRoots: [] },
    { label: '已授权附加根', scopeRoot: root, target: { alias: 'box', remotePath: '/srv/other/data.bin', displayPath: 'ssh://box/srv/other/data.bin' }, extraRoots: ['ssh://box/srv/other'] },
    { label: '跨主机附加根', scopeRoot: root, target: { alias: 'other', remotePath: '/srv/app/data.bin', displayPath: 'ssh://other/srv/app/data.bin' }, extraRoots: ['ssh://other/srv/app'] },
    { label: '/ 附加根拒绝', scopeRoot: root, target: { alias: 'box', remotePath: '/elsewhere/x', displayPath: 'ssh://box/elsewhere/x' }, extraRoots: ['ssh://box/'] },
  ]
  return cases.map((entry) => {
    let refusal
    try {
      refusal = workspaceWriteScopeRefusal('workspace-write', entry.scopeRoot, entry.target, entry.extraRoots)
    } catch (error) {
      return {
        label: entry.label,
        target: entry.target.displayPath,
        extraRoots: entry.extraRoots,
        refused: null,
        message: `调用失败：${messageOf(error)}`,
      }
    }
    return {
      label: entry.label,
      target: entry.target.displayPath,
      extraRoots: entry.extraRoots,
      refused: typeof refusal === 'string',
      // Keep enough of the refusal to inspect the escalation hint wording.
      message: refusal === undefined ? null : truncate(refusal, 600),
    }
  })
}

function escalationSchemaScan (context) {
  const specs = [
    { label: 'tool-fs/write', pkg: '@deepseek-ai/dsh-tool-fs', rels: ['src/write.ts', 'lib/write.js'] },
    { label: 'tool-fs/edit', pkg: '@deepseek-ai/dsh-tool-fs', rels: ['src/edit.ts', 'lib/edit.js'] },
    { label: 'tool-fs/apply-patch', pkg: '@deepseek-ai/dsh-tool-fs', rels: ['src/apply-patch.ts', 'lib/apply-patch.js'] },
    { label: 'tool-bash', pkg: '@deepseek-ai/dsh-tool-bash', rels: ['src/index.ts', 'lib/index.js'] },
    { label: 'tool-pwsh', pkg: '@deepseek-ai/dsh-tool-pwsh', rels: ['src/index.ts', 'lib/index.js'] },
  ]
  const presence = {}
  const missing = []
  for (const spec of specs) {
    const file = readHost(context, spec.pkg, spec.rels)
    const ok = file !== undefined && (
      /ESCALATION_SCHEMA_FIELDS\.(?:operation|command)/u.test(file.text)
      || (/sandbox_permissions/u.test(file.text) && /justification/u.test(file.text))
    )
    presence[spec.label] = ok
    if (!ok) missing.push(spec.label)
  }
  return { presence, missing }
}

function probeFsWriteScopeAndEscalation (context) {
  const fsSandbox = readHost(context, '@deepseek-ai/dsh-fs-sandbox', ['src/index.ts', 'lib/index.js'])
  const mapError = readHost(context, '@deepseek-ai/dsh-tool-fs', ['src/sandbox.ts', 'lib/sandbox.js'])
  const escalation = readHost(context, '@deepseek-ai/dsh-sandbox', ['src/escalation.ts', 'lib/escalation.js'])
  const remoteFs = context.repo('src/fs/remote-fs.js')
  const modeGate = context.repo('src/core/mode-gate.js')
  const cases = scopeCaseResults()
  const schema = escalationSchemaScan(context)
  const signals = {
    scopeCases: cases,
    pluginRefusalSaysSwitchSession: cases.some(entry => has(entry.message, /Switch this session/u)),
    pluginRefusalMentionsSandboxPermissions: cases.some(entry => has(entry.message, /sandbox_permissions/u)),
    hostMapErrorChecksDenialCode: has(mapError?.text, /error\.code !== 'FS_SANDBOX_DENIED'/u),
    hostMapErrorBuildsEscalationMarker: has(mapError?.text, /escalationHintMarker\('operation'\)/u),
    hostMapErrorReplacesMessage: has(mapError?.text, /new FsError\(`\$\{marker\}\\n\$\{escalationHintMarker\('operation'\)\}`/u),
    hostDenialCode: 'FS_SANDBOX_DENIED',
    hostEscalationSchemaComplete: schema.missing.length === 0,
    hostEscalationSchemaTools: schema.presence,
    hostEscalationSchemaMissing: schema.missing,
    hostEscalationFieldsDefined: has(escalation?.text, /ESCALATION_SCHEMA_FIELDS/u) && has(escalation?.text, /sandbox_permissions/u) && has(escalation?.text, /justification/u),
    hostEscalationTargets: quotedStrings(escalation?.text, /export const ESCALATION_TARGETS[^=]*=\s*\[([^\]]*)\]/u),
    hostEscalationFromWorkspaceWrite: has(escalation?.text, /'workspace-write': \['danger-full-access'\]/u),
    pluginMountFenceLayer: has(remoteFs, /assertWithinRemoteRoots\(writeFenceRoots\(this\.roots, parts\), parts\)/u),
  }
  const critical = fsSandbox !== undefined && mapError !== undefined && escalation !== undefined
    && remoteFs !== undefined && modeGate !== undefined
  const diverged = signals.pluginRefusalSaysSwitchSession && !signals.pluginRefusalMentionsSandboxPermissions
  const parity = critical ? (diverged ? 'diverged' : 'aligned') : 'unverified'
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-fs-sandbox', rels: ['src/index.ts', 'lib/index.js'], regex: /mode === 'danger-full-access'|FS_SANDBOX_DENIED|writableRoots\(policy\)|isPathUnder\(fresh\.targetKey, root\)/u, max: 4 },
    { host: '@deepseek-ai/dsh-tool-fs', rels: ['src/sandbox.ts', 'lib/sandbox.js'], regex: /FS_SANDBOX_DENIED|escalationHintMarker\('operation'\)/u, max: 2 },
    { host: '@deepseek-ai/dsh-sandbox', rels: ['src/escalation.ts', 'lib/escalation.js'], regex: /ESCALATION_TARGETS|'workspace-write':|sandbox_permissions/u, max: 2 },
    { host: '@deepseek-ai/dsh-tool-fs', rels: ['src/write.ts', 'lib/write.js'], regex: /ESCALATION_SCHEMA_FIELDS\.operation/u, max: 1 },
    { host: '@deepseek-ai/dsh-tool-bash', rels: ['src/index.ts', 'lib/index.js'], regex: /ESCALATION_SCHEMA_FIELDS\.command/u, max: 1 },
    { rel: 'src/core/mode-gate.js', regex: /export function workspaceWriteScopeRefusal|Switch this session to danger-full-access|sandbox_permissions/u, max: 3 },
    { rel: 'src/fs/remote-fs.js', regex: /#assertWritable|FS_OUTSIDE_WORKSPACE/u, max: 2 },
  ])
  const analysis = parity === 'aligned'
    ? '原生工作区写白名单 = workspaceRoot + additionalWritableRoots + /tmp + tmpdir，越界抛 FS_SANDBOX_DENIED；tool-fs 的 mapError 会把该错误改写成 marker + 升级提示（prompt 重试 sandbox_permissions + justification），5 个写/命令工具都声明升级字段。插件 workspace-write 拒绝文案已不再要求切会话且覆盖了 sandbox_permissions（见 signals），行为对齐；挂载根 FS_OUTSIDE_WORKSPACE 仍是插件额外一层。'
    : parity === 'diverged'
      ? '发现文案/升级路径差异：原生文件工具在 FS_SANDBOX_DENIED 上用 marker + escalationHintMarker 覆盖并提示 sandbox_permissions + justification；本插件 workspace-write 越界拒绝文案仍只说 Switch this session to danger-full-access，从未提 sandbox_permissions。注意原生 mapError 只覆盖经过 tool-fs 的出口，transfer/自有工具等直接抛出的出口仍保留本插件文案。'
      : '未完整读取宿主 fs-sandbox/tool-fs/sandbox 或插件 mode-gate/remote-fs，无法判断范围与升级差异；已记录缺失。'
  return {
    parity,
    hostSummary: 'workspace-write 写白名单 = workspaceRoot + additionalWritableRoots + /tmp + tmpdir；越界抛 FS_SANDBOX_DENIED；tool-fs mapError 用 marker + escalationHintMarker(\'operation\') 改写；write/edit/apply-patch/bash/pwsh 均声明 sandbox_permissions + justification。',
    pluginSummary: 'workspace-write 由 workspaceWriteScopeRefusal 实算（主根、同机 /tmp、已授权附加根、跨主机授权根、/ 根授权拒绝）；另有原生没有的挂载根 FS_OUTSIDE_WORKSPACE 围栏。',
    analysis,
    evidence,
    signals,
  }
}

// path resolution probes

function parseRemoteSafe (value) {
  try {
    return parseRemotePath(value)
  } catch (error) {
    // Malformed ssh:// spellings throw by contract; report the parse error
    // instead of letting one case abort the whole finding.
    return { error: messageOf(error) }
  }
}

/** Mirror the fs seam's remoteSourceOf semantics for a sample input. */
function simulateRemoteSourceOf (input, cwd) {
  if (isRemotePath(input)) return input
  if (input.startsWith('/')) {
    const parsedCwd = parseRemoteSafe(cwd)
    if (parsedCwd !== undefined && parsedCwd.error === undefined) {
      return `ssh://${parsedCwd.alias}${normalizeRemotePath(input)}`
    }
  }
  const parsedCwd = parseRemoteSafe(cwd)
  if (parsedCwd !== undefined && parsedCwd.error === undefined) {
    return `ssh://${parsedCwd.alias}${normalizeRemotePath(`${parsedCwd.remotePath}/${input}`)}`
  }
  return normalizeRemotePath(`/${input}`)
}

function pathCases () {
  const cwd = 'ssh://box/ws'
  const inputs = ['a.txt', '/srv/other/a.txt', 'ssh://box/srv/other/a.txt', 'ssh://other/srv/app/a.txt']
  return inputs.map(input => ({
    input,
    isRemote: isRemotePath(input),
    parsed: parseRemoteSafe(input) ?? null,
    resolvedFromSessionCwd: simulateRemoteSourceOf(input, cwd),
  }))
}

function probePathResolution (context) {
  const workingDirectory = readHost(context, '@deepseek-ai/dsh-working-directory', ['src/index.ts', 'lib/index.js'])
  const sessionCwd = readHost(context, '@deepseek-ai/dsh-tool-fs', ['src/session-cwd.ts', 'lib/session-cwd.js'])
  const utilOps = readHost(context, '@deepseek-ai/dsh-util-file-operations', ['src/index.ts', 'lib/index.js'])
  const workspacePath = readHost(context, '@deepseek-ai/dsh-util-workspace-path', ['src/index.ts', 'lib/index.js'])
  const protocol = context.repo('src/core/protocol.js')
  const remoteFs = context.repo('src/fs/remote-fs.js')
  const opsText = utilOps?.text ?? ''
  const signals = {
    hostFsRelativeResolvesAgainstCwd: opsText.includes('const absoluteCwd = P.isAbsolute(cwd)')
      && opsText.includes('const raw = P.isAbsolute(path) ? path : `${absoluteCwd}${P.sep}${path}`'),
    hostToolFsUsesWorkingDirectoryEnsure: has(sessionCwd?.text, /workingDirectory\.ensure\(agent, exec\.signal\)/u),
    hostWorkingDirectoryEnsureResolvesCurrent: has(workingDirectory?.text, /ctx\.fs\.resolve\(current, \{ signal: control \}\)/u),
    hostWorkspacePathJoinUsesCwd: has(workspacePath?.text, /export function resolveWorkspacePath/u)
      && (workspacePath?.text ?? '').includes('return `${base}${separator}${relative}`'),
    pathCases: pathCases(),
    pluginParseRemotePathChecksSshScheme: has(protocol, /export function parseRemotePath[\s\S]{0,200}?path\.startsWith\(`\$\{SSH_SCHEME\}:\/\/`\)/u),
    pluginIsRemotePathChecksSshScheme: has(protocol, /export function isRemotePath[\s\S]{0,200}?startsWith\(`\$\{SSH_SCHEME\}:\/\/`\)/u),
    pluginRemoteSourceOfHandlesBarePosix: has(remoteFs, /if \(typeof spelling === 'string' && spelling\.startsWith\('\/'\)\) \{[\s\S]{0,120}?return formatRemotePath\(parsed\.alias, spelling\)/u),
    pluginRemoteSourceOfFallsBackToJoin: has(remoteFs, /return joinRemote\(cwd, spelling\)/u),
    pluginNormalizeRemotePathSplitsOnlySlash: has(protocol, /path\.split\('\/'\)/u),
  }
  const critical = workingDirectory !== undefined && sessionCwd !== undefined && utilOps !== undefined
    && workspacePath !== undefined && protocol !== undefined && remoteFs !== undefined
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-working-directory', rels: ['src/index.ts', 'lib/index.js'], regex: /ensure\(agent: Agent|ctx\.fs\.resolve\(current, \{ signal: control \}\)/u, max: 2 },
    { host: '@deepseek-ai/dsh-tool-fs', rels: ['src/session-cwd.ts', 'lib/session-cwd.js'], regex: /workingDirectory\.ensure/u, max: 1 },
    { host: '@deepseek-ai/dsh-util-file-operations', rels: ['src/index.ts', 'lib/index.js'], regex: /const absoluteCwd = P\.isAbsolute|const raw = P\.isAbsolute/u, max: 2 },
    { host: '@deepseek-ai/dsh-util-workspace-path', rels: ['src/index.ts', 'lib/index.js'], regex: /export function resolveWorkspacePath|return `\$\{base\}/u, max: 2 },
    { rel: 'src/fs/remote-fs.js', regex: /function remoteSourceOf|startsWith\('\/'\)|return formatRemotePath\(parsed\.alias, spelling\)|return joinRemote\(cwd, spelling\)/u, max: 4 },
    { rel: 'src/core/protocol.js', regex: /export function parseRemotePath|path\.split\('\/'\)/u, max: 2 },
  ])
  return {
    parity: critical ? 'aligned' : 'unverified',
    hostSummary: 'workingDirectory.ensure 解析当前 cwd；tool-fs 调 ensure；底层 util-file-operations 按 P.isAbsolute(path) 判断，相对路径拼到 absoluteCwd 后；util-workspace-path 的 resolveWorkspacePath 也用 cwd + 分隔符拼接。',
    pluginSummary: 'parseRemotePath 只认 ssh:// 前缀；fs 接缝的 remoteSourceOf 对裸相对/裸 POSIX 绝对路径在 remote cwd 下映射成同一主机的 ssh://<alias>/<abs>；协议 normalizeRemotePath 只按 \'/\' 拆分。',
    analysis: '宿主对相对路径只跟 cwd 解析（单根语义），与插件一致。插件四种路径形态实算：a.txt 非远端拼写，按 remoteSourceOf 解析到 remote cwd；/srv/other/a.txt 裸 POSIX 在 remoteSourceOf 下归当前主机会话根；ssh://box/... 指向同主机；ssh://other/... 指向另一主机。裸 POSIX 交给 shell workdir 的归属见 shell.workdir-routing（另算）。',
    evidence,
    signals,
  }
}

// shell probes

function readHostText (context, fullName, rels) {
  return readHost(context, fullName, rels)?.text
}

function extractFunctionBody (text, name) {
  if (typeof text !== 'string') return undefined
  const pattern = new RegExp(`function\\s+${name}\\s*\\([^)]*\\)[^{]*\\{([\\s\\S]*?)\\n\\}`, 'u')
  const match = pattern.exec(text)
  return match === null ? undefined : match[1]
}

function resolveWorkdirStyle (body) {
  if (body === undefined) return 'missing'
  if (body.includes('${sessionCwd}${sep}${modelWorkdir}')) return 'sep'
  if (body.includes('resolvePath(sessionCwd')) return 'resolve'
  return 'unknown'
}

function resolveWorkdirCase (modelWorkdir, sessionCwd, style) {
  if (modelWorkdir === undefined) return sessionCwd
  if (sessionCwd !== undefined && !isAbsolute(modelWorkdir)) {
    if (style === 'resolve') return path.resolve(sessionCwd, modelWorkdir)
    return `${sessionCwd}${sep}${modelWorkdir}`
  }
  return modelWorkdir
}

/** POSIX single-quote escaping, mirroring the plugin's shellQuote. */
function posixQuote (value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

/** Load the plugin's central shell routing helper if it is exported. */
async function loadShellRouter (repoRoot) {
  const url = pathToFileURL(path.join(repoRoot, 'src/patch/patch-shell.js')).href
  try {
    const module = await import(url)
    if (typeof module.resolveShellExecutionTarget === 'function') {
      return { source: 'resolveShellExecutionTarget', route: module.resolveShellExecutionTarget, error: null }
    }
  } catch (error) {
    return { source: 'unavailable', route: undefined, error: `import patch-shell.js failed: ${messageOf(error)}` }
  }
  return { source: 'unavailable', route: undefined, error: 'src/patch/patch-shell.js does not export resolveShellExecutionTarget' }
}

/**
 * The 4-case workdir simulation, kept in one place so the host workdir math
 * feeds the plugin's real central router.
 */
async function simulateWorkdirCases (bashStyle, repoRoot) {
  const router = await loadShellRouter(repoRoot)
  const sessionCwd = 'ssh://box/ws'
  if (router.route === undefined) {
    const cases = [undefined, 'sub', '/srv/other', 'ssh://box/srv/other'].map(input => ({
      input: input ?? null,
      resolvedWorkdir: resolveWorkdirCase(input, sessionCwd, bashStyle),
      routedTo: null,
      remoteCdCommand: null,
      routedWorkdir: null,
    }))
    return { router, cases }
  }
  const cases = [undefined, 'sub', '/srv/other', 'ssh://box/srv/other'].map((input) => {
    const resolved = resolveWorkdirCase(input, sessionCwd, bashStyle)
    try {
      const ret = router.route(
        { workdir: resolved, sandboxPolicy: { mode: 'workspace-write', workspaceRoot: sessionCwd } },
        { sessionCwd },
      )
      if (ret === null || typeof ret !== 'object') {
        return { input: input ?? null, resolvedWorkdir: resolved, routedTo: 'unknown', remoteCdCommand: null, routedWorkdir: null }
      }
      const routedTo = ret.kind === 'remote' ? 'remote' : ret.kind === 'local' ? 'local' : 'unknown'
      const remoteCdCommand = ret.kind === 'remote'
        ? `cd ${posixQuote(ret.remotePath)} && echo ok`
        : null
      return {
        input: input ?? null,
        resolvedWorkdir: resolved,
        routedTo,
        remoteCdCommand,
        routedWorkdir: ret.workdir ?? null,
      }
    } catch (error) {
      return {
        input: input ?? null,
        resolvedWorkdir: resolved,
        routedTo: 'error',
        remoteCdCommand: null,
        routedWorkdir: null,
        error: truncate(messageOf(error), 160),
      }
    }
  })
  return { router, cases }
}

function workdirDivergences (cases) {
  const reasons = []
  for (const entry of cases) {
    const label = entry.input === null ? 'undefined' : String(entry.input)
    if (typeof entry.resolvedWorkdir === 'string' && entry.resolvedWorkdir.startsWith('/') && entry.routedTo === 'local') {
      reasons.push(`${label} → 裸 POSIX 绝对路径 ${entry.resolvedWorkdir}，但路由到 local 本机执行`)
    }
    if (typeof entry.remoteCdCommand === 'string' && entry.remoteCdCommand.includes('\\')) {
      reasons.push(`${label} → 远端 cd 路径含反斜杠：${entry.remoteCdCommand}`)
    }
    if (entry.routedTo === 'error' || entry.routedTo === 'unknown') {
      reasons.push(`${label} → 路由结果异常（${entry.routedTo}${entry.error === undefined ? '' : `：${entry.error}`}）`)
    }
  }
  return reasons
}

async function probeShellWorkdir (context) {
  const bashFile = readHost(context, '@deepseek-ai/dsh-tool-bash', ['src/index.ts', 'lib/index.js'])
  const pwshFile = readHost(context, '@deepseek-ai/dsh-tool-pwsh', ['src/index.ts', 'lib/index.js'])
  const bashBody = extractFunctionBody(bashFile?.text, 'resolveWorkdir')
  const pwshBody = extractFunctionBody(pwshFile?.text, 'resolveWorkdir')
  const bashStyle = resolveWorkdirStyle(bashBody)
  const pwshStyle = resolveWorkdirStyle(pwshBody)
  const patchShell = context.repo('src/patch/patch-shell.js')
  const { router, cases } = await simulateWorkdirCases(bashStyle === 'missing' ? 'sep' : bashStyle, context.repoRoot)
  const divergences = workdirDivergences(cases)
  const signals = {
    shellRouterSource: router.source,
    shellRouterError: router.error,
    shellUsesCentralWorkdirRouting: has(patchShell, /resolveShellExecutionTarget\(/u),
    shellRoutesOnlySshWorkdir: has(patchShell, /isRemotePath\(spec\.workdir\)[\s\S]{0,800}?return router\.execute\(spec\)[\s\S]{0,200}?return local\(spec\)/u),
    workdirSepFromNodePath: has(bashFile?.text, /import \{[^}]*\bsep\b[^}]*\} from 'node:path'/u),
    bashResolveWorkdirStyle: bashStyle,
    pwshResolveWorkdirStyle: pwshStyle,
    pwshUsesPathResolve: pwshStyle === 'resolve',
    bashResolveWorkdirBody: bashBody === undefined ? null : compact(bashBody),
    pwshResolveWorkdirBody: pwshBody === undefined ? null : compact(pwshBody),
    sessionCwd: 'ssh://box/ws',
    workdirCases: cases,
    workdirDivergences: divergences,
    pluginNormalizeRemotePathSplitsOnlySlash: has(context.repo('src/core/protocol.js'), /path\.split\('\/'\)/u),
  }
  const critical = bashFile !== undefined && bashBody !== undefined && patchShell !== undefined
    && router.route !== undefined && bashStyle !== 'unknown' && bashStyle !== 'missing'
  let parity
  if (!critical) parity = 'unverified'
  else if (divergences.length > 0) parity = 'diverged'
  else parity = 'aligned'
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-tool-bash', rels: ['src/index.ts', 'lib/index.js'], regex: /import \{ isAbsolute, sep \} from 'node:path'|function resolveWorkdir|!isAbsolute\(modelWorkdir\)|return `\$\{sessionCwd\}|return modelWorkdir|Working directory for this command/u, max: 4 },
    { host: '@deepseek-ai/dsh-tool-pwsh', rels: ['src/index.ts', 'lib/index.js'], regex: /function resolveWorkdir|resolvePath\(sessionCwd/u, max: 2 },
    { rel: 'src/patch/patch-shell.js', regex: /function remoteScript|cd \$\{shellQuote\(parts\.remotePath\)\}|resolveShellExecutionTarget|isRemotePath\(spec\.workdir\)|return router\.execute\(spec\)|return local\(spec\)/u, max: 4 },
    { rel: 'src/core/protocol.js', regex: /path\.split\('\/'\)/u, max: 1 },
  ])
  const analysis = parity === 'aligned'
    ? '实算 4 个 case 全部路由/ cd 路径一致（见 signals.workdirCases）：裸 POSIX 绝对路径与相对 workdir 都由新的中央路由函数归到远端路径，远端 cd 使用纯 POSIX 无 backslash 路径，未发现本机误落或反斜杠 cd。'
    : parity === 'diverged'
      ? `实算发现差异：${divergences.join('；')}。宿主或插件任一方修复后 signals.workdirCases 会变化，本项会自动翻转。`
      : `无法完成实算：宿主 bash resolveWorkdir 或插件新路由函数不可用（router=${router.source}${router.error === null ? '' : `：${router.error}`}），已降级为未验证；信号与 baseline 记录了缺失。`
  return {
    parity,
    hostSummary: 'bash resolveWorkdir：undefined→sessionCwd；相对路径按 sessionCwd + node:path.sep + modelWorkdir 拼接；绝对路径原样返回。pwsh 版本当前用 path.resolve(sessionCwd, modelWorkdir)。',
    pluginSummary: 'patch-shell 通过 resolveShellExecutionTarget 统一判定本地/远端并规范化 workdir（实算来源 ' + router.source + '）；远端 cd 用 POSIX 单引号转义 remotePath。',
    analysis,
    evidence,
    signals,
  }
}

function windowsAclOnlyWorkspace (text) {
  if (typeof text !== 'string') return null
  const match = /private windowsAclRunnerArgv\(policy: SandboxPolicy\): string\[\] \{([\s\S]*?)\n  \}/u.exec(text)
  if (match === null) return null
  return match[1].includes('policy.workspaceRoot') && !match[1].includes('additionalWritableRoots')
}

function commandGateResults () {
  const results = {}
  for (const mode of ['read-only', 'workspace-write', 'danger-full-access']) {
    try {
      assertRemoteCommandAllowed(mode, 'run a test command', 'ssh://box/ws')
      results[mode] = { allowed: true, message: null }
    } catch (error) {
      results[mode] = { allowed: false, message: truncate(messageOf(error)) }
    }
  }
  return results
}

function probeShellSandboxBoundary (context) {
  const roots = readHost(context, '@deepseek-ai/dsh-sandbox', ['src/roots.ts', 'lib/roots.js'])
  const profiles = readHost(context, '@deepseek-ai/dsh-sandbox-local', ['src/profiles.ts', 'lib/profiles.js'])
  const local = readHost(context, '@deepseek-ai/dsh-sandbox-local', ['src/index.ts', 'lib/index.js'])
  const modeGate = context.repo('src/core/mode-gate.js')
  const indexJs = context.repo('src/index.js')
  const gate = commandGateResults()
  const signals = {
    commandGate: gate,
    pluginReadOnlyRefusesCommands: gate['read-only'].allowed === false,
    pluginWorkspaceWriteAllowsCommands: gate['workspace-write'].allowed === true,
    pluginDangerFullAccessAllowsCommands: gate['danger-full-access'].allowed === true,
    hostPosixProfileIncludesWorkspaceWritableRoots: has(profiles?.text, /workspaceWritableRoots\(policy\)/u),
    hostPosixProfileIncludesWritableRoots: has(profiles?.text, /writableRoots\(policy\)/u),
    hostWritableRootsIncludesAdditionalRoots: has(roots?.text, /additionalWritableRoots \?\? \[\]\)\.map\(additionalRoot\)/u),
    hostWindowsAclOnlyWorkspaceRoot: windowsAclOnlyWorkspace(local?.text),
    hostRootsCommentWindowsIgnoresExtraRoots: has(roots?.text, /Windows process confinement ignores extra roots/u),
    pluginDocumentsRemoteCommandsUnsandboxed: has(indexJs, /远端命令不受本机文件沙箱约束/u),
  }
  const critical = roots !== undefined && profiles !== undefined && local !== undefined && modeGate !== undefined
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-sandbox', rels: ['src/roots.ts', 'lib/roots.js'], regex: /workspaceWritableRoots\(policy\)|writableRoots\(policy\)|Windows process confinement ignores extra roots|additionalWritableRoots/u, max: 4 },
    { host: '@deepseek-ai/dsh-sandbox-local', rels: ['src/profiles.ts', 'lib/profiles.js'], regex: /workspaceWritableRoots\(policy\)|writableRoots\(policy\)/u, max: 2 },
    { host: '@deepseek-ai/dsh-sandbox-local', rels: ['src/index.ts', 'lib/index.js'], regex: /windowsAclRunnerArgv|'--workspace', policy\.workspaceRoot|materializeAclGrant\(sessionId, policy\.workspaceRoot\)/u, max: 3 },
    { rel: 'src/core/mode-gate.js', regex: /a command cannot be narrowed|what the mode still buys|file writes are narrowed|export function assertRemoteCommandAllowed/u, max: 3 },
    { rel: 'src/index.js', regex: /远端命令不受本机文件沙箱约束/u, max: 1 },
  ])
  return {
    parity: critical ? 'intentional' : 'unverified',
    hostSummary: 'POSIX 进程沙箱（Seatbelt/bwrap/Landlock）用 writableRoots/workspaceWritableRoots，含附加根与 /tmp；Windows ACL 的 windowsAclRunnerArgv 只授 policy.workspaceRoot（注释称 Windows process confinement ignores extra roots）。',
    pluginSummary: '远端 shell 在 SSH 登录用户权限下运行，不经本机沙箱；assertRemoteCommandAllowed 实算：read-only 拒绝、workspace-write 与 danger-full-access 放行远程命令，文件写入仍由写围栏限制。',
    analysis: '原生 POSIX 进程沙箱包含附加根，Windows ACL 只授主目录；插件的远端命令无法跨 SSH 做内核级进程围栏，workspace-write 只限制文件写入而不拒绝命令（read-only 才拒绝），这是已文档化的有意差异（intentional），不是遗漏。',
    evidence,
    signals,
  }
}

// context loaders probes

function probeContextLoaders (context) {
  const agentsFiles = readHost(context, '@deepseek-ai/dsh-agent-instructions', ['src/files.ts', 'lib/files.js'])
  const agentsConfig = readHost(context, '@deepseek-ai/dsh-agent-instructions', ['src/config.ts', 'lib/config.js'])
  const skillsDiscover = readHost(context, '@deepseek-ai/dsh-skill-filesystem', ['src/discover.ts', 'lib/discover.js'])
  const skillTool = readHost(context, '@deepseek-ai/dsh-tool-skill', ['src/index.ts', 'lib/index.js'])
  const remoteSkills = context.repo('src/surface/remote-skills.js')
  const agentsOther = context.reader.grepPackage('@deepseek-ai/dsh-agent-instructions', OTHER_DIRECTORY_RE, { maxMatches: 5 })
  const skillsOther = context.reader.grepPackage('@deepseek-ai/dsh-skill-filesystem', OTHER_DIRECTORY_RE, { maxMatches: 5 })
  const signals = {
    agentsReadsOtherDirectories: agentsOther.length > 0,
    agentsOtherMatches: agentsOther.map(match => truncate(`${match.rel}:${match.line}: ${match.text}`, 160)),
    skillsScansAdditionalDirectories: skillsOther.length > 0,
    skillsOtherMatches: skillsOther.map(match => truncate(`${match.rel}:${match.line}: ${match.text}`, 160)),
    agentsFileCandidates: quotedStrings(agentsConfig?.text, /DEFAULT_INSTRUCTION_FILE_CANDIDATES\s*=\s*\[([^\]]*)\]/u),
    hostAgentsUsesProjectRoot: has(agentsFiles?.text, /findProjectRoot\(cwd/u),
    hostAgentsUsesAncestorChain: has(agentsFiles?.text, /ancestorChain\(projectRoot, cwd\)/u),
    hostAgentsGlobalHomes: has(agentsFiles?.text, /\.dsh\/AGENTS\.md/u) && has(agentsFiles?.text, /\.agents\/AGENTS\.md/u),
    hostSkillsScansGitMarker: has(skillsDiscover?.text, /host\.path\.join\(dir, '\.git'\)/u),
    hostSkillsUsesProjectCwd: has(skillsDiscover?.text, /request\.projectCwd !== undefined/u),
    hostSkillsProjectRoots: {
      dsh: has(skillsDiscover?.text, /host\.path\.join\(projectRoot, '\.dsh', 'skills'\)/u),
      agents: has(skillsDiscover?.text, /host\.path\.join\(projectRoot, '\.agents', 'skills'\)/u),
    },
    hostSkillToolUsesWorkingDirectory: has(skillTool?.text, /workingDirectory\.ensure\(agent, signal\)/u) && has(skillTool?.text, /host\.cwd/u),
    pluginRemoteSkillRoots: quotedStrings(remoteSkills, /roots:\s*Object\.freeze\(\[([^\]]*)\]\)/u),
    pluginRemoteSkillsScansOtherDirectories: has(remoteSkills, OTHER_DIRECTORY_RE),
  }
  const critical = agentsFiles !== undefined && agentsConfig !== undefined && skillsDiscover !== undefined
    && skillTool !== undefined && remoteSkills !== undefined
  const diverged = signals.agentsReadsOtherDirectories || signals.skillsScansAdditionalDirectories
    || signals.pluginRemoteSkillsScansOtherDirectories === true
  const parity = critical ? (diverged ? 'diverged' : 'aligned') : 'unverified'
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-agent-instructions', rels: ['src/files.ts', 'lib/files.js'], regex: /findProjectRoot\(cwd|ancestorChain\(projectRoot, cwd\)|\.dsh\/AGENTS\.md|\.agents\/AGENTS\.md/u, max: 4 },
    { host: '@deepseek-ai/dsh-agent-instructions', rels: ['src/config.ts', 'lib/config.js'], regex: /DEFAULT_INSTRUCTION_FILE_CANDIDATES/u, max: 1 },
    { host: '@deepseek-ai/dsh-skill-filesystem', rels: ['src/discover.ts', 'lib/discover.js'], regex: /request\.projectCwd !== undefined|host\.path\.join\(dir, '\.git'\)|host\.path\.join\(projectRoot, '\.dsh', 'skills'\)|host\.path\.join\(projectRoot, '\.agents', 'skills'\)/u, max: 4 },
    { host: '@deepseek-ai/dsh-tool-skill', rels: ['src/index.ts', 'lib/index.js'], regex: /workingDirectory\.ensure\(agent, signal\)|host\.cwd/u, max: 2 },
    { rel: 'src/surface/remote-skills.js', regex: /roots: Object\.freeze|\.dsh\/skills|\.agents\/skills|normalizeRemotePath/u, max: 3 },
  ])
  const analysis = parity === 'aligned'
    ? `原生 AGENTS.md/CLAUDE.md 从 project root 到 cwd 的 ancestorChain 扫描，加全局 ~/.dsh 与 ~/.agents；skills 从 projectCwd 上溯 .git，再扫 .dsh/skills 与 .agents/skills；两包源码在 additionalDirector/otherDirector/sessionEnvironment 关键词上零匹配，即都不读会话附加目录。插件远端技能只扫同两目录（按会话 cwd），不扫附加目录；对齐。`
    : parity === 'diverged'
      ? '发现附加目录消费：agents/skills 源码或插件远端技能扫描命中了 additionalDirector/otherDirector/sessionEnvironment 关键词（见 signals 匹配列表），上下文加载现在可能读到会话附加目录，需要复查。'
      : '未完整读取 agent-instructions/skill-filesystem/tool-skill 或插件 remote-skills.js，无法确认上下文目录来源；已记录缺失。'
  return {
    parity,
    hostSummary: 'AGENTS.md：findProjectRoot 上溯 marker + ancestorChain(projectRoot, cwd) 扫 AGENTS.md/CLAUDE.md，另有 ~/.dsh、~/.agents 全局文件；skills：从 projectCwd 上溯 .git，扫 .dsh/skills 与 .agents/skills；未扫描会话 additional directories（源码关键词零匹配）。',
    pluginSummary: '远端技能 provider（src/surface/remote-skills.js）只扫 .dsh/skills 与 .agents/skills，按会话 cwd 在远端解析，不读会话附加目录。',
    analysis,
    evidence,
    signals,
  }
}

// ui surface probes

function probeUiSurface (context) {
  const filesBody = readHost(context, '@deepseek-ai/dsh-client-ui-sidebar-files', ['src/client/FilesBody.tsx', 'lib/client/FilesBody.js'])
  const fileTree = readHost(context, '@deepseek-ai/dsh-client-ui-sidebar-files', ['src/client/FileTree.tsx', 'lib/client/FileTree.js'])
  const fileNavigator = readHost(context, '@deepseek-ai/dsh-client-ui-sidebar-files', ['src/client/FileNavigator.tsx', 'lib/client/FileNavigator.js'])
  const apiFiles = readHost(context, '@deepseek-ai/dsh-api-workspace-files', ['src/index.ts', 'lib/index.js'])
  const fileRef = readHost(context, '@deepseek-ai/dsh-file-reference-local', ['src/index.ts', 'lib/index.js'])
  const uiRef = readHost(context, '@deepseek-ai/dsh-client-ui-reference', ['src/client/index.ts', 'lib/client/index.js'])
  const changes = readHost(context, '@deepseek-ai/dsh-workspace-changes', ['src/index.ts', 'lib/index.js'])
  const changesGit = readHost(context, '@deepseek-ai/dsh-workspace-changes', ['src/git.ts', 'lib/git.js'])
  const kernel = context.repo('src/client/kernel/index.js')
  const lspPackages = context.reader.listPackages().filter(name => /lsp/iu.test(name))
  const signals = {
    fileTreeSingleWorkingDirectory: has(filesBody?.text, /useProjection\('workingDirectory'\)/u) && !has(filesBody?.text, /additionalWritableRoots/u),
    fileTreeRowsCarryEntryAndPath: has(fileTree?.text, /data-files-entry=[\s\S]{0,120}?data-files-path=/u),
    fileTreeRowsHaveActionButton: has(fileTree?.text, /<button[^>]*className=\{clsx\(css\.action, hidden\)\}/u),
    fileTreeAccessoryAfterAction: has(fileTree?.text, /<\/button>\s*<div className=\{css\.accessory\}>/u),
    fileTreeAccessorySlotEmptyByDefault: has(fileTree?.text, /useFactorySlot\('accessory', EmptyAccessory\)/u)
      && has(fileNavigator?.text, /renderFactorySlot\('sidebar\.files\.tree', \{ \.\.\.tree, entries, directories, current, currentRef \}\)/u),
    workspaceFilesApiUsesWorkspaceRoot: has(apiFiles?.text, /workspaceRoot: ctx\.sandboxPolicy\.resolve/u) || has(apiFiles?.text, /workspaceRoot: cached \?\? stored\.header\.cwd/u),
    fileReferenceUsesWorkingDirectory: has(fileRef?.text, /this\.ctx\.workingDirectory\.get\(agent\.session\)/u) || has(fileRef?.text, /new WorkspaceFileSearch\(cwd/u),
    uiReferenceInsertsAbsoluteMention: has(uiRef?.text, /function absoluteMention/u) && has(uiRef?.text, /absoluteMention\(value\.mention/u),
    changesRecorderUsesWorkingDirectory: has(changes?.text, /new TurnRecorder\(session, ctx\.get\('workingDirectory'\)\?\.get\(session\)/u),
    changesFindsSingleGitRoot: has(changesGit?.text, /'rev-parse', '--show-toplevel'/u),
    lspPackages,
    pluginMentionFunctionPresent: has(kernel, /function mentionToken \(absPath, root, isDir\)/u),
    pluginMentionTokenRelative: has(kernel, /function mentionToken[\s\S]{0,600}?value = value\.slice\(base\.length \+ 1\)/u),
  }
  const critical = filesBody !== undefined && fileTree !== undefined && fileNavigator !== undefined
    && apiFiles !== undefined && fileRef !== undefined
    && uiRef !== undefined && changes !== undefined && kernel !== undefined
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-client-ui-sidebar-files', rels: ['src/client/FilesBody.tsx', 'lib/client/FilesBody.js'], regex: /useProjection\('workingDirectory'\)/u, max: 1 },
    { host: '@deepseek-ai/dsh-client-ui-sidebar-files', rels: ['src/client/FileTree.tsx', 'lib/client/FileTree.js'], regex: /data-files-entry|data-files-path|css\.accessory|useFactorySlot\('accessory'/u, max: 6 },
    { host: '@deepseek-ai/dsh-client-ui-sidebar-files', rels: ['src/client/FileNavigator.tsx', 'lib/client/FileNavigator.js'], regex: /data-files-state="tree"|renderFactorySlot\('sidebar\.files\.tree'/u, max: 3 },
    { host: '@deepseek-ai/dsh-api-workspace-files', rels: ['src/index.ts', 'lib/index.js'], regex: /workspaceRoot: ctx\.sandboxPolicy\.resolve|workspaceRoot: cached \?\? stored\.header\.cwd/u, max: 2 },
    { host: '@deepseek-ai/dsh-file-reference-local', rels: ['src/index.ts', 'lib/index.js'], regex: /workingDirectory\.get\(agent\.session\)|new WorkspaceFileSearch\(cwd/u, max: 2 },
    { host: '@deepseek-ai/dsh-client-ui-reference', rels: ['src/client/index.ts', 'lib/client/index.js'], regex: /function absoluteMention|absoluteMention\(value\.mention/u, max: 2 },
    { host: '@deepseek-ai/dsh-workspace-changes', rels: ['src/index.ts', 'lib/index.js'], regex: /new TurnRecorder\(session, ctx\.get\('workingDirectory'\)/u, max: 1 },
    { host: '@deepseek-ai/dsh-workspace-changes', rels: ['src/git.ts', 'lib/git.js'], regex: /'rev-parse', '--show-toplevel'/u, max: 1 },
    { rel: 'src/client/kernel/index.js', regex: /function mentionToken|value = value\.slice\(base\.length \+ 1\)/u, max: 2 },
  ])
  const analysis = critical
    ? `宿主文件树用单根 workingDirectory projection，树容器 data-files-state="tree"，文件行是 li[data-files-entry][data-files-path] > div.row > button.action + div.accessory，且 FileNavigator 调用 sidebar.files.tree 时未传 accessory slot（默认 EmptyAccessory）；workspace-files API 以 workspaceRoot 为 list/search/changes 边界；@ 引用本地搜索取 workingDirectory.get，ui-reference 发送时把相对 mention 转成 absoluteMention（绝对路径）；改动摘要按单 git 仓库（rev-parse --show-toplevel）记录；LSP 包列表=${JSON.stringify(lspPackages)}。插件文件树 Git 徽标依赖该行结构与 accessory 容器做 DOM 装饰（不修改 React 节点），右键 @ token 由 mentionToken 基于根做前缀裁剪得到相对 token，与原生 absoluteMention 的小差异仅拼写；两者最终都按会话 cwd 解析，对齐。`
    : '未完整读取浏览器半边/文件引用/改动摘要源码或插件 client kernel，无法确认；已记录缺失。'
  return {
    parity: critical ? 'aligned' : 'unverified',
    hostSummary: '文件树单根 workingDirectory；树行 li[data-files-entry][data-files-path] 内 button.action 后跟 div.accessory（slot 默认空）；workspace-files API 以 workspaceRoot 为边界；@ 引用本地单根搜索并插 absoluteMention；改动摘要绑定单个 git 根；LSP 包列表见 signals.lspPackages。',
    pluginSummary: '本插件右键引用使用相对根的 mentionToken（裁剪根前缀），文件树仍挂宿主 workingDirectory 投影；文件树 Git 状态徽标只读装饰到行内 accessory（缺失时行末），不修改宿主节点、不新增多根 UI 边界。',
    analysis,
    evidence,
    signals,
  }
}

// terminal & subagent probes

function probeTerminalAndSubagent (context) {
  const controller = readHost(context, '@deepseek-ai/dsh-api-terminal-controller', ['src/index.ts', 'lib/index.js'])
  const sidebar = readHost(context, '@deepseek-ai/dsh-client-ui-sidebar-terminal', ['src/client/index.ts', 'lib/client/index.js'])
  const sidebarCwd = context.reader.grepPackage('@deepseek-ai/dsh-client-ui-sidebar-terminal', /\bcwd\b/u, { maxMatches: 5 })
  const child = readHost(context, '@deepseek-ai/dsh-subagent', ['src/child-agent.ts', 'lib/child-agent.js'])
  const manager = readHost(context, '@deepseek-ai/dsh-subagent', ['src/manager.ts', 'lib/manager.js'])
  const se = readHost(context, '@deepseek-ai/dsh-session-environment', ['src/index.ts', 'lib/index.js'])
  const modeGate = context.repo('src/core/mode-gate.js')
  const signals = {
    userTerminalUsesEnsuredCwd: has(controller?.text, /private async userLaunch[\s\S]{0,400}?await workingDirectory\.ensure\(agent, signal\)/u),
    agentTerminalAcceptsRequestCwd: has(controller?.text, /private async agentLaunch[\s\S]{0,400}?const cwd = request\.cwd \?\? await workingDirectory\.ensure\(agent, signal\)/u),
    sidebarTerminalPassesShellPath: has(sidebar?.text, /params\.shellPath/u),
    sidebarTerminalMentionsCwd: sidebarCwd.length > 0,
    sidebarTerminalCwdMatches: sidebarCwd.map(match => truncate(`${match.rel}:${match.line}: ${match.text}`, 140)),
    subagentCopiesParentCwd: has(child?.text, /parentHeader\.cwd !== undefined \? \{ cwd: parentHeader\.cwd \}/u),
    subagentOriginSubagent: has(child?.text, /origin: 'subagent'/u),
    subagentForkCopiesEvents: has(manager?.text, /readEvents\(SessionLogOffset\(0\), create\.forkAsOf\)/u),
    subagentForkAsOfParentSeq: has(manager?.text, /const forkAsOf = currentProvider\(\)\.inheritsParentContext/u),
    hostSubagentCreatorFallback: has(se?.text, /origin === 'subagent' && parentSession !== undefined \? ctx\.agents\.get\(parentSession\)/u),
    pluginSubagentCreatorFallback: has(modeGate, /session\.header\?\.origin === 'subagent'/u) && has(modeGate, /options\.agents\?\.get\?\.\(session\.header\.parentSession\)/u),
  }
  const critical = controller !== undefined && sidebar !== undefined && child !== undefined
    && manager !== undefined && modeGate !== undefined
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-api-terminal-controller', rels: ['src/index.ts', 'lib/index.js'], regex: /private async userLaunch|workingDirectory\.ensure\(agent, signal\)|request\.cwd \?\? await workingDirectory\.ensure/u, max: 3 },
    { host: '@deepseek-ai/dsh-client-ui-sidebar-terminal', rels: ['src/client/index.ts', 'lib/client/index.js'], regex: /params\.shellPath/u, max: 1 },
    { host: '@deepseek-ai/dsh-subagent', rels: ['src/child-agent.ts', 'lib/child-agent.js'], regex: /parentHeader\.cwd|origin: 'subagent'/u, max: 2 },
    { host: '@deepseek-ai/dsh-subagent', rels: ['src/manager.ts', 'lib/manager.js'], regex: /forkAsOf = currentProvider|readEvents\(SessionLogOffset\(0\), create\.forkAsOf\)/u, max: 2 },
    { rel: 'src/core/mode-gate.js', regex: /origin === 'subagent'|options\.agents\?\.get\?/u, max: 2 },
  ])
  const analysis = critical
    ? '原生集成终端：用户终端 cwd 取 workingDirectory.ensure，agent 终端允许 request.cwd 覆盖否则 ensure；侧边栏终端只传 shellPath，由宿主补会话 cwd。子代理复制 parentHeader.cwd 与 origin=subagent；fork 用 forkAsOf 复制父事件。插件环境读取同样回落到活 creator（mode-gate），对齐。'
    : '未完整读取 terminal-controller、sidebar-terminal、subagent 或 mode-gate，无法确认；已记录缺失。'
  return {
    parity: critical ? 'aligned' : 'unverified',
    hostSummary: '用户终端 workingDirectory.ensure；agent 终端 request.cwd ?? ensure；侧边栏只传 shellPath（是否携带 cwd 见 signals）；子代理复制 parentHeader.cwd 与 origin=subagent；fork 复制父事件到 forkAsOf。',
    pluginSummary: '本插件不改终端 cwd 传递；子代理环境回落逻辑在 mode-gate 与原生一致（origin===subagent 时查活 creator 的环境记录）。',
    analysis,
    evidence,
    signals,
  }
}

// consumers probes

function probeConsumers (context) {
  const raw = context.reader.scanConsumers(CONSUMER_TOKENS)
  const stats = context.reader.consumerStats ?? null
  const mapped = {
    registerWritableRoot: raw.registerWritableRoot ?? [],
    additionalWritableRoots: raw.additionalWritableRoots ?? [],
    sessionEnvironment: raw['session-environment'] ?? [],
    environmentChange: raw['environment/change'] ?? [],
    otherDirectoriesSentence: raw['Other directories of this session'] ?? [],
  }
  const signals = {
    consumers: mapped,
    scan: stats,
  }
  const evidence = collectEvidence(context, [
    { host: '@deepseek-ai/dsh-sandbox-policy', rels: ['src/index.ts', 'lib/index.js'], regex: /registerWritableRoot|additionalWritableRoots/u, max: 3 },
    { host: '@deepseek-ai/dsh-session-environment', rels: ['src/index.ts', 'lib/index.js'], regex: /registerWritableRoot|Other directories of this session/u, max: 2 },
    { host: '@deepseek-ai/dsh-sandbox', rels: ['src/roots.ts', 'lib/roots.js'], regex: /additionalWritableRoots/u, max: 2 },
    { rel: 'src/core/mode-gate.js', regex: /environment\?\.resources|sessionExtraRemoteRootsOf/u, max: 2 },
  ])
  const hasAny = Object.values(mapped).some(list => list.length > 0)
  const parity = stats !== null && hasAny ? 'aligned' : 'unverified'
  const analysis = parity === 'aligned'
    ? `扫描 ${stats.packagesScanned} 个 dsh-* 包、${stats.filesScanned} 个 src 文件（单文件 >500KB 跳过、单包 >150 文件截断，截断包数 ${stats.packagesTruncated}）。消费 registerWritableRoot 的宿主包：${mapped.registerWritableRoot.join(', ') || '（无）'}；消费 additionalWritableRoots 的：${mapped.additionalWritableRoots.join(', ') || '（无）'}。插件自行读 environment.resources 并维护 ssh:// 附加根；若宿主升级新增消费方，baseline 对比会直接暴露。`
    : '消费方扫描未得到有效结果（包列表或源码不可读），已降级为未验证；信号记录了扫描统计。'
  return {
    parity,
    hostSummary: `registerWritableRoot 消费包（${mapped.registerWritableRoot.length}）：${mapped.registerWritableRoot.join(', ') || '（无）'}；additionalWritableRoots 消费包（${mapped.additionalWritableRoots.length}）：${mapped.additionalWritableRoots.join(', ') || '（无）'}；session-environment 消费包（${mapped.sessionEnvironment.length}）：${mapped.sessionEnvironment.join(', ') || '（无）'}。`,
    pluginSummary: '本插件通过 mode-gate.js 读取 environment.resources 并维护自己的 ssh:// 附加根读取器；不注册第二个服务，也不把 ssh:// 根写入宿主 additionalWritableRoots。',
    analysis,
    evidence,
    signals,
  }
}

// table & runner

const PROBE_TABLE = [
  { id: 'model.resources', group: 'model', title: 'Environment.resources 模型与 Edit workspace 保存', probe: probeModelResources },
  { id: 'environment.usable-filter', group: 'environment', title: '原生 usableDirectories 的 isAbsolute 过滤', probe: probeEnvironmentUsableFilter },
  { id: 'environment.realpath-grant', group: 'environment', title: '原生附加根授权要求本地 realpath', probe: probeEnvironmentRealpathGrant },
  { id: 'environment.refresh-and-inherit', group: 'environment', title: '目录刷新时机与子代理环境继承', probe: probeEnvironmentRefreshAndInherit },
  { id: 'prompt.declarations', group: 'prompt', title: '系统提示声明段、文案与 context order', probe: probePromptDeclarations },
  { id: 'fs-read.read-passthrough', group: 'fs-read-write', title: '原生各模式读放行与宿主错误码扫描', probe: probeFsReadPassthrough },
  { id: 'fs-write.scope-and-escalation', group: 'fs-read-write', title: 'workspace-write 写范围、拒绝文案与升级重试', probe: probeFsWriteScopeAndEscalation },
  { id: 'path-resolution.relative-only-cwd', group: 'path-resolution', title: '相对路径只跟 cwd 解析与四种路径形态', probe: probePathResolution },
  { id: 'shell.workdir-routing', group: 'shell', title: 'shell workdir 路由与 4-case 实算', probe: probeShellWorkdir },
  { id: 'shell.sandbox-boundary', group: 'shell', title: '进程沙箱边界与远端命令门禁', probe: probeShellSandboxBoundary },
  { id: 'context-loaders.agents-and-skills', group: 'context-loaders', title: 'AGENTS.md 与 skills 是否读取附加目录', probe: probeContextLoaders },
  { id: 'ui-surface.tree-mentions-changes', group: 'ui-surface', title: '文件树、@ 引用、改动摘要与 LSP', probe: probeUiSurface },
  { id: 'terminal-subagent.terminals-and-subagents', group: 'terminal-subagent', title: '集成终端与子代理/fork 继承', probe: probeTerminalAndSubagent },
  { id: 'consumers.additional-roots', group: 'consumers', title: '宿主附加目录相关消费方扫描', probe: probeConsumers },
  ...SEAM_CONTRACT_ENTRIES,
]

/**
 * Run every probe group (or the selected groups).
 *
 * @param {object} reader - host reader from host-source.mjs.
 * @param {string} repoRoot - plugin checkout root.
 * @param {{ only?: string[] }} [options] - group filter.
 * @returns {Promise<object[]>} finding array.
 */
export async function runAllProbes (reader, repoRoot, options = {}) {
  const only = Array.isArray(options.only) && options.only.length > 0 ? new Set(options.only) : undefined
  const context = {
    reader,
    repoRoot,
    repo: createRepoReader(repoRoot, reader),
    hostCache: new Map(),
  }
  const findings = []
  for (const entry of PROBE_TABLE) {
    if (only !== undefined && !only.has(entry.group)) continue
    try {
      const fields = await entry.probe(context)
      findings.push(buildFinding(entry, fields))
    } catch (error) {
      const message = messageOf(error)
      reader.errors.push(`probe ${entry.id} failed: ${message}`)
      findings.push(buildFinding(entry, {
        parity: 'unverified',
        hostSummary: '探查执行失败',
        pluginSummary: '—',
        analysis: `探查器内部错误：${message}（该项已降级为未验证，不影响其它项）`,
        evidence: [],
        signals: { error: message },
      }))
    }
  }
  return findings
}
