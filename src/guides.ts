import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, readText } from './files.js'
import { apiUrl, keysUrl, type Model } from './models.js'

// Tools that take an OpenAI-compatible endpoint only in their own settings
// screen or command, with no file we can safely edit. For these, add prints
// the steps with today's models filled in, and writes nothing. The steps
// follow each tool's own docs as of December 2026.

export interface Guide {
  id: string
  name: string
  /** Found on this machine. */
  installed(): boolean
  /** The steps for these models, and what else to know. */
  steps(models: Model[], primary: Model): { steps: string[]; note?: string }
}

const mac = process.platform === 'darwin'
const windows = process.platform === 'win32'

const v1 = () => `${apiUrl}/v1`

/** The folder an app keeps its data in: Application Support, %APPDATA% or the XDG config folder. */
function appData(name: string) {
  if (mac) return join(home, 'Library', 'Application Support', name)
  if (windows) return join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), name)
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), name)
}

const localAppData = () => process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
/** Where a per-user Windows installer puts an app. */
const programs = (name: string) => join(localAppData(), 'Programs', name)

/** The app bundles in /Applications and ~/Applications whose names match. */
function macApps(match: RegExp) {
  if (!mac) return []
  return ['/Applications', join(home, 'Applications')].flatMap((dir) => {
    try {
      return readdirSync(dir)
        .filter((name) => match.test(name))
        .map((name) => join(dir, name))
    } catch {
      return []
    }
  })
}

/** A macOS app by its name, and by its bundle id when the name alone could be another app. */
function macApp(name: string, bundleId?: string) {
  return macApps(new RegExp(`^${name}\\.app$`)).some(
    (app) => !bundleId || plistValue(join(app, 'Contents', 'Info.plist'), 'CFBundleIdentifier') === bundleId,
  )
}

/** A string from an XML property list; null from a binary one. */
function plistValue(file: string, key: string) {
  return readText(file)?.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1] ?? null
}

/** The model ids, one a line, each with what the tool asks about it. */
function list(models: Model[], detail?: (model: Model) => string) {
  const width = Math.max(...models.map((model) => model.id.length))
  return models.map((model) => `  ${detail ? `${model.id.padEnd(width)}  ${detail(model)}` : model.id}`).join('\n')
}

const limits = (model: Model) => `context ${model.context}, max output ${model.maxOutput}`

/** A switch that is on for some models only: "on", "off", or the ones it's on for. */
function onFor(models: Model[], has: (model: Model) => boolean) {
  const yes = models.filter(has).map((model) => model.id)
  const no = models.filter((model) => !has(model)).map((model) => model.id)
  if (!no.length) return 'on'
  if (!yes.length) return 'off'
  return no.length <= yes.length ? `on, except for ${joined(no)}` : `on only for ${joined(yes)}`
}

const thinks = (model: Model) => model.efforts.some((level) => level !== 'none')

/** A command, kept on one line when the steps are wrapped. */
const command = (text: string) => text.replace(/ /g, '\u00a0')

function joined(items: string[]) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

export const guides: Guide[] = [
  {
    // Cursor's own docs no longer describe the override, but it is still a
    // setting of the app, which Cursor renamed Grok Build on 2026-11-30.
    id: 'cursor',
    name: 'Cursor',
    installed: () =>
      macApp('Cursor') ||
      macApp('Grok Build') ||
      onPath('cursor') ||
      existsSync(appData('Cursor')) ||
      (windows && existsSync(programs('cursor'))),
    steps: (models) => ({
      steps: [
        'Open Settings (Cmd/Ctrl+Shift+J), then Models. Since November 2026 the app is called Grok Build.',
        'Under API Keys, paste your key into OpenAI API Key and turn it on.',
        `Turn on Override OpenAI Base URL and enter ${v1()}`,
        `For each model, type its id in Add or search model, choose Add Custom Model, and turn it on:\n${list(models)}`,
        'Pick one in the chat model menu.',
      ],
      note: "While the override is on, most of Cursor's own models stop working. Turn it off to use them again.",
    }),
  },
  {
    // docs.warp.dev/agents/inference/custom-inference-endpoint. A `warp` on the
    // PATH and ~/.warp can be Warp's separate agent CLI, so only the app counts.
    id: 'warp',
    name: 'Warp',
    installed: () =>
      mac
        ? macApp('Warp') || macApp('WarpPreview')
        : windows
          ? existsSync(programs('Warp')) ||
            existsSync(join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Warp')) ||
            existsSync(join(localAppData(), 'warp', 'Warp'))
          : onPath('warp-terminal') || onPath('warp-terminal-preview') || existsSync(appData('warp-terminal')),
    steps: (models) => ({
      steps: [
        'Open Settings (Cmd+, on macOS, Ctrl+, elsewhere) and search for inference endpoint.',
        'Click Add custom model.',
        `API schema: OpenAI Chat Completions. Endpoint name: Silk Compute. Endpoint URL: ${v1()}. API key: your key.`,
        `Type a model id in Model name, with Add model for each other row, then click Add endpoint:\n${list(models)}`,
        "Pick the model in the agent's model picker, not Auto.",
      ],
      note: 'Warp keeps the key on this device. Teams of more than 10 need a Business or Enterprise plan.',
    }),
  },
  {
    // ampcode.com/docs/customize/model-routing. The connection lives in the
    // Amp account. Homebrew's `amp` is a text editor, so the binary alone
    // doesn't count.
    id: 'amp',
    name: 'Amp',
    installed: () =>
      ['settings.json', 'settings.jsonc'].some((name) =>
        existsSync(join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'amp', name)),
      ) ||
      existsSync(join(home, '.amp', 'bin')) ||
      macApp('Amp'),
    steps: (models) => ({
      steps: [
        'Open https://ampcode.com/settings/model-routing and choose Add Provider, then Custom URL.',
        `API format: chat-completions. Base URL: ${v1()}. API key: your key.`,
        `Click Refresh Models List, tick these models and save, then click Check Access:\n${list(models)}`,
        "Pick one under Other Models in Amp's model selector.",
      ],
      note: 'The connection is saved in your Amp account, and Amp calls Silk Compute from its servers.',
    }),
  },
  {
    // jetbrains.com/help/ai-assistant/use-custom-models.html. The models come
    // from the endpoint's list, so there is nothing to type. Any IDE's config
    // folder counts, since the plugin is one install away.
    id: 'jetbrains',
    name: 'JetBrains AI Assistant',
    installed: () => {
      try {
        const ide =
          /^(IntelliJIdea|IdeaIC|PyCharm|PyCharmCE|WebStorm|PhpStorm|GoLand|RubyMine|CLion|DataGrip|DataSpell|Rider|RustRover)\d{4}\.\d+$/
        return readdirSync(appData('JetBrains')).some((name) => ide.test(name))
      } catch {
        return false
      }
    },
    steps: (_models, primary) => ({
      steps: [
        'Install the AI Assistant plugin if needed, then open Settings | Tools | AI Assistant | Providers & API keys.',
        `Under Third-party AI providers, set Provider to OpenAI-compatible, URL to ${v1()} and API Key to your key.`,
        'Turn on Tool calling and click Test Connection.',
        `Under Models Assignment, choose ${primary.id} for Core features and Instant helpers, then click Apply.`,
        'In AI Chat, pick it or another Silk Compute model in the model selector.',
      ],
    }),
  },
  {
    // developer.apple.com/documentation/xcode/setting-up-coding-intelligence.
    // Xcode adds /v1 to the URL itself. Custom providers came with Xcode 26.
    id: 'xcode',
    name: 'Xcode',
    installed: () =>
      macApps(/^Xcode([-_ ].*)?\.app$/).some((app) => {
        const version = plistValue(join(app, 'Contents', 'version.plist'), 'CFBundleShortVersionString')
        return !version || Number.parseInt(version, 10) >= 26
      }),
    steps: (models) => ({
      steps: [
        'Open Xcode > Settings > Intelligence, click Add a Chat Provider (or Add a Model Provider) and choose Internet Hosted.',
        `URL: ${apiUrl}, without /v1. API Key: your key. API Key Header: x-api-key. Description: Silk Compute. Click Add.`,
        `Click Silk Compute and star the models you want:\n${list(models)}`,
        "Pick one in the coding assistant's model picker.",
      ],
      note: 'This needs Xcode 26 or later, on a Mac with Apple silicon and macOS 26.',
    }),
  },
  {
    // docs.trae.ai/ide/models. Trae CN is the same screen in Chinese.
    id: 'trae',
    name: 'Trae',
    installed: () =>
      macApp('Trae') ||
      macApp('Trae CN') ||
      existsSync(appData('Trae')) ||
      existsSync(appData('Trae CN')) ||
      (windows && (existsSync(programs('Trae')) || existsSync(programs('Trae CN')))),
    steps: (models) => ({
      steps: [
        'Open Settings (the gear, top right), then Models, and click Add Model.',
        `Choose Custom Model. API Format: OpenAI Chat Completions. Turn Full URL off and enter ${v1()} as the Custom Request URL.`,
        `Model ID: one of these. API Key: your key. Under Advanced Settings, keep Model Series on Default and set the context window to the model's:\n${list(models, limits)}`,
        'Click Add Model, once for each model you want, then pick one in the model list under the chat box.',
      ],
      note: 'Auto mode never uses custom models, so pick the model yourself. Trae CN works the same.',
    }),
  },
  {
    // docs.qoder.com/qoder/custom-models and /cli/custom-models: the Qoder app
    // and qodercli. The Qoder IDE has presets only, and used to be called
    // Qoder.app, so the app counts by its bundle id; ~/.qoder is shared by all three.
    id: 'qoder',
    name: 'Qoder',
    installed: () =>
      onPath('qodercli') ||
      onPath('qodercn') ||
      existsSync(join(home, '.qoder', 'bin', 'qodercli')) ||
      macApp('Qoder', 'com.qoder.app') ||
      macApp('Qoder CN', 'com.qodercn.app') ||
      (mac && existsSync(appData('com.qoder.app.stable'))),
    steps: (models) => {
      const context = models.every((model) => model.context === models[0].context)
      return {
        steps: [
          'In the Qoder app, open Settings > Models and click Add model. Provider: OpenAI Compatible, under Custom, then Chat Completions API.',
          `Base URL: ${v1()}. API key: your key. Model ID: the first of these, then Add Model ID for each other one:\n${list(models, context ? undefined : limits)}`,
          `${context ? `Context window: ${models[0].context}. ` : ''}Thinking: ${onFor(models, thinks)}. Vision: ${onFor(models, (model) => model.images)}. Click Validate and add model, then pick it in the chat.`,
          'In qodercli: /model, the Custom tab, Add custom model..., then OpenAI Compatible and the same fields.',
        ],
        note: 'Custom providers are not supported in Qoder IDE (use the Qoder app or qodercli). Qoder CN works the same with qodercn.',
      }
    },
  },
  {
    // zcode.z.ai/en/docs/configuration.
    id: 'zcode',
    name: 'ZCode',
    installed: () => existsSync(join(home, '.zcode')) || macApp('ZCode') || existsSync(appData('ZCode')),
    steps: (models) => ({
      steps: [
        'Open Settings, then Model settings. Click Add provider and choose Create custom provider, under Other.',
        `Name: Silk Compute. Base URL: ${v1()}. API format: Chat Completions. API key: your key.`,
        `Click Add model for each model, then its pencil to set Context window and Max output tokens:\n${list(models, limits)}`,
        "Turn the provider on, check a model with Test model (the plug icon), and pick it in the chat's model selector.",
      ],
    }),
  },
  {
    // hotovo/aider-desk docs-site/docs/configuration/providers.md. The models
    // come from the endpoint's list. `aiderdesk` is its npm build.
    id: 'aider-desk',
    name: 'AiderDesk',
    installed: () =>
      existsSync(process.env.AIDER_DESK_DATA_DIR?.trim() || appData('aider-desk')) ||
      macApp('aider-desk') ||
      onPath('aiderdesk'),
    steps: (_models, primary) => ({
      steps: [
        'Open the Model Library from the top bar, click Add Provider and choose OpenAI Compatible.',
        `Profile Name: Silk Compute. Provider ID: silkcompute. Base URL: ${v1()}. API Key: your key. Click Save.`,
        `Pick silkcompute/${primary.id} or another Silk Compute model in the model selector.`,
      ],
    }),
  },
  {
    // docs.letta.com/letta-code/models. The old Letta server also installed a
    // `letta` and used ~/.letta, so only files Letta Code writes count.
    id: 'letta-code',
    name: 'Letta Code',
    installed: () =>
      existsSync(join(home, '.letta', 'settings.json')) || existsSync(join(home, '.letta', 'lc-local-backend')),
    steps: (_models, primary) => ({
      steps: [
        'Start letta, type /connect and choose OpenAI-compatible API.',
        `Base URL: ${v1()}. API Key: your key.`,
        `Type /model and pick a model, such as ${primary.id}.`,
      ],
      note: "If you use Letta Cloud (the default), your API key is stored on Letta's servers.",
    }),
  },
  {
    // truffle-ai/dexto, its custom model wizard.
    id: 'dexto',
    name: 'Dexto',
    installed: () => onPath('dexto') || existsSync(join(home, '.dexto')),
    steps: (models) => ({
      steps: [
        `Start dexto and type /model. If it asks you to sign in first, run ${command('dexto login')}.`,
        'Press Tab to reach the Custom tab, choose Add custom model..., then OpenAI-Compatible.',
        `Model Name: a model id. API Base URL: ${v1()}. Max Input Tokens: its context size. API Key: your key.\n${list(models, (model) => `context ${model.context}`)}`,
        'Repeat for each model you want, then pick one in /model.',
      ],
    }),
  },
  {
    // tailcallhq/forgecode. Its `forge` shares a name with Foundry's, which
    // keeps to ~/.foundry, so only the files ForgeCode writes count.
    id: 'forgecode',
    name: 'ForgeCode',
    installed: () => {
      const dir = process.env.FORGE_CONFIG?.trim() || join(home, '.forge')
      return ['.forge.toml', '.credentials.json', '.forge.db'].some((name) => existsSync(join(dir, name)))
    },
    steps: (models) => ({
      steps: [
        `Run ${command('forge provider login openai_compatible')}`,
        `At OPENAI_URL enter ${v1()}, then paste your key.`,
        `Pick one of these models, then start forge:\n${list(models)}`,
      ],
      note: `To switch models later: ${command('forge config set model openai_compatible <model id>')}. Logging in replaces any other OpenAI-compatible provider set up in ForgeCode.`,
    }),
  },
]

/** The steps as printed: numbered, wrapped to fit a note, and how to find the key. */
export function guideText(guide: Guide, models: Model[], primary: Model, width = 74) {
  const { steps, note } = guide.steps(models, primary)
  const lines = steps.flatMap((step, index) =>
    step.split('\n').flatMap((line, at) => wrapped(at ? `   ${line}` : `${index + 1}. ${line}`, width)),
  )
  const end = [...(note ? [note] : []), `Get your Silk Compute API key at ${keysUrl}`]
  return [...lines, '', ...end.flatMap((line) => wrapped(line, width, ''))].join('\n').replace(/\u00a0/g, ' ')
}

/** A line broken at spaces to fit, the rest indented under its text; a word is never split. */
function wrapped(line: string, width: number, indent = ' '.repeat(line.match(/^ *(\d+\. )?/)![0].length)) {
  const out: string[] = []
  let current = ''
  for (const word of line.split(/(?<=\S) (?=\S)/)) {
    if (current && current.length + 1 + word.length > width) {
      out.push(current)
      current = indent + word
    } else current = current ? `${current} ${word}` : word
  }
  return [...out, current]
}
