/**
 * Report rendering and baseline drift comparison for the parity probe.
 *
 * @module scripts/tools/host-parity/report
 */

const PARITY_META = {
  aligned: { emoji: '✅', label: '一致' },
  diverged: { emoji: '⚠️', label: '差异' },
  intentional: { emoji: '🧭', label: '有意差异' },
  unverified: { emoji: '❓', label: '未验证' },
}

const PARITY_ORDER = ['aligned', 'diverged', 'intentional', 'unverified']

/** True for a non-null, non-array object. */
function isPlainObject (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Stable serialization used only for equality comparison. */
function stableStringify (value) {
  if (value === undefined) return 'undefined'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

/** Compact JSON shorthand for old/new drift values. */
function briefValue (value) {
  if (value === undefined) return '（缺失）'
  const text = JSON.stringify(value)
  if (text === undefined) return String(value)
  return text.length > 240 ? `${text.slice(0, 239)}…` : text
}

/** Normalize the current side of a diff to a finding id map. */
function findingsMap (current) {
  const source = current?.findings ?? current
  if (Array.isArray(source)) {
    const map = {}
    for (const finding of source) {
      if (finding !== null && typeof finding === 'object' && typeof finding.id === 'string') {
        map[finding.id] = finding
      }
    }
    return map
  }
  return isPlainObject(source) ? source : {}
}

/** Recursively compare two signal trees, recording leaf paths. */
function diffSignalTree (id, pathName, oldValue, newValue, out) {
  if (isPlainObject(oldValue) && isPlainObject(newValue)) {
    const keys = [...new Set([...Object.keys(oldValue), ...Object.keys(newValue)])].sort()
    for (const key of keys) {
      const childPath = pathName === '' ? key : `${pathName}.${key}`
      diffSignalTree(id, childPath, oldValue[key], newValue[key], out)
    }
    return
  }
  if (stableStringify(oldValue) === stableStringify(newValue)) return
  out.push({
    id,
    path: pathName === '' ? '(root)' : pathName,
    old: briefValue(oldValue),
    new: briefValue(newValue),
  })
}

/** Compare one finding's signals. */
function diffSignals (id, oldSignals, newSignals, out) {
  if (!isPlainObject(oldSignals) && !isPlainObject(newSignals)) {
    if (stableStringify(oldSignals) !== stableStringify(newSignals)) {
      out.push({ id, path: '(signals)', old: briefValue(oldSignals), new: briefValue(newSignals) })
    }
    return
  }
  diffSignalTree(id, '', isPlainObject(oldSignals) ? oldSignals : {}, isPlainObject(newSignals) ? newSignals : {}, out)
}

/**
 * Compare a saved baseline with the current probe result.
 *
 * @param {object} baseline - `{ findings: { [id]: { parity, signals } } }`.
 * @param {object} current - result with a `findings` array (or finding map).
 * @returns {object} drift summary.
 */
export function diffBaseline (baseline, current) {
  const baseFindings = isPlainObject(baseline?.findings) ? baseline.findings : {}
  const curFindings = findingsMap(current)
  const addedFindings = Object.keys(curFindings).filter(id => !(id in baseFindings)).sort()
  const removedFindings = Object.keys(baseFindings).filter(id => !(id in curFindings)).sort()
  const changedParity = []
  const changedSignals = []
  for (const id of Object.keys(baseFindings).filter(key => key in curFindings).sort()) {
    const before = baseFindings[id] ?? {}
    const after = curFindings[id] ?? {}
    if (before.parity !== after.parity) {
      changedParity.push({ id, old: before.parity ?? null, new: after.parity ?? null })
    }
    diffSignals(id, before.signals, after.signals, changedSignals)
  }
  const hasDrift = addedFindings.length > 0 || removedFindings.length > 0
    || changedParity.length > 0 || changedSignals.length > 0
  return { hasDrift, addedFindings, removedFindings, changedParity, changedSignals }
}

/** Count findings per parity. */
function countParity (findings) {
  const summary = { aligned: 0, diverged: 0, intentional: 0, unverified: 0 }
  for (const finding of findings) {
    const key = Object.prototype.hasOwnProperty.call(summary, finding.parity) ? finding.parity : 'unverified'
    summary[key] += 1
  }
  return summary
}

/** Human block for package versions. */
function packageVersionText (versions) {
  if (!isPlainObject(versions)) return '（未读取到）'
  const entries = Object.entries(versions).filter(([, version]) => typeof version === 'string' && version !== '')
  if (entries.length === 0) return '（未读取到）'
  const shown = entries.slice(0, 8).map(([name, version]) => `${name}@${version}`)
  return entries.length > shown.length ? `${shown.join('、')} 等 ${entries.length} 个` : shown.join('、')
}

/** Baseline drift section lines. */
function baselineLines (baseline) {
  if (!isPlainObject(baseline)) return []
  const lines = ['## 与基线的漂移对比', '', `- 基线文件：${baseline.path ?? '（未知）'}`, '']
  if (baseline.hasDrift !== true) {
    lines.push('未发现与基线的差异')
    lines.push('')
    return lines
  }
  if (Array.isArray(baseline.addedFindings) && baseline.addedFindings.length > 0) {
    lines.push(`- 新增 finding：${baseline.addedFindings.join('、')}`)
  }
  if (Array.isArray(baseline.removedFindings) && baseline.removedFindings.length > 0) {
    lines.push(`- 消失 finding：${baseline.removedFindings.join('、')}`)
  }
  if (Array.isArray(baseline.changedParity) && baseline.changedParity.length > 0) {
    lines.push('- parity 变化：')
    for (const change of baseline.changedParity) {
      lines.push(`  - ${change.id}：${change.old ?? '（缺失）'} → ${change.new ?? '（缺失）'}`)
    }
  }
  if (Array.isArray(baseline.changedSignals) && baseline.changedSignals.length > 0) {
    lines.push('- signal 变化：')
    for (const change of baseline.changedSignals) {
      lines.push(`  - ${change.id} · ${change.path}：${change.old} → ${change.new}`)
    }
  }
  lines.push('')
  return lines
}

/** Normalize group descriptors to `{id, title}`. */
function groupList (result) {
  const groups = Array.isArray(result.groups) ? result.groups : []
  if (groups.length > 0) {
    return groups.map(group => (typeof group === 'string' ? { id: group, title: group } : group))
  }
  const seen = new Set()
  const derived = []
  for (const finding of result.findings ?? []) {
    if (seen.has(finding.group)) continue
    seen.add(finding.group)
    derived.push({ id: finding.group, title: finding.group })
  }
  return derived
}

/** Markdown lines for one finding. */
function findingLines (finding) {
  const meta = PARITY_META[finding.parity] ?? PARITY_META.unverified
  const lines = [
    `### ${meta.emoji} ${finding.title} (${finding.id})`,
    '',
    `- **原生**：${finding.hostSummary}`,
    `- **本插件**：${finding.pluginSummary}`,
    `- **对照结论**：${finding.analysis}`,
  ]
  const evidence = Array.isArray(finding.evidence) ? finding.evidence : []
  if (evidence.length === 0) {
    lines.push('- **证据**：未匹配到可引用的源码行')
  } else {
    lines.push('- **证据**：')
    for (const line of evidence) lines.push(`  - ${line}`)
  }
  lines.push('')
  return lines
}

/**
 * Render the full Chinese Markdown report.
 *
 * @param {object} result - probe result.
 * @returns {string} Markdown text.
 */
export function renderMarkdown (result) {
  const findings = Array.isArray(result.findings) ? result.findings : []
  const summary = isPlainObject(result.summary) ? result.summary : countParity(findings)
  const groups = groupList(result)
  const lines = [
    '# 宿主与插件一致性探查报告',
    '',
    `- 宿主目录：${result.host?.dshDir ?? '（未知）'}（asar：${result.host?.isAsar === true ? '是' : '否'}）`,
    `- 宿主包根：${result.host?.packagesRoot ?? '（未知）'}`,
    `- 宿主包版本：${packageVersionText(result.host?.packageVersions)}`,
    `- 生成时间：${result.generatedAt ?? '（未知）'}`,
    `- 探查分组：${groups.map(group => `${group.title}（${group.id}）`).join('、') || '（无）'}`,
    `- 结论计数：${PARITY_ORDER.map(key => `${PARITY_META[key].label} ${summary[key] ?? 0}`).join(' · ')}`,
    '',
  ]
  if (isPlainObject(result.baseline)) {
    lines.push(...baselineLines(result.baseline))
  }
  for (const group of groups) {
    lines.push(`## ${group.title}（${group.id}）`, '')
    const inGroup = findings.filter(finding => finding.group === group.id)
    if (inGroup.length === 0) {
      lines.push('本组没有 finding。', '')
      continue
    }
    for (const finding of inGroup) lines.push(...findingLines(finding))
  }
  const diagnostics = Array.isArray(result.diagnostics) ? result.diagnostics : []
  if (diagnostics.length > 0) {
    lines.push('## 探查降级记录', '')
    for (const entry of diagnostics.slice(0, 10)) lines.push(`- ${entry}`)
    if (diagnostics.length > 10) lines.push(`- 其余 ${diagnostics.length - 10} 条已省略`)
    lines.push('')
  }
  return lines.join('\n').replace(/\n{3,}/gu, '\n\n')
}

/**
 * Render the result as pretty JSON.
 * @param {object} result - probe result.
 * @returns {string} JSON text.
 */
export function renderJson (result) {
  return JSON.stringify(result, null, 2)
}
