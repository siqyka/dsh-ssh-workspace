#!/usr/bin/env node
/**
 * Regenerate the contributor avatar wall in the root READMEs from the GitHub
 * contributors API.
 *
 * Run by `.github/workflows/contributors.yml` on every push to main, daily, or
 * on demand; it only commits when the rendered list actually changed. The
 * section lives between `<!-- CONTRIBUTORS:START -->` and
 * `<!-- CONTRIBUTORS:END -->` in both README.md and README.en.md.
 *
 * Usage: node scripts/tools/update-contributors.mjs
 * Env:   GITHUB_REPOSITORY (optional; defaults to this repository)
 *        GITHUB_TOKEN      (optional; avoids anonymous rate limits)
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const repo = process.env.GITHUB_REPOSITORY || 'siqyka/dsh-ssh-workspace'
const token = process.env.GITHUB_TOKEN || ''

const FILES = [
  { rel: 'README.md', viewAllLabel: '查看全部贡献者' },
  { rel: 'README.en.md', viewAllLabel: 'View all contributors' },
]
const START = '<!-- CONTRIBUTORS:START -->'
const END = '<!-- CONTRIBUTORS:END -->'

/**
 * Logins the /contributors endpoint reports that are not human contributors.
 * Bot accounts (the sync commit itself) show up there like anyone else.
 */
const EXCLUDED_LOGINS = new Set(['github-actions[bot]'])

/** Fetch every contributor page, anonymously or with a token. */
async function fetchContributors () {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'dsh-ssh-workspace-update-contributors' }
  if (token) headers.authorization = `Bearer ${token}`
  const all = []
  for (let page = 1; ; page += 1) {
    const url = `https://api.github.com/repos/${repo}/contributors?per_page=100&anon=0&page=${page}`
    const response = await fetch(url, { headers })
    if (!response.ok) throw new Error(`GitHub API ${response.status} for ${url}`)
    const batch = await response.json()
    if (!Array.isArray(batch) || batch.length === 0) break
    all.push(...batch)
    if (batch.length < 100) break
  }
  return all.filter(entry => !EXCLUDED_LOGINS.has(entry.login))
}

/** Render the marker-delimited section for one README. */
function renderSection (contributors, viewAllLabel) {
  const grid = contributors
    .map(entry => `<a href="${entry.html_url}"><img src="https://github.com/${entry.login}.png?size=64" width="48" height="48" alt="${entry.login}" title="${entry.login}" /></a>`)
    .join('\n  ')
  return [
    START,
    '<p align="center">',
    `  ${grid}`,
    '</p>',
    '<p align="center">',
    `  <sub><a href="https://github.com/${repo}/graphs/contributors">${viewAllLabel}</a></sub>`,
    '</p>',
    END,
  ].join('\n')
}

/** Replace the marker-delimited section; null when the markers are missing. */
function replaceSection (text, section) {
  const start = text.indexOf(START)
  const end = text.indexOf(END)
  if (start < 0 || end < 0 || start >= end) return null
  return text.slice(0, start) + section + text.slice(end + END.length)
}

const contributors = await fetchContributors()
for (const { rel, viewAllLabel } of FILES) {
  const file = path.join(root, rel)
  const original = readFileSync(file, 'utf8')
  const updated = replaceSection(original, renderSection(contributors, viewAllLabel))
  if (updated === null) throw new Error(`${rel}: missing CONTRIBUTORS markers`)
  if (updated === original) {
    console.log(`${rel}: unchanged (${contributors.length} contributors)`)
    continue
  }
  writeFileSync(file, updated)
  console.log(`${rel}: updated (${contributors.length} contributors)`)
}
