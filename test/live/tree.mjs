// Walks the home folders of a real machine: a snapshot to compare before and
// after, and the files changed since a moment, for finding an agent's logs.

import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join, relative, sep } from 'node:path'

const home = homedir()
const windows = platform() === 'win32'

/** The folders a user's settings live in: home, and on Windows %APPDATA% and %LOCALAPPDATA% when they are elsewhere. */
export function roots() {
  const list = [home]
  if (windows) {
    for (const name of ['APPDATA', 'LOCALAPPDATA']) {
      const dir = process.env[name]
      if (dir && !dir.toLowerCase().startsWith(home.toLowerCase() + sep)) list.push(dir)
    }
  }
  return list
}

// Folders no setup of ours writes to and that change on their own or hold
// whole toolchains: caches, package stores, the runner's own work.
const skipped = new Set(
  [
    'node_modules', '.git', '__pycache__', 'site-packages', '.venv', 'venv',
    'Temp', 'tmp', '.cache', 'Caches', 'Logs', 'CrashDumps', 'INetCache',
    '.npm', 'npm-cache', '.pnpm-store', 'pnpm', 'uv', 'pip', 'pipx', '.cargo', '.rustup', '.nuget',
    'go', '.dotnet', '.gradle', '.m2', '.android', '.conda', 'miniconda3',
    'work', 'runners', 'actions-runner', 'hostedtoolcache', '_diag',
    'Microsoft', 'Packages', 'Programs', 'Google', 'Mozilla', 'Docker', 'NuGet', 'Containers', 'Group Containers',
    'Developer', 'Saved Application State', 'Cookies', 'HTTPStorages', 'WebKit', 'Metadata', 'Mail', 'Safari',
  ].map((name) => name.toLowerCase()),
)

/** On macOS only these parts of ~/Library hold settings. */
const library = new Set(['application support', 'preferences'])

// macOS's own files, which it writes on its own while the checks run:
// com.apple.* preferences, the address book, the Music library.
const apple = new Set(['addressbook', 'music'])

const macOwn = (name) => platform() === 'darwin' && (name.toLowerCase().startsWith('com.apple.') || apple.has(name.toLowerCase()))

// A SQLite database's -shm and -wal files change whenever it is open, as
// macOS's own daemons' do; no setup of ours writes one.
const journal = (name) => /-(shm|wal)$/.test(name)

function skip(dir, name) {
  const lower = name.toLowerCase()
  if (skipped.has(lower) || macOwn(name)) return true
  return platform() === 'darwin' && dir === join(home, 'Library') && !library.has(lower)
}

const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)

/**
 * Every folder, link and file under the roots: a file by its content up to
 * 2 MB, by size and time above that; a link or junction by where it points.
 */
export function snapshot(dirs = roots()) {
  const tree = new Map()
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      let stat
      try {
        stat = lstatSync(path)
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) {
        let to = '?'
        try {
          to = readlinkSync(path)
        } catch {}
        tree.set(path, `link ${to}`)
      } else if (stat.isDirectory()) {
        if (skip(dir, entry.name)) continue
        tree.set(path, 'dir')
        walk(path)
      } else if (stat.isFile()) {
        if (macOwn(entry.name) || journal(entry.name)) continue
        let value = `${stat.size} bytes, ${stat.mtimeMs}`
        if (stat.size <= 2 ** 21) {
          try {
            value = hash(path)
          } catch {}
        }
        tree.set(path, value)
      }
    }
  }
  for (const dir of dirs) walk(dir)
  return tree
}

/** What changed between two snapshots, one line each. */
export function changes(before, after) {
  const lines = []
  for (const [path, value] of after) {
    if (!before.has(path)) lines.push(`added    ${path} (${value})`)
    else if (before.get(path) !== value) lines.push(`changed  ${path} (${before.get(path)} -> ${value})`)
  }
  for (const path of before.keys()) if (!after.has(path)) lines.push(`removed  ${path}`)
  return lines.sort((a, b) => a.slice(9).localeCompare(b.slice(9)))
}

/**
 * Text files under the folders changed at or after `since` that mention
 * `needle`, skipping only package stores and the runner's work: an agent's
 * sessions and logs.
 */
export function mentions(dirs, since, needle, exclude = new Set()) {
  const found = []
  const walk = (dir, depth) => {
    if (depth > 12) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!['node_modules', '.git', 'site-packages', 'hostedtoolcache', 'work', 'runners', 'actions-runner', '_diag', 'pnpm', '.npm', 'npm-cache'].includes(entry.name)) walk(path, depth + 1)
        continue
      }
      if (!entry.isFile() || exclude.has(path)) continue
      try {
        const stat = lstatSync(path)
        if (stat.mtimeMs < since || stat.size > 2 ** 24) continue
        if (readFileSync(path).includes(needle)) found.push(path)
      } catch {}
    }
  }
  for (const dir of dirs) walk(dir, 0)
  return found
}

export const shortPath = (path) => (path.startsWith(home) ? join('~', relative(home, path)) : path)
