import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'

export const home = homedir()

// Every change to the user's files goes through here, so each one is noted
// for the run to report, and a dry run notes it without making it. A dry run
// keeps what it would have written in memory, so what it reads back later in
// the run is what a real run would find.

export interface Change {
  verb: 'create' | 'edit' | 'delete' | 'link' | 'unlink' | 'copy'
  path: string
  /** What a link points to, or where a copy came from. */
  from?: string
  /** A whole folder deleted. */
  folder?: boolean
}

let changes: Change[] = []
let dry = false
/** In a dry run: the text a path would hold, or null where it would be gone. */
const planned = new Map<string, string | null>()
const plannedGone: string[] = []

export function setDryRun(on: boolean) {
  dry = on
}

export function isDryRun() {
  return dry
}

/** The changes made, or planned in a dry run, since the last call. */
export function takeChanges() {
  const taken = changes
  changes = []
  return taken
}

const within = (path: string, dir: string) => path === dir || path.startsWith(dir + sep)

export function readText(path: string) {
  if (planned.has(path)) return planned.get(path)!
  if (plannedGone.some((dir) => within(path, dir))) return null
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** Whether something is at the path, a broken link included. */
export function exists(path: string) {
  if (planned.has(path)) return planned.get(path) !== null
  if (plannedGone.some((dir) => within(path, dir))) return false
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

/**
 * The folders our runs made, kept in the state between runs: remove takes
 * out a folder it leaves empty only when it is one of these, so a folder that
 * was there before, even an empty one a tool's installer made, stays.
 */
export const madeDirs = new Set<string>()

/** The files our runs created, kept in the state the same way. */
export const madeFiles = new Set<string>()

/** Makes a folder and the ones above it that are missing, noting each one made. */
export function makeDir(dir: string, mode?: number) {
  if (dry) return
  // Found by looking, not from mkdirSync's answer: on Windows with Node 24
  // that is not the path asked for.
  const missing: string[] = []
  for (let up = dir; !existsSync(up) && dirname(up) !== up; up = dirname(up)) missing.push(up)
  mkdirSync(dir, { recursive: true, mode })
  for (const made of missing) madeDirs.add(made)
}

/** Writes only when the text changed; true when it did. A new file gets the mode. */
export function writeText(path: string, text: string, mode?: number) {
  const before = readText(path)
  if (before === text) return false
  changes.push({ verb: before === null ? 'create' : 'edit', path })
  if (before === null) madeFiles.add(path)
  if (dry) planned.set(path, text)
  else {
    makeDir(dirname(path))
    writeFileSync(path, text, mode ? { mode } : undefined)
  }
  return true
}

/** writeText for a file that holds a key: readable by the user alone, even one that was there before. */
export function writePrivate(path: string, text: string) {
  const changed = writeText(path, text, 0o600)
  if (changed && !dry) chmodSync(path, 0o600)
  return changed
}

/** Removes a file or link, and the folders of ours up to home that this leaves empty. */
export function removeFile(path: string) {
  if (!exists(path)) return false
  changes.push({ verb: isLink(path) ? 'unlink' : 'delete', path })
  if (dry) planned.set(path, null)
  else rmSync(path)
  madeFiles.delete(path)
  for (let dir = dirname(path); madeDirs.has(dir) && dir.startsWith(home + sep) && isEmpty(dir); dir = dirname(dir)) {
    if (dry) plannedGone.push(dir)
    else rmdirSync(dir)
    madeDirs.delete(dir)
  }
  return true
}

/** Removes a folder and all in it; what this run did inside it goes unsaid. */
export function removeTree(dir: string) {
  if (!exists(dir)) return false
  changes = changes.filter((change) => !within(change.path, dir))
  changes.push({ verb: 'delete', path: dir, folder: true })
  if (dry) plannedGone.push(dir)
  else rmSync(dir, { recursive: true, force: true })
  for (const made of madeDirs) if (within(made, dir)) madeDirs.delete(made)
  for (const made of madeFiles) if (within(made, dir)) madeFiles.delete(made)
  return true
}

/**
 * What is left of a file once ours is out: `empty` when nothing of anyone
 * else's is in it. A file our runs created then goes, as it came; one that was
 * there before keeps what is left, so it reads as it did before we came.
 */
export function putBack(path: string, text: string, empty: boolean) {
  return empty && madeFiles.has(path) ? removeFile(path) : writeText(path, text)
}

/** A link at `path` to `target`: a junction for a folder, which Windows makes without admin rights. */
export function link(target: string, path: string, folder: boolean) {
  changes.push({ verb: 'link', path, from: target })
  if (dry) planned.set(path, '')
  else symlinkSync(target, path, folder ? 'junction' : 'file')
}

export function copyFile(source: string, path: string) {
  changes.push({ verb: 'copy', path, from: source })
  if (dry) planned.set(path, readText(source))
  else copyFileSync(source, path)
}

function isLink(path: string) {
  if (planned.has(path)) return false
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

function isEmpty(dir: string) {
  let names: Set<string>
  try {
    names = new Set(plannedGone.some((gone) => within(dir, gone)) ? [] : readdirSync(dir))
  } catch {
    return false
  }
  for (const [path, text] of planned) {
    if (dirname(path) !== dir) continue
    if (text === null) names.delete(basename(path))
    else names.add(basename(path))
  }
  for (const gone of plannedGone) if (dirname(gone) === dir) names.delete(basename(gone))
  return names.size === 0
}

/** "~/.codex/silk.config.toml" for paths under the home folder. */
export function tilde(path: string) {
  return path.startsWith(home) ? join('~', path.slice(home.length)) : path
}

export function onPath(command: string) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [command], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
