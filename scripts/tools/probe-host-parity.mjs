#!/usr/bin/env node
/**
 * Read-only host/plugin parity probe CLI.
 *
 * Resolves the installed host (optionally inside an `.asar` archive), re-runs
 * itself under the host's Electron binary in Node mode when needed, runs the
 * pure probes and renders a Chinese Markdown/JSON report.
 *
 * @module scripts/tools/probe-host-parity
 */

import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHostReader, findElectronExecutable, needsElectronReexec } from './host-parity/host-source.mjs'
import { KEY_PACKAGES, PROBE_GROUPS, runAllProbes } from './host-parity/probes.mjs'
import { diffBaseline, renderJson, renderMarkdown } from './host-parity/report.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..', '..')
const CHILD_ENV = 'DSH_PARITY_PROBE_CHILD'

const HELP = `用法：node scripts/tools/probe-host-parity.mjs [选项]

只读探查运行版/指定版 DSH 宿主源码，并与本插件的真实纯函数行为逐项对照。

选项：
  --host <path>              宿主位置：安装根、app.asar、app.asar/dsh、node_modules 或 @deepseek-ai
                             （也可用环境变量 DSH_HOST_ROOT 或 DSH_INSTALL_DIR）
  --electron <path>          指定用于读取 asar 的 Electron 可执行文件
  --json                     以 JSON 输出报告
  --out <file>               把报告写入文件（stdout 打印「已写入 <path>」）
  --write-baseline <file>    把本次 parity 与 signals 快照写成 baseline JSON
  --baseline <file>          与已保存的 baseline 对比漂移
  --fail-on-drift            发现漂移时以 exit 1 退出
  --only <g1,g2>             只跑指定探查分组（逗号分隔）
                             （含 seam-contracts：9 个接缝各一项，核对 HOST_SHAPES 的宿主源码形状）
  --help                     显示本帮助

示例（把 <安装根> 换成实际安装目录）：
  node scripts/tools/probe-host-parity.mjs --host "<安装根>\\resources\\app.asar\\dsh" --out temp/parity.md
  node scripts/tools/probe-host-parity.mjs --host "<安装根>" --electron "<安装根>\\DeepSeek Harness.exe" --only shell,prompt --json
  node scripts/tools/probe-host-parity.mjs --host "<安装根>\\resources\\app.asar\\dsh" --write-baseline temp/parity-base.json
  node scripts/tools/probe-host-parity.mjs --host "<安装根>\\resources\\app.asar\\dsh" --baseline temp/parity-base.json --fail-on-drift
  node scripts/tools/probe-host-parity.mjs --host "<安装根>\\resources\\app.asar\\dsh" --electron "<安装根>\\DeepSeek Harness.exe" --only seam-contracts --json
  node scripts/tools/probe-host-parity.mjs --host "<安装根>\\resources\\app.asar\\dsh" --electron "<安装根>\\DeepSeek Harness.exe" --only seam-contracts --baseline temp/seam-base.json --fail-on-drift

说明：普通 Node 无法读取 app.asar 内部文件，脚本会自动寻找同安装目录的 Electron，
并以 ELECTRON_RUN_AS_NODE=1 重启自身读取宿主源码；找不到时请传 --electron。`

const GROUP_IDS = PROBE_GROUPS.map(group => group.id)

/** Parse CLI arguments into a plain options object. */
function parseArgs (argv) {
  const args = { only: [], flags: new Set() }
  const valueOptions = new Set(['host', 'electron', 'out', 'write-baseline', 'baseline', 'only'])
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) throw new Error(`无法识别的参数：${token}`)
    const [key, inlineValue] = token.slice(2).split('=', 2)
    if (key === 'json' || key === 'fail-on-drift' || key === 'help') {
      args.flags.add(key)
      continue
    }
    if (!valueOptions.has(key)) throw new Error(`未知选项：--${key}`)
    const value = inlineValue ?? argv[index + 1]
    if (inlineValue === undefined) index += 1
    if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`选项 --${key} 缺少参数`)
    if (key === 'only') args.only = value.split(',').map(part => part.trim()).filter(Boolean)
    else args[key] = value
  }
  if (args.only.some(id => !GROUP_IDS.includes(id))) {
    throw new Error(`未知探查分组：${args.only.filter(id => !GROUP_IDS.includes(id)).join(', ')}（可选：${GROUP_IDS.join(', ')}）`)
  }
  return args
}

/** Candidate host anchors tried when --host and env are absent. */
function autoHostCandidates () {
  const roots = []
  const add = (value) => {
    if (typeof value === 'string' && value !== '' && !roots.includes(value)) roots.push(value)
  }
  add(path.dirname(process.execPath))
  add(process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'DSH'))
  add(process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'DeepSeek Harness'))
  add(process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'DSH'))
  add(process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'DSH'))
  add(process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness'))
  add(process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'DSH'))
  const candidates = []
  for (const root of roots) {
    candidates.push(path.join(root, 'resources', 'app.asar', 'dsh'))
    candidates.push(root)
    candidates.push(path.join(root, 'dsh'))
  }
  return candidates
}

/** Resolve a reader, printing which anchor failed or falling back to auto-detection. */
function resolveReader (args) {
  const explicit = args.host ?? process.env.DSH_HOST_ROOT ?? process.env.DSH_INSTALL_DIR
  if (explicit !== undefined && explicit !== '') {
    return { reader: createHostReader(explicit), hint: explicit }
  }
  const failures = []
  for (const candidate of autoHostCandidates()) {
    try {
      return { reader: createHostReader(candidate), hint: candidate }
    } catch (error) {
      failures.push(`${candidate}：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  throw new Error(`未找到宿主目录，请用 --host 指定。已尝试：${failures.join('；')}`)
}

/** Re-execute this script under the host's Electron runtime to gain asar support. */
function reexecUnderElectron (reader, hint, args) {
  const electron = findElectronExecutable(hint, args.electron)
  if (electron === undefined) {
    console.error(`宿主源码位于 ${reader.dshDir}，普通 Node 无法读取 app.asar；未找到 Electron 可执行文件，请用 --electron 指定。`)
    return 2
  }
  const child = spawnSync(electron, [SCRIPT_PATH, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', [CHILD_ENV]: '1' },
  })
  if (child.error !== undefined) {
    console.error(`启动 Electron 失败（${electron}）：${child.error.message}`)
    return 2
  }
  return child.status ?? 1
}

/** Write UTF-8 text, creating parent directories. */
function writeText (filePath, text) {
  const resolved = path.resolve(filePath)
  mkdirSync(path.dirname(resolved), { recursive: true })
  writeFileSync(resolved, text, 'utf8')
  return resolved
}

/** Count findings per parity for report metadata. */
function countParity (findings) {
  const summary = { aligned: 0, diverged: 0, intentional: 0, unverified: 0 }
  for (const finding of findings) {
    const key = Object.prototype.hasOwnProperty.call(summary, finding.parity) ? finding.parity : 'unverified'
    summary[key] += 1
  }
  return summary
}

/** Build the baseline JSON snapshot from a result. */
function makeBaseline (result, hostAnchor) {
  const findings = {}
  for (const finding of result.findings) findings[finding.id] = { parity: finding.parity, signals: finding.signals }
  return {
    formatVersion: 1,
    createdAt: result.generatedAt,
    hostAnchor,
    packageVersions: result.host.packageVersions,
    findings,
  }
}

/** Read and parse a baseline file, reporting a clear Chinese error. */
function loadBaseline (filePath) {
  const resolved = path.resolve(filePath)
  let text
  try {
    text = readFileSync(resolved, 'utf8')
  } catch (error) {
    throw new Error(`读取基线失败（${resolved}）：${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`解析基线 JSON 失败（${resolved}）：${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Run probes and assemble the result object. */
async function buildResult (reader, args) {
  const only = args.only.length > 0 ? args.only : undefined
  const groups = only === undefined
    ? PROBE_GROUPS
    : PROBE_GROUPS.filter(group => only.includes(group.id))
  const findings = await runAllProbes(reader, REPO_ROOT, { only })
  const packageVersions = {}
  for (const fullName of KEY_PACKAGES) packageVersions[fullName] = reader.packageVersion(fullName)
  const result = {
    generatedAt: new Date().toISOString(),
    host: {
      anchor: reader.anchor,
      dshDir: reader.dshDir,
      packagesRoot: reader.packagesRoot,
      isAsar: reader.isAsar,
      packageVersions,
    },
    groups,
    findings,
    summary: countParity(findings),
    diagnostics: reader.errors,
  }
  if (args.baseline !== undefined) {
    const baseline = loadBaseline(args.baseline)
    result.baseline = { path: path.resolve(args.baseline), ...diffBaseline(baseline, result) }
  }
  return result
}

/** Emit report/baseline files and stdout text; returns exit code. */
function emit (result, reader, args) {
  if (args['write-baseline'] !== undefined) {
    const written = writeText(args['write-baseline'], `${JSON.stringify(makeBaseline(result, reader.anchor), null, 2)}\n`)
    if (!args.flags.has('json')) console.log(`已写入基线 ${written}`)
  }
  const report = args.flags.has('json') ? renderJson(result) : renderMarkdown(result)
  if (args.out !== undefined) {
    const written = writeText(args.out, `${report}\n`)
    console.log(`已写入 ${written}`)
  } else {
    console.log(report)
  }
  if (args.flags.has('fail-on-drift') && result.baseline?.hasDrift === true) return 1
  return 0
}

/** CLI entry point. */
async function main () {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    console.error('用 --help 查看用法。')
    return 2
  }
  if (args.flags.has('help')) {
    console.log(HELP)
    return 0
  }
  let resolved
  try {
    resolved = resolveReader(args)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  const { reader, hint } = resolved
  const alreadyChild = process.env[CHILD_ENV] === '1' || process.versions.electron !== undefined
  if (!alreadyChild && needsElectronReexec(reader.dshDir)) return reexecUnderElectron(reader, hint, args)
  let result
  try {
    result = await buildResult(reader, args)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  return emit(result, reader, args)
}

const exitCode = await main()
process.exit(exitCode)
