// The offline round trip: every agent added, added again, updated after a
// model change, and removed, against a local copy of the catalog. Each case
// runs in a folder of its own with a clean environment, so nothing reads or
// writes the real home folder. Needs `pnpm build` first; `pnpm test` does both.

import assert from 'node:assert/strict'
import { execFile, fork } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { cpus, homedir, tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const cli = join(here, '..', 'dist', 'cli.js')
const guard = join(here, 'guard.cjs')
const workerScript = join(here, 'worker.mjs')
const windows = process.platform === 'win32'
const key = 'sk-test-roundtrip-0000000000'
const realHome = homedir()
const began = Date.now()

// The catalog as the API served it (captured once; Codex's long base
// instructions left out), and the same catalog after one model retires, a new
// one arrives and another changes its price and output limit.
const fixture = (name) => JSON.parse(readFileSync(join(here, 'fixtures', name), 'utf8'))
const today = { models: fixture('models.json'), codex: fixture('codex-models.json') }
const defaultId = 'deepseek-v4.1-flash-1017-uncensored'
const others = today.models.data.map((model) => model.id).filter((id) => id.endsWith('-uncensored') && id !== defaultId)
const [changed, retired] = others
const added = 'silk-test-1-uncensored'
const tomorrow = {
  models: {
    ...today.models,
    data: [
      ...today.models.data
        .filter((model) => model.id !== retired)
        .map((model) =>
          model.id === changed
            ? {
                ...model,
                max_completion_tokens: model.max_completion_tokens / 2,
                pricing: { ...model.pricing, completion: String(Number(model.pricing.completion) * 2) },
              }
            : model,
        ),
      { ...today.models.data.find((model) => model.id === defaultId), id: added },
    ],
  },
  codex: {
    models: [
      ...today.codex.models.filter((model) => model.slug !== retired),
      { ...today.codex.models.find((model) => model.slug === defaultId), slug: added, display_name: 'Silk-Test-1-uncensored' },
    ],
  },
}

// The mock API: /<case>/models and /<case>/codex/models, each case on its own catalog.
const catalogs = new Map()
const server = createServer((request, response) => {
  const [, name, ...rest] = request.url.split('/')
  const catalog = catalogs.get(name)
  const path = '/' + rest.join('/')
  if (request.headers.authorization !== `Bearer ${key}`) return response.writeHead(401).end('{"error":"invalid key"}')
  const body = catalog && { '/models': catalog.models, '/codex/models': catalog.codex }[path]
  if (!body) return response.writeHead(404).end()
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const api = `http://127.0.0.1:${server.address().port}`

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'silkcompute-test-')))
const seen = new Set()
let cases = 0

/** A case's folder: a home with the given files in it, and the CLI run with that home only. */
function sandbox({ files = {}, env = {}, spawn = false } = {}) {
  const name = `case${String(++cases).padStart(3, '0')}`
  const root = join(scratch, name)
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), { recursive: true })
    writeFileSync(join(home, path), text)
  }
  catalogs.set(name, today)
  const childEnv = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    XDG_CACHE_HOME: join(home, '.cache'),
    SILK_API_KEY: key,
    SILKCOMPUTE_API_URL: `${api}/${name}`,
    SILKCOMPUTE_TEST_ROOT: root,
    // What Windows itself needs to start a program and open a socket.
    ...(windows ? pick(process.env, ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT']) : {}),
    ...env,
  }
  for (const [name, value] of Object.entries(childEnv)) if (value === undefined) delete childEnv[name]
  return {
    home,
    options: { files, env, spawn },
    url: childEnv.SILKCOMPUTE_API_URL,
    use: (catalog) => catalogs.set(name, catalog),
    run: (...args) => (spawn ? spawnRun(childEnv, home, args) : run(childEnv, home, args)),
    tree: () => snapshot(home),
  }
}

function spawnRun(env, cwd, args) {
  return new Promise((done) => {
    execFile(process.execPath, ['--require', guard, cli, ...args], { env, cwd, timeout: 60_000 }, (error, stdout, stderr) => {
      const out = (stdout + stderr).replace(/\x1b\[[0-9;]*m/g, '')
      done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out })
    })
  })
}

// Pool of warm worker processes running under --require guard.cjs so the ~500
// round-trip runs avoid cold-starting Node every time, while `spawn: true` cases
// still exercise dist/cli.js end to end as a fresh OS process.
const poolSize = Math.min(8, Math.max(2, cpus().length))
const idleWorkers = []
const pendingRuns = []
const allWorkers = []
let runSeq = 0

function createWorker() {
  const child = fork(workerScript, [], {
    execArgv: ['--require', guard],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {
      PATH: process.env.PATH,
      HOME: scratch,
      USERPROFILE: scratch,
      SILKCOMPUTE_TEST_ROOT: scratch,
      ...(windows ? pick(process.env, ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT']) : {}),
    },
  })
  const worker = { child, busy: false, job: null }
  child.on('message', (msg) => {
    const job = worker.job
    worker.job = null
    worker.busy = false
    if (job) {
      clearTimeout(job.timer)
      job.done({ code: msg.code, out: msg.out })
    }
    dispatch(worker)
  })
  child.on('exit', (code) => {
    const idx = allWorkers.indexOf(worker)
    if (idx !== -1) allWorkers.splice(idx, 1)
    const idleIdx = idleWorkers.indexOf(worker)
    if (idleIdx !== -1) idleWorkers.splice(idleIdx, 1)
    const job = worker.job
    if (job) {
      worker.job = null
      clearTimeout(job.timer)
      job.done({ code: code || 1, out: `worker exited unexpectedly (${code})` })
    }
  })
  allWorkers.push(worker)
  return worker
}

function dispatch(worker) {
  if (pendingRuns.length === 0) {
    idleWorkers.push(worker)
    return
  }
  const job = pendingRuns.shift()
  worker.busy = true
  worker.job = job
  job.timer = setTimeout(() => {
    if (worker.job !== job) return
    worker.job = null
    worker.child.kill('SIGKILL')
    job.done({ code: 1, out: 'timed out after 60s' })
  }, 60_000)
  worker.child.send({ id: job.id, env: job.env, cwd: job.cwd, args: job.args })
}

function run(env, cwd, args) {
  return new Promise((done) => {
    pendingRuns.push({ id: ++runSeq, env, cwd, args, done, timer: null })
    const worker = idleWorkers.pop() ?? (allWorkers.length < poolSize ? createWorker() : null)
    if (worker) dispatch(worker)
  })
}

function closeWorkers() {
  return Promise.all(
    [...allWorkers].map(
      (worker) =>
        new Promise((done) => {
          if (worker.child.exitCode !== null || worker.child.signalCode !== null) return done()
          worker.child.once('exit', () => done())
          worker.child.kill()
        }),
    ),
  )
}

/** Every folder and file under home: each file's text and, off Windows, its mode. */
function snapshot(home) {
  const tree = {}
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const name = relative(home, path).split(sep).join('/')
      seen.add(name)
      if (entry.isDirectory()) {
        tree[name + '/'] = ''
        walk(path)
      } else {
        tree[name] = readFileSync(path, 'utf8')
        if (!windows) tree[`${name} mode`] = (statSync(path).mode & 0o777).toString(8)
      }
    }
  }
  walk(home)
  return tree
}

/** A tree as it reads from any case: its home, API address and timestamps replaced. */
function normal(tree, box) {
  const escaped = box.home.replace(/\\/g, '\\\\')
  return Object.fromEntries(
    Object.entries(tree).map(([name, text]) => [
      name,
      text
        .split(escaped)
        .join('<home>')
        .split(box.home)
        .join('<home>')
        .split(box.url)
        .join('<api>')
        .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, '<time>'),
    ]),
  )
}

const mentions = (tree, id) =>
  new RegExp(`(^|[^\\w.-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w.-])`).test(Object.values(tree).join('\n'))
const stateFile = windows ? 'AppData/Roaming/silkcompute/state.json' : '.config/silkcompute/state.json'
const pick = (source, names) => Object.fromEntries(names.map((name) => [name, source[name]]))

async function ok(box, ...args) {
  const result = await box.run(...args)
  assert.equal(result.code, 0, `silkcompute ${args.join(' ')} exited ${result.code}:\n${result.out}`)
  return result.out
}

/** What a run said it did to the files, with a dry run's "would create" read as "created". */
const past = { add: 'added', update: 'updated', remove: 'removed', link: 'linked', unlink: 'unlinked', copy: 'copied', save: 'saved' }
const said = (out) =>
  out
    .split('\n')
    // Not the outro; and each line without the symbol before it, which is
    // plain ASCII where the terminal has no Unicode, as on Windows.
    .filter((line) => !/^[└—]/.test(line))
    .map((line) =>
      line
        .replace(/^\S\s+/, '')
        .replace(/^Would (add|remove) /, (_, verb) => (verb === 'add' ? 'Added ' : 'Removed '))
        .replace(/\bwould (\w+)/g, (match, verb) => past[verb] ?? match),
    )
    .filter((line) => /\b(added|updated|removed|linked|unlinked|copied|saved|already up to date|wasn't set up)\b|^(Added|Removed) /.test(line))

/**
 * A dry run of the command: it writes nothing, and says what the run after
 * it then does. Returns the run's output.
 */
async function planned(box, ...args) {
  const before = box.tree()
  const plan = await ok(box, ...args, '--dry-run')
  assert.deepEqual(box.tree(), before, `silkcompute ${args.join(' ')} --dry-run wrote something`)
  assert.match(plan, /Preview complete — no files were changed/)
  const out = await ok(box, ...args)
  assert.deepEqual(said(plan), said(out), `the dry run of ${args.join(' ')} and the run said different things`)
  return out
}

/**
 * Update after the catalog changed: the new model in, the retired one out,
 * and every file as a fresh add of tomorrow's catalog would write it.
 */
async function checkUpdate(box, before, ...ids) {
  box.use(tomorrow)
  const out = await planned(box, 'update')
  assert.match(out, new RegExp(`Added ${added}`))
  assert.match(out, new RegExp(`Removed ${retired}`))
  const after = box.tree()
  if (mentions(before, retired)) {
    assert.ok(!mentions(after, retired), `${retired} is still there after update`)
    assert.ok(mentions(after, added), `${added} didn't arrive with update`)
  }
  const fresh = sandbox(box.options)
  fresh.use(tomorrow)
  await ok(fresh, 'add', '-y', ...ids)
  assert.deepEqual(normal(after, box), normal(fresh.tree(), fresh), 'update wrote more than the model change')
  return after
}

// First, that the guard stops PowerShell and a write outside the case, the
// way the CLI's bundle imports them.
{
  const outside = join(scratch, 'outside.txt')
  const box = sandbox()
  const probe = [
    "import { writeFileSync } from 'node:fs'",
    "import { execFileSync } from 'node:child_process'",
    "try { execFileSync('powershell.exe', ['-Command', 'exit']) } catch (error) { console.log(error.message) }",
    `writeFileSync(${JSON.stringify(outside)}, 'x')`,
  ].join('; ')
  const result = await new Promise((done) =>
    execFile(
      process.execPath,
      ['--require', guard, '--input-type=module', '-e', probe],
      { env: { PATH: process.env.PATH, HOME: box.home, USERPROFILE: box.home, SILKCOMPUTE_TEST_ROOT: dirname(box.home) } },
      (error, stdout, stderr) => done({ error, stdout, stderr }),
    ),
  )
  assert.match(result.stdout, /powershell\.exe is off limits/)
  assert.ok(result.error && !existsSync(outside), 'the guard let a write outside the case through')
  assert.match(result.stderr, /outside the test folder/)
}

// DeepSeek Harness takes our models into profiles its first start makes, so
// its cases start with one, as dsh writes it.
const dshProfile = {
  '.dsh/profiles/web/package.json':
    JSON.stringify({ name: 'dsh-profile-web', private: true, dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } } }, null, 2) + '\n',
  '.dsh/profiles/web/cordis.patch.yml': '# Your patch layer for this dsh profile, applied after every bundle layer.\n[]\n',
}
const seeds = (id) => (id === 'deepseek-harness' ? dshProfile : {})

const tests = []
const test = (name, body) => tests.push({ name, body })

// What the CLI says it can set up (spawned end-to-end through dist/cli.js).
const empty = sandbox({ spawn: true })
const listing = await ok(empty, 'list')
const agentIds = [...listing.matchAll(/^(\S+)\s+(?:yes|no)\s+no\s*$/gm)].map((match) => match[1])
assert.ok(agentIds.length > 10, `list showed too few agents:\n${listing}`)
assert.match(listing, /API key\s+SILK_API_KEY \(working\)/)

// Run the multi-agent end-to-end spawn cases first so they overlap with the worker pool.
for (const shell of windows ? ['none'] : ['bash', 'fish']) {
  test(`every agent at once, ${shell}`, async () => {
    const files = {
      ...dshProfile,
      ...(shell === 'bash' ? { '.bashrc': '# mine\nexport EDITOR=vi\n', '.bash_profile': '. ~/.bashrc\n', '.profile': '# mine\n' } : {}),
    }
    const env = { SHELL: shell === 'none' ? undefined : `/bin/${shell}` }
    const box = sandbox({ files, env, spawn: shell !== 'fish' })
    const start = box.tree()
    const out = await planned(box, 'add', '-y', ...agentIds)
    if (!windows) assert.match(out, /Terminal\s+saved claude-silk in /)
    const one = box.tree()
    // Handled like a model it knows, Claude Code would ask ours for twice the output.
    const cap = Number(JSON.parse(one['.claude-silk/settings.json']).env.CLAUDE_CODE_MAX_OUTPUT_TOKENS)
    assert.ok(cap > 0 && cap <= 32_000, `claude-silk asks for up to ${cap} output tokens`)
    if (!windows) {
      const file =
        shell === 'fish' ? '.config/fish/conf.d/silkcompute.fish' : process.platform === 'darwin' ? '.bash_profile' : '.bashrc'
      assert.match(one[file] ?? '', /# >>> silkcompute >>>\n.*claude-silk.*\n# <<< silkcompute <<<\n$/)
      assert.ok(!one[file].includes(key), 'a key from the environment went in the profile')
    }
    await ok(box, 'add', '-y', ...agentIds)
    assert.deepEqual(box.tree(), one, 'a second add changed files')

    const listed = await ok(box, 'list')
    for (const id of agentIds) assert.match(listed, new RegExp(`^${id}\\s+(yes|no)\\s+yes\\s+\\S`, 'm'))
    assert.match(listed, /API key\s+SILK_API_KEY \(working\)/)
    for (const model of today.models.data.filter((item) => item.id.endsWith('-uncensored'))) {
      assert.match(listed, new RegExp(`^\\s+${model.id.replace(/\./g, '\\.')}$`, 'm'))
    }

    await ok(box, 'update')
    assert.deepEqual(box.tree(), one, 'an update with no new models changed files')
    await checkUpdate(box, one, ...agentIds)
    const removed = await planned(box, 'remove', '-y')
    if (!windows) assert.match(removed, /Terminal\s+removed claude-silk from /)
    assert.deepEqual(box.tree(), start, 'remove left something behind')
  })
}

for (const id of agentIds) {
  test(id, async () => {
    const box = sandbox({ files: seeds(id) })
    const start = box.tree()
    const first = await planned(box, 'add', '-y', id)
    const one = box.tree()
    assert.notDeepEqual(one, start, 'add wrote nothing')
    assert.ok(said(first).some((line) => /added Silk Compute to /.test(line)), `add didn't say what it wrote:\n${first}`)
    assert.doesNotMatch(first, /\b(created|deleted)\b/, 'add spoke of files instead of Silk Compute')
    assert.ok(one[stateFile], 'no state file')
    assert.ok(!one[stateFile].includes(key), 'the key went in the state file')

    assert.match(await planned(box, 'add', '-y', id), /already up to date/)
    assert.deepEqual(box.tree(), one, 'a second add changed files')
    assert.match(await ok(box, 'update'), /Nothing to update\. 1 agent has the latest \d+ models\./)
    assert.deepEqual(box.tree(), one, 'an update with no new models changed files')

    await checkUpdate(box, one, id)
    const removed = await planned(box, 'remove', '-y', id)
    assert.ok(said(removed).some((line) => /removed Silk Compute/.test(line)), `remove didn't say what it took out:\n${removed}`)
    assert.doesNotMatch(removed, /\b(created|deleted)\b/, 'remove spoke of files instead of Silk Compute')
    assert.deepEqual(box.tree(), start, 'remove left something behind')
  })
}

// A config of the user's own with Windows line breaks, in the file each agent
// edits: ours goes in with CRLF too, their lines stay, and remove gives the
// file back byte for byte. Files that are wholly ours are left out, and so
// are file modes: a file that takes the key is made private, and stays so.
const crlf = (text) => text.replace(/\n/g, '\r\n')
const userFile = (id, path) => {
  if (id === 'llm') return '- model_id: mine\n  model_name: mine\n'
  // As these tools write their files: with the lists ours go in.
  if (id === 'github-copilot') return '{\n  "mine": true,\n  "providers": [],\n  "models": []\n}\n'
  if (id === 'cline') return '{\n  "version": 1,\n  "mine": true,\n  "providers": {}\n}\n'
  if (id === 'codebuddy') return '{\n  "mine": true,\n  "models": []\n}\n'
  // A provider of the user's, as dsh's Settings → Models page saves it.
  if (id === 'deepseek-harness') {
    return '# mine\n- id: llm-pi-ai\n  config:\n    providers:\n      mine:\n        api: openai-completions\n        baseURL: https://example.invalid/v1\n        models:\n          - id: my-model\n'
  }
  if (/\.jsonc?$/.test(path)) return '{\n  "mine": true\n}\n'
  if (/\.ya?ml$/.test(path)) return '# mine\nmine: true\n'
  if (/\.toml$/.test(path)) return '# mine\n[mine]\nkey = "value"\n'
  return null
}
for (const id of agentIds) {
  test(`${id}, a user's file with CRLF`, async () => {
    const probe = sandbox({ files: seeds(id) })
    await ok(probe, 'add', '-y', id)
    const written = JSON.parse(probe.tree()[stateFile]).files[id].split(', ')[0]
    const path = written.replace(/^~[\\/]/, '').split('\\').join('/')
    if (/silk/i.test(path) || id === 'claude-code') return
    const text = userFile(id, path)
    if (text === null) return
    const box = sandbox({ files: { ...seeds(id), [path]: crlf(text) } })
    const tree = () => Object.fromEntries(Object.entries(box.tree()).filter(([name]) => !name.endsWith(' mode')))
    const start = tree()
    await ok(box, 'add', '-y', id)
    const one = tree()
    // OpenHands keeps a user's own settings and takes ours from variables.
    if (id !== 'openhands') assert.notEqual(one[path], start[path], `add left ${path} as it was`)
    assert.ok(!/(^|[^\r])\n/.test(one[path]), `add wrote LF line breaks into ${path}:\n${JSON.stringify(one[path].slice(0, 400))}`)
    assert.match(one[path], /mine/, `add dropped the user's lines from ${path}`)
    await ok(box, 'add', '-y', id)
    assert.deepEqual(tree(), one, 'a second add changed files')
    await ok(box, 'remove', '-y', id)
    assert.deepEqual(tree(), start, 'remove left something behind')
  })
}

// A file of the user's that holds just what remove leaves of one, such as an
// empty config or one with only a $schema line: remove gives it back, where
// one our run created goes. What each agent leaves comes from a run that
// takes its files for the user's.
const leaves = new Map()
for (const id of agentIds) {
  test(`${id}, a user's file that remove would empty`, async () => {
    const probe = sandbox({ files: seeds(id) })
    await ok(probe, 'add', '-y', id)
    const state = join(probe.home, stateFile)
    writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf8')), madeFiles: [] }))
    await ok(probe, 'remove', '-y', id)
    const left = Object.fromEntries(Object.entries(probe.tree()).filter(([name]) => !name.endsWith('/') && !name.endsWith(' mode')))
    leaves.set(id, Object.keys(left))
    if (!Object.keys(left).length) return
    const box = sandbox({ files: left })
    const tree = () => Object.fromEntries(Object.entries(box.tree()).filter(([name]) => !name.endsWith(' mode')))
    const start = tree()
    await ok(box, 'add', '-y', id)
    await ok(box, 'remove', '-y', id)
    assert.deepEqual(tree(), start, 'remove deleted or changed a file of the user\'s')
  })
}

test('aliases, -a and plain names', async () => {
  const box = sandbox()
  const start = box.tree()
  const out = await ok(box, 'add', '-y', 'claude', 'copilot', '-a', 'kilocode,omp', '-a', 'hermes-agent')
  for (const name of ['Claude Code', 'GitHub Copilot', 'Kilo Code', 'Oh My Pi', 'Hermes Agent']) assert.match(out, new RegExp(name))
  const listed = await ok(box, 'list')
  const setUp = [...listed.matchAll(/^(\S+)\s+(?:yes|no)\s+yes/gm)].map((match) => match[1]).sort()
  assert.deepEqual(setUp, ['claude-code', 'github-copilot', 'hermes', 'kilo', 'oh-my-pi'])
  await ok(box, 'remove', '-y', 'kilo', 'oh-my-pi')
  assert.ok(box.tree()[stateFile], 'the state went while agents are still set up')
  await ok(box, 'rm', '-y', 'claude', 'github-copilot', 'hermes-agent')
  assert.deepEqual(box.tree(), start, 'removing the last agent left something behind')
})

test('an empty folder that was there before stays', async () => {
  // Installing OpenCode can make ~/.config/opencode and leave it empty.
  const box = sandbox()
  mkdirSync(join(box.home, '.config', 'opencode'), { recursive: true })
  const start = box.tree()
  await ok(box, 'add', '-y', 'opencode', 'codex')
  await ok(box, 'remove', '-y')
  assert.deepEqual(box.tree(), start)
})

// OpenCode 2's own format, under `providers`: ours goes in that format next
// to the user's, an entry from before moves over, and remove gives the file back.
const opencode2 =
  '{\n  "$schema": "https://opencode.ai/config.json",\n  // mine\n  "providers": {\n    "mine": { "package": "@opencode/ai/providers/openai-compatible", "models": { "my-model": {} } }\n  }\n}\n'
test('opencode 2, in its own format', async () => {
  const box = sandbox({ files: { '.config/opencode/opencode.jsonc': opencode2 } })
  const start = box.tree()
  await ok(box, 'add', '-y', 'opencode')
  const one = box.tree()
  const config = JSON.parse(one['.config/opencode/opencode.jsonc'].replace('// mine\n', ''))
  assert.equal(config.provider, undefined, 'OpenCode 1 format in an OpenCode 2 file')
  const ours = config.providers.silkcompute
  assert.ok(config.providers.mine, "the user's provider went")
  assert.equal(ours.package, '@opencode/ai/providers/openai-compatible')
  assert.deepEqual(ours.env, ['SILK_API_KEY'])
  assert.equal(ours.settings.baseURL, `${box.url}/v1`)
  assert.equal(config.model, `silkcompute/${defaultId}`)
  const model = ours.models[defaultId]
  assert.ok(Array.isArray(model.variants) && model.variants.every((variant) => variant.id === variant.settings.reasoningEffort))
  assert.ok(!JSON.stringify(ours).includes(key), 'the key went into the file')
  await ok(box, 'add', '-y', 'opencode')
  assert.deepEqual(box.tree(), one, 'a second add changed files')
  await ok(box, 'remove', '-y', 'opencode')
  assert.deepEqual(box.tree(), start)
})

test("opencode, a setup from before moves to OpenCode 2's format", async () => {
  const box = sandbox({ files: { '.config/opencode/opencode.jsonc': opencode2 } })
  const start = box.tree()
  await ok(box, 'add', '-y', 'opencode')
  const v2 = box.tree()
  // As an OpenCode 1 setup sat next to the user's providers.
  const file = '.config/opencode/opencode.jsonc'
  const config = JSON.parse(v2[file].replace('// mine\n', ''))
  const before = opencode2.replace(
    '\n}\n',
    `,\n  "provider": { "silkcompute": { "npm": "@ai-sdk/openai-compatible", "models": {} } },\n  "model": "silkcompute/${defaultId}"\n}\n`,
  )
  const old = sandbox({ files: { [file]: before } })
  await ok(old, 'add', '-y', 'opencode')
  const moved = JSON.parse(old.tree()[file].replace('// mine\n', ''))
  assert.equal(moved.provider, undefined, 'the OpenCode 1 entry stayed')
  assert.deepEqual(moved.providers.mine, config.providers.mine)
  assert.equal(moved.providers.silkcompute.package, config.providers.silkcompute.package)
  assert.deepEqual(Object.keys(moved.providers.silkcompute.models), Object.keys(config.providers.silkcompute.models))
  await ok(old, 'remove', '-y', 'opencode')
  assert.deepEqual(old.tree()[file], start[file])

  // OpenCode 2 run once, so its cli.json is there: a new file in 2's format.
  const ran = sandbox({ files: { '.config/opencode/cli.json': '{}\n' } })
  const empty = ran.tree()
  await ok(ran, 'add', '-y', 'opencode')
  const made = JSON.parse(ran.tree()['.config/opencode/opencode.json'])
  assert.ok(made.providers.silkcompute && !made.provider, "a new file for OpenCode 2 in OpenCode 1's format")
  await ok(ran, 'remove', '-y', 'opencode')
  assert.deepEqual(ran.tree(), empty)
})

test('an unknown agent changes nothing', async () => {
  const box = sandbox()
  const result = await box.run('add', '-y', 'codex', 'nosuch')
  assert.equal(result.code, 1)
  assert.match(result.out, /Unknown agent: nosuch\.\nSupported: claude-code, codex/)
  assert.deepEqual(box.tree(), {})
})

test('tools set up by hand', async () => {
  const ours = today.models.data.map((model) => model.id).filter((id) => id.endsWith('-uncensored'))
  const standard = today.models.data.map((model) => model.id).filter((id) => !id.endsWith('-uncensored'))
  // The steps carry the catalog's models and our address, never the key.
  const steps = (out, box, name) => {
    assert.match(out, new RegExp(`${name} \\(manual setup\\)`))
    for (const id of ours) assert.ok(mentions({ out }, id), `${name}'s steps leave out ${id}`)
    for (const id of standard) assert.ok(!mentions({ out }, id), `${name}'s steps list ${id} without --standard`)
    assert.ok(out.includes(`${box.url}/v1`), `${name}'s steps leave out the address`)
    assert.ok(!out.includes(key), 'the key was printed')
  }

  const alone = sandbox()
  const out = await ok(alone, 'add', '-y', 'cursor')
  steps(out, alone, 'Cursor')
  assert.match(out, /No files were changed/)
  assert.deepEqual(alone.tree(), {})

  // With an agent: its files as when it's added alone.
  const both = sandbox()
  steps(await ok(both, 'add', '-y', 'codex', 'warp'), both, 'Warp')
  const codex = sandbox()
  await ok(codex, 'add', '-y', 'codex')
  assert.deepEqual(normal(both.tree(), both), normal(codex.tree(), codex))

  const alias = sandbox()
  const named = await ok(alias, 'add', '-y', '-a', 'jetbrains-ai')
  assert.match(named, /JetBrains AI Assistant \(manual setup\)/)
  assert.ok(mentions({ named }, defaultId) && named.includes(`${alias.url}/v1`))
  assert.ok(!named.includes(key), 'the key was printed')
  assert.deepEqual(alias.tree(), {})

  // Found here: list shows it, -y with no names leaves it out, and update
  // and remove only say it's done by hand. No PATH, so only these two are found.
  const bin = join(scratch, 'no-commands')
  mkdirSync(bin, { recursive: true })
  const found = sandbox({ files: { '.zcode/v2/provider_config.json': '{}\n', '.codex/AGENTS.md': '# mine\n' }, env: { PATH: bin } })
  assert.match(await ok(found, 'list'), /^zcode\s+yes\s+manual$/m)
  const auto = await ok(found, 'add', '-y')
  assert.match(auto, /Codex/)
  assert.doesNotMatch(auto, /manual setup/)
  const before = found.tree()
  assert.match(await ok(found, 'update', 'zcode'), /ZCode uses manual setup\. Run npx silkcompute add zcode/)
  assert.match(await ok(found, 'remove', '-y', 'cursor'), /Cursor uses manual setup\. Remove Silk Compute in its settings/)
  assert.deepEqual(found.tree(), before)
})

test('choices kept by update', async () => {
  const box = sandbox()
  await ok(box, 'add', '-y', '--standard', '--model', 'glm-5.3-flash-uncensored', 'opencode')
  const state = () => JSON.parse(box.tree()[stateFile])
  assert.equal(state().standard, true)
  assert.equal(state().model, 'glm-5.3-flash-uncensored')
  assert.ok(state().models.includes('kimi-k3.1-pro'))
  await ok(box, 'update')
  assert.equal(state().standard, true)
  assert.match(box.tree()['.config/opencode/opencode.json'], /"model": "silkcompute\/glm-5\.3-flash-uncensored"/)
  await ok(box, 'update', '--no-standard')
  assert.equal(state().standard, false)
  assert.ok(!state().models.includes('kimi-k3.1-pro'))
})

test('the key from an earlier run', async () => {
  if (windows) return
  const saved = `# mine\n\n# >>> silkcompute >>>\nexport SILK_API_KEY="${key}"\n# <<< silkcompute <<<\n`
  const box = sandbox({ files: { '.profile': saved }, env: { SILK_API_KEY: undefined } })
  await ok(box, 'add', '-y', 'codex')
  assert.equal(box.tree()['.profile'], saved, 'the saved key changed')
  assert.match(await ok(box, 'list'), /API key\s+~\/\.profile \(working\)/)
  await ok(box, 'update')
  await ok(box, 'remove', '-y')
  assert.equal(box.tree()['.profile'], '# mine\n')
})

test('a missing key and a wrong one', async () => {
  const none = sandbox({ env: { SILK_API_KEY: undefined } })
  const missing = await none.run('add', '-y', 'codex')
  assert.equal(missing.code, 1)
  assert.match(missing.out, /No API key found\. Set SILK_API_KEY first/)
  assert.match(await ok(none, 'list'), /API key\s+Not set/)

  const wrong = sandbox({ env: { SILK_API_KEY: 'sk-wrong-000000000000' } })
  const rejected = await wrong.run('update')
  assert.equal(rejected.code, 0, 'update with nothing set up should not need the key')
  const failed = await wrong.run('add', '-y', 'codex')
  assert.equal(failed.code, 1)
  assert.match(failed.out, /not accepted/)
  assert.deepEqual(wrong.tree(), {})
})

test('models', async () => {
  const box = sandbox()
  const out = await ok(box, 'models')
  for (const model of today.models.data) {
    const shown = new RegExp(`^${model.id.replace(/\./g, '\\.')}\\s`, 'm').test(out)
    assert.equal(shown, model.id.endsWith('-uncensored'), `${model.id} ${shown ? 'shown' : 'missing'}`)
  }
  assert.match(out, /^deepseek-v4\.1-flash-1017-uncensored\s+1M\s+128K\s+\$0\.24\s+\$0\.90$/m)
  const all = await ok(box, 'models', '--standard')
  assert.match(all, /^kimi-k3\.1-pro\s/m)
  assert.deepEqual(box.tree(), {})
})

// Run them side by side, a few at a time.
const failures = []
let next = 0
await Promise.all(
  Array.from({ length: Math.min(8, Math.max(2, cpus().length)) }, async () => {
    while (next < tests.length) {
      const { name, body } = tests[next++]
      try {
        await body()
        console.log(`ok      ${name}`)
      } catch (error) {
        failures.push(name)
        console.log(`not ok  ${name}\n${String(error?.stack ?? error).replace(/^/gm, '        ')}`)
      }
    }
  }),
)
server.close()
await closeWorkers()
// Most agents edit a file that can be the user's; if none left one, the check above checked nothing.
if ([...leaves.values()].filter((files) => files.length).length < agentIds.length / 2) {
  failures.push('files remove would empty')
  console.log(`not ok  too few agents left a file to check: ${[...leaves].filter(([, files]) => files.length).map(([id]) => id).join(', ')}`)
}

// Nothing the cases wrote may have landed in the real home folder.
for (const name of seen) {
  const path = join(realHome, name)
  if (existsSync(path) && statSync(path).isFile() && statSync(path).mtimeMs >= began) {
    failures.push(`real home: ${name}`)
    console.log(`not ok  ${path} changed during the test`)
  }
}

const seconds = ((Date.now() - began) / 1000).toFixed(1)
if (failures.length) {
  console.log(`\n${failures.length} of ${tests.length} failed in ${seconds}s. The cases are in ${scratch}`)
  process.exit(1)
}
rmSync(scratch, { recursive: true, force: true })
console.log(`\n${tests.length} passed in ${seconds}s`)
