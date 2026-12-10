import { basename, dirname, join } from 'node:path'
import { parseArgs } from 'node:util'

import * as p from '@clack/prompts'
import pc from 'picocolors'

import { agents, claudeCode, type Agent, type Setup } from './agents/index.js'
import { resolveAgents } from './aliases.js'
import { isDryRun, setDryRun, takeChanges, tilde, type Change } from './files.js'
import { guides, guideText, type Guide } from './guides.js'
import { defaultModelId, fetchCatalog, KeyRejected, keysUrl, type Catalog, type Model } from './models.js'
import {
  blockHolds,
  hasBlock,
  removeFromProfile,
  removeWindowsKey,
  savedKey,
  saveWindowsKey,
  shellProfile,
  windowsKey,
  writeBlock,
  type Profile,
} from './shell.js'
import { deleteState, readState, writeState, type State } from './state.js'

declare const VERSION: string

const usage = {
  main: `${pc.bold('silkcompute')} — add Silk Compute's uncensored models to your coding agents.

${pc.bold('Usage')}
  npx silkcompute [add] [agents...]   Set up models in your coding agents
  npx silkcompute update [agents...]  Update agents with the latest models
  npx silkcompute remove [agents...]  Remove Silk Compute from your agents
  npx silkcompute list                Show setup status and API key
  npx silkcompute models              List available models and pricing

${pc.bold('Supported agents')}
${wrap(agents.map((agent) => agent.id))}

${pc.bold('Manual setup')} (Cursor, Xcode, Warp, and more)
  Run npx silkcompute add <name> to print step-by-step instructions.

${pc.bold('Options')}
  --dry-run   Preview changes without modifying any files
  --help      Show help for a command (e.g. npx silkcompute add --help)
  --version   Show version number

API key: uses SILK_API_KEY if set, or asks for it interactively.
Get a key at ${keysUrl}`,

  add: `${pc.bold('Usage')} npx silkcompute add [agents...]

Adds Silk Compute models to the agents you name, or to the ones found on this
computer once you confirm, or to the ones you choose from a list.
With --yes, sets up all installed agents automatically.

${pc.bold('Options')}
  -a, --agent <names>  Choose specific agents (same as listing them after add)
  -s, --standard       Also include standard (filtered) models
      --no-standard    Only include uncensored models
  -m, --model <id>     Default model to use (default: ${defaultModelId})
  -y, --yes            Skip prompts and use defaults
      --dry-run        Preview changes without modifying any files

${pc.bold('Supported agents')}
${wrap(agents.map((agent) => agent.id))}

${pc.bold('Manual setup')} (Cursor, Xcode, Warp, and more)
  Run npx silkcompute add <name> to print step-by-step instructions.`,

  update: `${pc.bold('Usage')} npx silkcompute update [agents...]

Updates your configured agents (or just the ones you name) with the latest
models, removing retired ones and keeping your previous settings. Runs without
prompts as long as your API key works.

${pc.bold('Options')}
  -a, --agent <names>  Choose specific agents to update
  -s, --standard       Include standard (filtered) models going forward
      --no-standard    Only include uncensored models going forward
  -m, --model <id>     Set the default model going forward
      --dry-run        Preview changes without modifying any files`,

  remove: `${pc.bold('Usage')} npx silkcompute remove [agents...]

Removes Silk Compute from the agents you name, or from all of them. When the
last agent is removed, your saved API key and the claude-silk command are
removed too.

${pc.bold('Options')}
  -a, --agent <names>  Choose specific agents to remove
  -y, --yes            Skip the confirmation prompt
      --dry-run        Preview changes without modifying any files`,

  list: `${pc.bold('Usage')} npx silkcompute list

Shows which agents are installed and set up, where your API key is loaded from
and whether it works, and the models from your last setup.`,

  models: `${pc.bold('Usage')} npx silkcompute models

Lists available models with their context size, max output, and pricing per
1M tokens.

${pc.bold('Options')}
  -s, --standard   Also show standard (filtered) models`,
}

type Command = 'add' | 'update' | 'remove' | 'list' | 'models'
const commands: Record<string, Command> = {
  add: 'add',
  update: 'update',
  remove: 'remove',
  rm: 'remove',
  list: 'list',
  ls: 'list',
  models: 'models',
}
/** The options each command takes, beyond --help and --version. */
const takes: Record<Command, string[]> = {
  add: ['agent', 'standard', 'no-standard', 'model', 'yes', 'dry-run'],
  update: ['agent', 'standard', 'no-standard', 'model', 'yes', 'dry-run'],
  remove: ['agent', 'yes', 'dry-run'],
  list: ['yes'],
  models: ['standard', 'no-standard', 'yes'],
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      agent: { type: 'string', short: 'a', multiple: true },
      standard: { type: 'boolean', short: 's' },
      'no-standard': { type: 'boolean' },
      model: { type: 'string', short: 'm' },
      yes: { type: 'boolean', short: 'y' },
      'dry-run': { type: 'boolean' },
      version: { type: 'boolean', short: 'v' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.version) return console.log(VERSION)
  const [first, ...names] = positionals
  const command = first === undefined ? 'add' : commands[first]
  if (!command) {
    if (values.help) return console.log(usage.main)
    fail(`Unknown command "${first}". Run npx silkcompute --help to see available commands.`)
  }
  if (values.help) return console.log(first === undefined ? usage.main : usage[command])

  const extra = Object.keys(values).find((name) => !takes[command].includes(name))
  if (extra) fail(`The "${command}" command does not support --${extra}. Run npx silkcompute ${command} --help.`)
  // Agents named as arguments or with -a, by id or another name of theirs.
  names.push(...(values.agent ?? []).flatMap((list) => list.split(',')).filter((name) => name.trim()))
  if (names.length && !takes[command].includes('agent')) fail(`The "${command}" command does not take agent names.`)
  const { chosen, unknown } = resolveAgents(names, agents)
  const byHand = resolveAgents(unknown, guides)
  if (byHand.unknown.length) {
    fail(
      `Unknown agent: ${byHand.unknown.join(', ')}.\nSupported: ${agents.map((a) => a.id).join(', ')}\nManual setup: ${guides.map((g) => g.id).join(', ')}`,
    )
  }

  const ask = !values.yes && Boolean(process.stdin.isTTY && process.stdout.isTTY)
  const named = names.length ? chosen : undefined
  const standard = values['no-standard'] ? false : values.standard
  if (command === 'list') return showList()
  if (command === 'models') return showModels({ ask, standard })
  setDryRun(Boolean(values['dry-run']))
  p.intro(`${pc.inverse(' Silk Compute ')}${isDryRun() ? pc.dim('  preview only — no files will be changed') : ''}`)
  if (command !== 'add' && byHand.chosen.length) {
    // Nothing of ours is in a tool set up by hand, so there is nothing to update or remove.
    for (const guide of byHand.chosen) {
      p.log.warn(
        `${guide.name} uses manual setup. ${command === 'remove' ? 'Remove Silk Compute in its settings.' : `Run npx silkcompute add ${guide.id} to see the setup steps.`}`,
      )
    }
    if (!chosen.length) return p.outro('Nothing changed.')
  }
  if (command === 'add') await add({ ask, named, byHand: byHand.chosen, standard, model: values.model })
  else if (command === 'update') await update({ ask, named, standard, model: values.model })
  else await remove({ ask, named })
}

interface Options {
  ask: boolean
  named?: Agent[]
  /** Tools set up by hand, whose steps add prints. */
  byHand?: Guide[]
  standard?: boolean
  model?: string
}

async function add(options: Options) {
  const { ask } = options
  const state = readState()
  const profile = shellProfile()

  // The agents: the ones named, else the ones found here, which one answer
  // takes; choosing instead lists every agent and the tools set up by hand.
  let chosen: Agent[]
  let byHand = options.byHand ?? []
  if (options.named) chosen = options.named
  else {
    const installed = agents.filter((agent) => agent.installed())
    const missing = agents.filter((agent) => !installed.includes(agent))
    if (!ask) {
      if (!installed.length) fail('No supported coding agents were found. Specify one directly, e.g. npx silkcompute add codex.')
      chosen = installed
    } else {
      const found = guides.filter((guide) => guide.installed())
      let pick = 'choose'
      if (installed.length) {
        pick = answer(
          await p.select({
            message: `Found ${count(installed.length, 'agent')} on this computer: ${joined(installed.map((agent) => agent.name))}\nAdd the uncensored models to ${installed.length === 1 ? 'it' : 'them'}?`,
            options: [
              { value: 'all', label: 'Yes' },
              {
                value: 'choose',
                label: 'Choose agents',
                ...(found.length && { hint: `${joined(found.map((guide) => guide.name))} ${found.length === 1 ? 'needs' : 'need'} manual setup` }),
              },
              { value: 'none', label: 'No' },
            ],
          }),
        )
      } else p.log.warn('No coding agents found on this computer.')
      if (pick === 'none') {
        p.outro('Nothing changed.')
        return
      }
      if (pick === 'all') chosen = installed
      else {
        const ids = answer(
          await p.multiselect({
            message: 'Select agents to set up',
            options: [
              ...installed.map((agent) => ({ value: agent.id, label: agent.name })),
              ...found.map((guide) => ({ value: guide.id, label: guide.name, hint: 'manual setup' })),
              ...missing.map((agent) => ({ value: agent.id, label: agent.name, hint: 'not installed' })),
            ],
            initialValues: installed.map((agent) => agent.id),
            required: true,
          }),
        )
        chosen = agents.filter((agent) => ids.includes(agent.id))
        byHand = found.filter((guide) => ids.includes(guide.id))
      }
    }
  }
  const { key, typed, catalog } = await connect(ask, profile)

  // The standard models: as asked, else as chosen last time.
  let standard = options.standard ?? state.standard ?? false
  if (options.standard === undefined && ask && catalog.standard.length) {
    standard = answer(
      await p.confirm({
        message: `Also include standard (filtered) models? ${pc.dim(
          joined(catalog.standard.map((model) => model.label.replace(/ \(standard\)$/, ''))),
        )}`,
        initialValue: standard,
      }),
    )
  }
  const { models, primary, model } = choose(catalog, standard, options.model, state.model)

  const started = setUp(chosen, { models, primary, key }, state)
  // With only tools set up by hand, nothing is written: not the key, not the choices.
  const { fresh, note } = chosen.length ? await keepKey({ profile, key, typed, ask, state }) : { fresh: false, note: '' }
  if (chosen.length) saveState({ ...state, standard, model, models: models.map((item) => item.id) })

  const width = Math.max(...started.map(({ agent }) => agent.name.length))
  const lines = started.map(
    ({ agent, start }) => `${pc.bold(agent.name.padEnd(width))}  ${start.split('\n').join(`\n${' '.repeat(width + 2)}`)}`,
  )
  if (lines.length && !isDryRun()) {
    p.note([...lines, ...(note ? ['', note] : [])].join('\n'), fresh ? 'Open a new terminal, then run' : 'How to start')
  }
  for (const guide of byHand) p.note(guideText(guide, models, primary), `${guide.name} (manual setup)`)
  p.outro(
    isDryRun()
      ? dryOutro
      : started.length
        ? `Done — ${count(models.length, 'model')} added. Run npx silkcompute update anytime to get new models.`
        : byHand.length && !chosen.length
          ? 'No files were changed. Follow the steps above to finish setup.'
          : 'No agents were set up.',
  )
}

async function update(options: Options) {
  const state = readState()
  const setUpNow = agents.filter((agent) => agent.configured())
  for (const agent of options.named?.filter((item) => !setUpNow.includes(item)) ?? []) {
    p.log.warn(`${agent.name} is not set up yet. Run npx silkcompute add ${agent.id} to add it.`)
  }
  const chosen = options.named ? options.named.filter((agent) => setUpNow.includes(agent)) : setUpNow
  if (!chosen.length) {
    p.outro(options.named ? 'Nothing to update.' : 'No agents are set up yet. Run npx silkcompute to get started.')
    return
  }
  const profile = shellProfile()
  const { key, typed, catalog } = await connect(options.ask, profile)
  const standard = options.standard ?? state.standard ?? false
  const { models, primary, model } = choose(catalog, standard, options.model, state.model)

  const started = setUp(chosen, { models, primary, key }, state)
  const { note } = await keepKey({ profile, key, typed, ask: options.ask, state })
  if (note) p.log.info(note)

  // What changed since the last run.
  const before = state.models
  if (before) {
    const added = models.filter((item) => !before.includes(item.id))
    const removed = before.filter((id) => !models.some((item) => item.id === id))
    const would = isDryRun() ? 'Would add' : 'Added'
    for (const item of added) p.log.info(`${would} ${item.id}`)
    for (const id of removed) p.log.info(`${isDryRun() ? 'Would remove' : 'Removed'} ${id}`)
  }
  saveState({ ...state, standard, model, models: models.map((item) => item.id) })
  const agentsHave = `${count(started.length, 'agent')} ${started.length === 1 ? 'has' : 'have'}`
  p.outro(
    isDryRun()
      ? dryOutro
      : started.some((item) => item.changed)
        ? `Done. ${agentsHave} the latest ${count(models.length, 'model')}.`
        : `Nothing to update. ${agentsHave} the latest ${count(models.length, 'model')}.`,
  )
}

async function remove(options: { ask: boolean; named?: Agent[] }) {
  const state = readState()
  const profile = shellProfile()
  const setUpNow = agents.filter((agent) => agent.configured())
  const chosen = options.named ?? setUpNow
  // With the last agent, the key and claude-silk go too.
  const last = setUpNow.every((agent) => chosen.includes(agent))
  const inProfile = last && profile !== null && hasBlock(profile)
  const inWindows = last && Boolean(state.windowsKey)
  if (!chosen.length && !inProfile && !inWindows) {
    deleteState()
    p.outro('Nothing to remove.')
    return
  }
  if (options.ask && !isDryRun()) {
    const what = [
      ...chosen.map((agent) => agent.name),
      ...(inProfile ? [tilde(profile.file)] : []),
      ...(inWindows ? ['Windows settings'] : []),
    ]
    if (!answer(await p.confirm({ message: `Remove Silk Compute from ${joined(what)}?` }))) return p.outro('Nothing changed.')
  }
  width = Math.max(...chosen.map((agent) => agent.name.length), 'Terminal'.length)
  const removed = new Set<Agent>()
  for (const agent of chosen) {
    takeChanges()
    try {
      if (agent.remove()) removed.add(agent)
      report(agent.name, takeChanges(), 'remove', "wasn't set up")
    } catch (error) {
      p.log.error(`${agent.name}: ${message(error)}`)
      process.exitCode = 1
    }
  }
  // A dry run removed nothing, so an agent it would remove counts as gone.
  if (agents.some((agent) => agent.configured() && !(isDryRun() && removed.has(agent)))) {
    // claude-silk stays only while Claude Code is set up.
    if (profile) shellChange(profile, () => writeBlock(profile, { key: savedKey(profile), claude: claudeCode.configured() }))
    saveState(state)
  } else {
    if (profile && inProfile) shellChange(profile, () => removeFromProfile(profile))
    if (inWindows) {
      if (isDryRun()) p.log.step('Would remove your API key from Windows settings')
      else if (removeWindowsKey()) p.log.success('Removed your API key from Windows settings')
    }
    if (!isDryRun()) deleteState()
  }
  p.outro(isDryRun() ? dryOutro : 'Done.')
}

async function showList() {
  const state = readState()
  const rows = agents.map((agent) => {
    const configured = agent.configured()
    return [agent.id, agent.installed() ? 'yes' : 'no', configured ? 'yes' : 'no', (configured && state.files?.[agent.id]) || '']
  })
  for (const guide of guides.filter((item) => item.installed())) rows.push([guide.id, 'yes', 'manual', ''])
  console.log(table([['Agent', 'Installed', 'Set up', 'Config file'], ...rows]))
  console.log()

  const found = findKey(shellProfile())
  let key = `Not set — get one at ${keysUrl}`
  if (found) {
    let status: string
    try {
      await fetchCatalog(found.key)
      status = 'working'
    } catch (error) {
      status = error instanceof KeyRejected ? 'not accepted' : `could not check: ${message(error)}`
    }
    key = `${found.source} (${status})`
  }
  const details = [
    ...(state.standard ? ['includes standard models'] : []),
    ...(state.model ? [`default: ${state.model}`] : []),
  ]
  console.log(
    table(
      [
        ['API key', key],
        [
          'Models',
          state.models?.length
            ? `${count(state.models.length, 'model')}${details.length ? ` (${details.join(', ')})` : ''}`
            : 'None yet',
        ],
        ...(state.models ?? []).map((id) => ['', id]),
      ],
      false,
    ),
  )
}

async function showModels(options: { ask: boolean; standard?: boolean }) {
  let key = findKey(shellProfile())?.key
  if (!key && options.ask) key = answer(await p.password({ message: `API key ${pc.dim(`(get one at ${keysUrl})`)}` })).trim()
  if (!key) fail(`No API key found. Set SILK_API_KEY first, or get one at ${keysUrl}`)
  let catalog: Catalog
  try {
    catalog = await fetchCatalog(key)
  } catch (error) {
    fail(error instanceof KeyRejected ? `${error.message} Check SILK_API_KEY, or create a new key at ${keysUrl}` : message(error))
  }
  const shown = [...catalog.uncensored, ...(options.standard ? catalog.standard : [])]
  const price = (value?: number) =>
    value === undefined ? '-' : `$${value === 0 || value >= 0.01 ? value.toFixed(2) : value.toPrecision(2)}`
  console.log(
    table([
      ['Model', 'Context', 'Max output', 'Input', 'Output'],
      ...shown.map((model) => [model.id, tokens(model.context), tokens(model.maxOutput), price(model.price?.input), price(model.price?.output)]),
    ]),
  )
  console.log(
    pc.dim(`\nPrices are in USD per 1M tokens.${options.standard ? '' : ' Run with --standard to include standard (filtered) models.'}`),
  )
}

/** The key and the models it can use, asking for a key when there is none that works. */
async function connect(ask: boolean, profile: Profile | null) {
  let key = findKey(profile)?.key ?? null
  let typed = false
  let catalog: Catalog | null = null
  while (!catalog) {
    if (!key) {
      if (!ask) fail(`No API key found. Set SILK_API_KEY first, or get one at ${keysUrl}`)
      key = answer(
        await p.password({
          message: `API key ${pc.dim(`(get one at ${keysUrl})`)}`,
          validate: (value) => (/^[\w.-]{8,}$/.test(value?.trim() ?? '') ? undefined : 'Enter your full API key.'),
        }),
      ).trim()
      typed = true
    }
    // Without a terminal, as from cron, no spinner frames: only an error shows.
    // No guide line of its own, so clearing it leaves no gap.
    const spin = process.stdout.isTTY ? p.spinner({ withGuide: false }) : { start() {}, clear() {}, error: p.log.error }
    spin.start('Checking key and loading models...')
    try {
      catalog = await fetchCatalog(key)
      spin.clear()
    } catch (error) {
      spin.error(message(error))
      if (!(error instanceof KeyRejected)) process.exit(1)
      if (!ask) fail(`Check SILK_API_KEY, or create a new key at ${keysUrl}`)
      key = null
    }
  }
  if (!catalog.uncensored.length) fail('No uncensored models are currently available. Please try again later.')
  return { key: key!, typed, catalog }
}

/** SILK_API_KEY, else the key an earlier run saved. */
function findKey(profile: Profile | null) {
  const env = process.env.SILK_API_KEY?.trim()
  if (env) return { key: env, source: 'SILK_API_KEY' }
  const saved = profile && savedKey(profile)
  if (saved) return { key: saved, source: tilde(profile.file) }
  const windows = windowsKey()
  if (windows) return { key: windows, source: 'Windows settings' }
  return null
}

/**
 * The models to set up and the one agents start on: the model asked for,
 * else the one chosen last time while it is still served, else ours.
 */
function choose(catalog: Catalog, standard: boolean, asked: string | undefined, earlier: string | undefined) {
  const models: Model[] = [...catalog.uncensored, ...(standard ? catalog.standard : [])]
  const has = (id: string) => models.some((model) => model.id === id)
  if (asked && !has(asked)) fail(`Model "${asked}" is not available. Choose from: ${models.map((m) => m.id).join(', ')}`)
  const model = asked ?? (earlier && has(earlier) ? earlier : undefined)
  const primary = models.find((item) => item.id === (model ?? defaultModelId)) ?? models[0]
  if (earlier && !model) p.log.warn(`${earlier} is no longer available, so agents will default to ${primary.id}.`)
  return { models, primary, model }
}

/** Adds the models to each agent; returns how to start the ones that took them. */
function setUp(chosen: Agent[], setup: Setup, state: State) {
  const started: { agent: Agent; start: string; changed: boolean }[] = []
  width = Math.max(...chosen.map((agent) => agent.name.length), 'Terminal'.length)
  for (const agent of chosen) {
    takeChanges()
    try {
      const before = agent.configured()
      const { file, start } = agent.add(setup)
      state.files = { ...state.files, [agent.id]: tilde(file) }
      const changes = takeChanges()
      report(agent.name, changes, before ? 'update' : 'add', 'already up to date')
      started.push({ agent, start, changed: changes.length > 0 })
    } catch (error) {
      p.log.error(`${agent.name}: ${message(error)}`)
      process.exitCode = 1
    }
  }
  return started
}

/**
 * Keeps the shell profile in step: a typed key the user agrees to save, and
 * claude-silk while Claude Code is set up. A key from the environment stays
 * where it is. On Windows a typed key may go in the user environment.
 */
async function keepKey(options: { profile: Profile | null; key: string; typed: boolean; ask: boolean; state: State }) {
  const { profile, key, typed, ask, state } = options
  // A dry run asks nothing more, and shows the key saved, as --yes would.
  const asking = ask && !isDryRun()
  if (profile) {
    const save = typed && (!asking || answer(await p.confirm({ message: `Save your API key to ${tilde(profile.file)} for future terminals?` })))
    const changed = shellChange(profile, () =>
      writeBlock(profile, { key: save ? key : typed ? null : savedKey(profile), claude: claudeCode.configured() }),
    )
    return { fresh: changed, note: typed && !save ? 'Set SILK_API_KEY in your terminal before starting an agent.' : '' }
  }
  if (!typed) return { fresh: false, note: '' }
  if (!asking || answer(await p.confirm({ message: 'Save your API key in Windows settings for future terminals?' }))) {
    if (isDryRun()) {
      p.log.step('Would save your API key in Windows settings')
      return { fresh: true, note: '' }
    }
    if (saveWindowsKey(key)) {
      state.windowsKey = true
      p.log.success('Saved your API key in Windows settings')
      return { fresh: true, note: '' }
    }
    return { fresh: false, note: 'Could not save your API key automatically. Set SILK_API_KEY before starting an agent.' }
  }
  // The key saved earlier didn't work, and the new one stays unsaved.
  if (state.windowsKey && !isDryRun() && removeWindowsKey()) state.windowsKey = false
  return { fresh: false, note: 'Set SILK_API_KEY before starting an agent.' }
}

/** Saves the choices while any agent is set up, and only those agents' files. */
function saveState(state: State) {
  if (isDryRun()) return
  const setUpNow = new Set(agents.filter((agent) => agent.configured()).map((agent) => agent.id))
  if (!setUpNow.size && !state.windowsKey) return deleteState()
  const files = Object.fromEntries(Object.entries(state.files ?? {}).filter(([id]) => setUpNow.has(id)))
  writeState({ ...state, files })
}

const dryOutro = 'Preview complete — no files were changed.'

/** The width agent names are padded to, so what each run did lines up. */
let width = 0

/** One line per agent: what happened to Silk Compute in its files, or `none` when nothing did. */
function report(name: string, changes: Change[], action: Action, none: string) {
  const lines = describe(changes, action)
  const text = `${name.padEnd(width)}  ${pc.dim(lines.length ? lines.join(`\n${' '.repeat(width + 2)}`) : none)}`
  if (isDryRun()) p.log.step(text)
  else p.log.success(text)
}

type Action = 'add' | 'update' | 'remove'

/** What happened, and what a dry run says would happen. */
const phrases: Record<Action | 'link' | 'unlink' | 'copy' | 'folder', [string, string]> = {
  add: ['added Silk Compute to', 'would add Silk Compute to'],
  update: ['updated Silk Compute in', 'would update Silk Compute in'],
  remove: ['removed Silk Compute from', 'would remove Silk Compute from'],
  link: ['linked your', 'would link your'],
  unlink: ['unlinked your', 'would unlink your'],
  copy: ['copied your', 'would copy your'],
  folder: ["removed Silk Compute's folder", "would remove Silk Compute's folder"],
}

/**
 * The changes in words, about Silk Compute rather than the files, since a
 * file of the user's that we only edit stays theirs: "added Silk Compute to
 * settings.json and silkcompute.json in ~/.claude-silk". One line per folder.
 */
function describe(changes: Change[], action: Action) {
  const last = new Map<string, Change>()
  for (const change of changes) {
    const earlier = last.get(change.path)
    if (earlier?.verb === 'create' && change.verb === 'delete') last.delete(change.path)
    else if (earlier?.verb !== 'create' || change.verb !== 'edit') last.set(change.path, change)
  }
  const groups = new Map<string, { phrase: keyof typeof phrases; dir: string; from?: string; names: string[] }>()
  for (const { verb, path, from, folder } of last.values()) {
    const phrase = folder ? 'folder' : verb === 'link' || verb === 'unlink' || verb === 'copy' ? verb : action
    const key = [phrase, dirname(path), from && dirname(from)].join('\0')
    if (!groups.has(key)) groups.set(key, { phrase, dir: dirname(path), from: from && dirname(from), names: [] })
    groups.get(key)!.names.push(basename(path))
  }
  return [...groups.values()].map(({ phrase, dir, from, names }) => {
    const said = phrases[phrase][isDryRun() ? 1 : 0]
    if (from) return `${said} ${joined(names)} from ${tilde(from)}`
    if (phrase === 'unlink') return `${said} ${joined(names)}, which stay where they were`
    return names.length === 1 ? `${said} ${tilde(join(dir, names[0]))}` : `${said} ${joined(names)} in ${tilde(dir)}`
  })
}

const shellLabels: Record<string, string> = { SILK_API_KEY: 'API key' }

/** Runs a change to the shell profile and says what it added or took out. */
function shellChange(profile: Profile, change: () => boolean) {
  const before = blockHolds(profile)
  takeChanges()
  const changed = change()
  takeChanges()
  if (!changed) return false
  const now = blockHolds(profile)
  const file = tilde(profile.file)
  const dry = isDryRun()
  const label = (name: string) => shellLabels[name] ?? name
  const added = now.filter((name) => !before.includes(name)).map(label)
  const gone = before.filter((name) => !now.includes(name)).map(label)
  const lines = [
    ...(added.length ? [`${dry ? 'would save' : 'saved'} ${joined(added)} in ${file}`] : []),
    ...(gone.length ? [`${dry ? 'would remove' : 'removed'} ${joined(gone)} from ${file}`] : []),
  ]
  if (!lines.length) lines.push(`${dry ? 'would update' : 'updated'} ${joined(now.map(label))} in ${file}`)
  const text = `${'Terminal'.padEnd(width)}  ${pc.dim(lines.join(`\n${' '.repeat(width + 2)}`))}`
  if (dry) p.log.step(text)
  else p.log.success(text)
  return true
}

/** A prompt's answer, or a clean exit when the user cancels. */
function answer<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel('Cancelled — nothing was changed.')
    process.exit(0)
  }
  return value as Exclude<T, symbol>
}

function joined(items: string[]) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

function count(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** "1M" and "128K" for token counts that are round in either unit. */
function tokens(n: number) {
  for (const [unit, size] of [['M', 2 ** 20], ['M', 1e6], ['K', 1024], ['K', 1000]] as const) {
    if (n >= size && n % size === 0) return `${n / size}${unit}`
  }
  return String(n)
}

/** Columns padded to line up, under a bold header row. */
function table(rows: string[][], header = true) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => (row[column] ?? '').length)))
  return rows
    .map((row, index) => {
      const line = row.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd()
      return header && index === 0 ? pc.bold(line) : line
    })
    .join('\n')
}

/** Words laid out in indented lines under 80 columns. */
function wrap(words: string[]) {
  const lines = ['']
  for (const word of words) {
    const line = lines.at(-1)!
    if (line && line.length + word.length + 2 > 76) lines.push(word)
    else lines[lines.length - 1] = line ? `${line}, ${word}` : word
  }
  return lines.map((line, index) => `  ${line}${index < lines.length - 1 ? ',' : ''}`).join('\n')
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function fail(text: string): never {
  p.cancel(text)
  process.exit(1)
}

await main().catch((error) => fail(message(error)))
