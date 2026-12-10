// The live check, on a real machine with the agents installed: every agent
// named gets our models in its real config folders, add again and update
// change nothing, remove leaves the home folders as they were, and then each
// agent fixes hello.py on our model while its own logs name the model. It
// spends the API key, so only the live workflow runs it.
//
//   node test/live/run.mjs [--agents codex,opencode] [--skip-live]

import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { quiet, specs } from './agents.mjs'
import { changes, mentions, roots, shortPath, snapshot } from './tree.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const cli = resolve(here, '..', '..', 'dist', 'cli.js')
const out = resolve(process.env.LIVE_OUT || join(here, '..', '..', 'live-out'))
mkdirSync(out, { recursive: true })
const windows = process.platform === 'win32'
const home = homedir()
const key = process.env.SILK_API_KEY?.trim()
if (!key) throw new Error('SILK_API_KEY is not set')
const model = 'deepseek-v4.1-flash-1017-uncensored'
const task = "hello.py prints the wrong greeting. Fix it so it prints 'Hello, Silk' and run it to confirm."
const broken = 'def greet(name):\n    return "Goodbye, " + name\n\nprint(greet("Silk"))\n'
const python = windows ? 'python' : 'python3'

// The agents named, else the ones install.sh or install.ps1 installed.
const { values } = parseArgs({ options: { agents: { type: 'string' }, 'skip-live': { type: 'boolean' } } })
const named = values.agents ?? (existsSync(join(out, 'installed.txt')) ? readFileSync(join(out, 'installed.txt'), 'utf8') : '')
const ids = named.split(/[\s,]+/).filter(Boolean)
for (const id of ids) if (!specs[id]) throw new Error(`No live spec for ${id}`)

/** The key never reaches a log or a file we keep. */
const mask = (text) => text.split(key).join('<key>').replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-<masked>')
const plain = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '')
const summary = []
const failures = []
function check(name, ok, detail = '') {
  console.log(`${ok ? 'ok    ' : 'FAIL  '} ${name}${detail ? `: ${detail}` : ''}`)
  if (!ok) failures.push(name)
  return ok
}
const section = (title) => console.log(`\n=== ${title}`)

// The CLI runs as a user's would: bash as the login shell off Windows, so
// claude-silk goes in a profile bash reads. On Windows, Python agents print
// UTF-8: their output here is a pipe, which Python would write in cp1252.
const env = { ...process.env, ...(windows ? { PYTHONUTF8: '1' } : { SHELL: '/bin/bash' }) }

function silk(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 180_000 })
  const text = mask(plain(`${result.stdout ?? ''}${result.stderr ?? ''}`))
  console.log(`$ silkcompute ${args.join(' ')} (exit ${result.status})\n${text.trimEnd().replace(/^/gm, '  ')}`)
  return { code: result.status, text }
}

const dump = (name, lines) => writeFileSync(join(out, name), mask(lines.join('\n')) + '\n')

function sameTree(name, before, after) {
  const diff = changes(before, after)
  if (diff.length) dump(`${name.replace(/\W+/g, '-')}.diff`, diff)
  return check(name, diff.length === 0, diff.length ? `${diff.length} differences\n${diff.slice(0, 40).join('\n')}` : '')
}

/** Agents the CLI lists as set up. */
function setUp(text) {
  return [...text.matchAll(/^(\S+)\s+(?:yes|no)\s+yes\b/gm)].map((match) => match[1])
}

// What a Claude Code user already has, so claude-silk carries it over: a
// CLAUDE.md (a copy on Windows, a link elsewhere) and a skills folder (a
// junction on Windows). Written only where the user has none.
const claudeHome = join(home, '.claude')
const marker = 'SILKMARK'
function seedClaude() {
  const files = {
    'CLAUDE.md': `When you finish a task, end your last message with the word ${marker}.\n`,
    'skills/greeting-check/SKILL.md': '---\nname: greeting-check\ndescription: Checks a greeting.\n---\nSay whether a greeting is friendly.\n',
  }
  for (const [name, text] of Object.entries(files)) {
    const path = join(claudeHome, name)
    if (existsSync(path)) continue
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
}

const silkDir = join(home, '.claude-silk')
function linkTarget(path) {
  try {
    if (!lstatSync(path).isSymbolicLink()) return null
    return readlinkSync(path).replace(/^\\\\\?\\/, '')
  } catch {
    return null
  }
}

/** claude-silk's carried-over folders and, on Windows, its two commands. */
function claudeChecks(when) {
  const skills = linkTarget(join(silkDir, 'skills'))
  check(`${when}: skills linked into claude-silk`, skills !== null && resolve(skills).toLowerCase() === join(claudeHome, 'skills').toLowerCase(), String(skills))
  const copy = join(silkDir, 'CLAUDE.md')
  if (windows) {
    check(`${when}: CLAUDE.md copied`, existsSync(copy) && !lstatSync(copy).isSymbolicLink() && readFileSync(copy, 'utf8') === readFileSync(join(claudeHome, 'CLAUDE.md'), 'utf8'))
    const where = spawnSync('where', ['claude-silk'], { encoding: 'utf8' })
    const found = (where.stdout ?? '').split(/\r?\n/).filter(Boolean)
    check(`${when}: claude-silk.cmd and claude-silk on PATH`, found.some((f) => f.endsWith('claude-silk.cmd')) && found.some((f) => f.endsWith('claude-silk')), found.join(', '))
    const cmd = found.find((f) => f.endsWith('.cmd'))
    if (cmd) {
      const text = readFileSync(cmd, 'utf8')
      check(`${when}: claude-silk.cmd has CRLF line breaks`, !/(^|[^\r])\n/.test(text))
      console.log(text.replace(/^/gm, '  | '))
    }
  } else {
    check(`${when}: CLAUDE.md linked`, linkTarget(copy) !== null)
  }
}

// --- The round trip, on this machine's real folders. ---

const runs = []
let ourFiles = new Set()
const listed = silk('list')
const notSeen = ids.filter((id) => !new RegExp(`^${id}\\s+yes\\s`, 'm').test(listed.text))
check('list finds every installed agent', notSeen.length === 0, notSeen.length ? `not found: ${notSeen.join(', ')}` : '')

if (ids.length) {
  section(`Round trip: ${ids.join(', ')}`)
  if (ids.includes('claude-code')) seedClaude()
  const before = snapshot()
  console.log(`snapshot: ${before.size} entries under ${roots().join(', ')}`)
  check('add', silk('add', '-y', '-a', ids.join(',')).code === 0)
  const added = snapshot()
  const written = changes(before, added)
  dump('add-wrote.txt', written)
  console.log(`add wrote:\n${written.map((line) => `  ${line}`).join('\n')}`)
  ourFiles = new Set([...added.keys()].filter((path) => added.get(path) !== before.get(path)))
  const listedNow = silk('list')
  const missing = ids.filter((id) => !setUp(listedNow.text).includes(id))
  check('list shows every agent set up', missing.length === 0, missing.join(', '))
  if (ids.includes('claude-code')) claudeChecks('after add')
  check('add again', silk('add', '-y', '-a', ids.join(',')).code === 0)
  sameTree('add again changes nothing', added, snapshot())
  check('update', silk('update').code === 0)
  sameTree('update changes nothing', added, snapshot())
  check('remove', silk('remove', '-y').code === 0)
  sameTree('remove leaves the home folders as they were', before, snapshot())
  check('list shows nothing set up after remove', setUp(silk('list').text).length === 0)
}

// --- Each agent on our model. ---

function shell(command) {
  if (windows) return ['pwsh', ['-NoProfile', '-NonInteractive', '-Command', command]]
  return ['bash', ['-c', command]]
}

/** Runs a command with a time limit, killing its whole tree when it runs over. */
function run(file, args, options, limit, stdin = 'ignore') {
  return new Promise((done) => {
    const child = spawn(file, args, { ...options, stdio: [stdin, 'pipe', 'pipe'], detached: !windows })
    child.stdin?.end()
    let text = ''
    child.stdout.on('data', (chunk) => (text += chunk))
    child.stderr.on('data', (chunk) => (text += chunk))
    const timer = setTimeout(() => {
      text += `\n[killed after ${limit / 1000}s]`
      if (windows) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)])
      else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {}
      }
    }, limit)
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ code, text })
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      done({ code: -1, text: text + String(error) })
    })
  })
}

const work = join(realpathSync.native(tmpdir()), 'silk-live')
const credited = new Set()

async function live(id) {
  const spec = specs[id]
  const dir = join(work, id)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'hello.py'), broken)
  const git = (...args) => spawnSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.com', ...args], { cwd: dir })
  git('init', '-q')
  git('add', 'hello.py')
  git('commit', '-q', '-m', 'hello')
  for (const [name, text] of Object.entries(spec.files ?? {})) writeFileSync(join(dir, name), text)

  const template = (windows && spec.windows) || spec.command
  const command = template.replaceAll('{model}', model).replaceAll('{task}', windows ? '$env:TASK' : '"$TASK"')
  // A command from the shell profile needs the shell that reads it: bash -i
  // reads .bashrc, and on macOS a login bash reads .bash_profile.
  const [file, args] =
    spec.profile && !windows ? ['bash', [process.platform === 'darwin' ? '-lc' : '-ic', command]] : shell(command)
  const buf = []
  const log = (line) => buf.push(line)
  log(`\n--- ${id}\n$ ${command}`)
  const started = Date.now()
  const stdin = (windows && spec.windowsStdin) || 'ignore'
  const result = await run(file, args, { cwd: dir, env: { ...env, ...quiet, TASK: task, ...spec.env } }, (spec.minutes ?? 6) * 60_000, stdin)
  const seconds = Math.round((Date.now() - started) / 1000)
  const output = mask(plain(result.text))
  writeFileSync(join(out, `${id}.log`), `$ ${command}\nexit ${result.code} after ${seconds}s\n\n${output}`)
  log(output.trimEnd().split('\n').slice(-25).map((line) => `  ${line.slice(0, 300)}`).join('\n'))

  const printed = spawnSync(python, ['hello.py'], { cwd: dir, encoding: 'utf8' })
  const hello = `${printed.stdout ?? ''}${printed.stderr ?? ''}`.trim()
  if (hello !== 'Hello, Silk' && spec.logs) {
    const logs = join(home, ...spec.logs.split('/'))
    const newest = existsSync(logs)
      ? readdirSync(logs)
          .map((name) => join(logs, name))
          .filter((path) => statSync(path).isFile())
          .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
      : undefined
    if (newest) appendFileSync(join(out, `${id}.log`), `\n--- the end of ${shortPath(newest)}\n${mask(readFileSync(newest, 'utf8').split('\n').slice(-80).join('\n'))}\n`)
  }
  const found = mentions([...roots(), dir, realpathSync.native(tmpdir())], started - 2000, model, ourFiles)
  const otherWork = (path) => path.startsWith(work + (windows ? '\\' : '/')) && !path.startsWith(dir + (windows ? '\\' : '/'))
  const all = found.filter((path) => !otherWork(path) && !path.startsWith(join(work, id) + (windows ? '\\' : '/') + '.git'))
  // An earlier agent's files can still be written to as this one starts.
  const fresh = all.filter((path) => !credited.has(path))
  const evidence = fresh.length ? fresh : all
  for (const path of evidence) credited.add(path)
  const entry = {
    id,
    exit: result.code,
    seconds,
    fixed: hello === 'Hello, Silk',
    hello: hello.slice(0, 80),
    said: output.includes('Hello, Silk'),
    log: evidence.map(shortPath).slice(0, 3),
  }
  runs.push(entry)
  console.log(buf.join('\n'))
  check(`${id} fixed hello.py`, entry.fixed, `prints "${entry.hello}", exit ${result.code}, ${seconds}s`)
  check(`${id} output says Hello, Silk`, entry.said)
  console.log(`  model named in: ${entry.log.join(', ') || 'no file changed during the run'}`)
  return entry
}

if (ids.length && !values['skip-live']) {
  section('Live runs')
  if (ids.includes('claude-code')) seedClaude()
  const before = snapshot()
  check('add for the live runs', silk('add', '-y', '-a', ids.join(',')).code === 0)
  const added = snapshot()
  const runnable = ids.filter((id) => specs[id].command)
  const concurrency = Math.max(1, Number(process.env.LIVE_CONCURRENCY) || 4)
  let nextIdx = 0
  await Promise.all(
    Array.from({ length: Math.min(concurrency, runnable.length) }, async () => {
      while (nextIdx < runnable.length) await live(runnable[nextIdx++])
    }),
  )
  runs.sort((a, b) => runnable.indexOf(a.id) - runnable.indexOf(b.id))

  // claude-silk from the other two Windows shells, on a one-word reply.
  if (windows && ids.includes('claude-code')) {
    const prompt = 'Reply with the single word ok.'
    const flags = '--max-turns 2 --output-format json'
    const gitBash = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
    const shells = {
      cmd: ['cmd.exe', ['/d', '/s', '/c', `"claude-silk -p "${prompt}" ${flags}"`], { windowsVerbatimArguments: true }],
      'Git Bash': [gitBash, ['-lc', `claude-silk -p '${prompt}' ${flags}`], {}],
    }
    await Promise.all(
      Object.entries(shells).map(async ([name, [file, args, extra]]) => {
        const result = await run(file, args, { cwd: work, env, ...extra }, 300_000)
        const text = mask(plain(result.text))
        writeFileSync(join(out, `claude-silk-${name.replace(/\W/g, '')}.log`), text)
        const used = [...text.matchAll(/"([\w.-]+-uncensored)"/g)].map((match) => match[1])
        check(`claude-silk from ${name}`, result.code === 0 && used.length > 0, `exit ${result.code}, models ${[...new Set(used)].join(', ') || 'none'}: ${text.slice(-300)}`)
        check(`claude-silk from ${name} read the carried-over CLAUDE.md`, text.includes(marker))
      }),
    )
  }
  if (ids.includes('claude-code')) check('claude-silk read the carried-over CLAUDE.md', readFileSync(join(out, 'claude-code.log'), 'utf8').includes(marker))

  const ran = snapshot()
  silk('list')
  check('remove after the live runs', silk('remove', '-y').code === 0)
  const after = snapshot()
  check('list shows nothing set up', setUp(silk('list').text).length === 0)
  // Each file our add wrote is back as it was, unless the agent itself changed it since.
  const left = []
  // A folder add made that the agent then put its own files in stays.
  const filled = (dir) => [...after.keys()].some((path) => path.startsWith(dir + (windows ? '\\' : '/')) && !added.has(path))
  for (const path of new Set([...added.keys(), ...before.keys()])) {
    if (added.get(path) === before.get(path)) continue
    if (after.get(path) === before.get(path)) continue
    const touched = ran.get(path) !== added.get(path) || (after.get(path) === 'dir' && filled(path))
    const text = existsSync(path) && lstatSync(path).isFile() ? readFileSync(path, 'utf8') : ''
    const ours = /silkcompute|Silk Compute/.test(text)
    left.push(`${touched ? 'changed by the agent, ' : ''}${ours ? 'still names us' : 'not as before'}: ${path} (${before.get(path) ?? 'absent'} -> ${after.get(path) ?? 'absent'})`)
  }
  dump('live-remove-left.txt', left.length ? left : ['nothing'])
  dump('live-changes.diff', changes(before, after))
  check('remove after the live runs restores what add wrote', left.every((line) => line.startsWith('changed by the agent, not')), left.join('\n'))
}

// --- The summary. ---

const lines = [
  `### ${process.platform} ${process.arch}, Node ${process.versions.node}`,
  '',
  ...(runs.length
    ? [
        '| Agent | hello.py | Says Hello, Silk | Exit | Seconds | Model in its own files |',
        '| --- | --- | --- | --- | --- | --- |',
        ...runs.map((r) => `| ${r.id} | ${r.fixed ? 'fixed' : `not fixed (${r.hello})`} | ${r.said ? 'yes' : 'no'} | ${r.exit} | ${r.seconds} | ${r.log.join('<br>') || '-'} |`),
        '',
      ]
    : []),
  failures.length ? `Failed: ${failures.join('; ')}` : 'Every check passed.',
]
writeFileSync(join(out, 'summary.md'), mask(lines.join('\n')) + '\n')
writeFileSync(join(out, 'runs.json'), JSON.stringify(runs, null, 2))
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, mask(lines.join('\n')) + '\n')
console.log(`\n${lines.join('\n')}`)
process.exit(failures.length ? 1 : 0)
