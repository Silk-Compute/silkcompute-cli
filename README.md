# silkcompute

Add Silk Compute's uncensored models to your coding agents with one command.

```sh
npx silkcompute
```

It finds the coding agents on your computer and asks before changing anything. It uses `SILK_API_KEY` if set, or asks for your key and offers to save it for new terminals.

Plain `claude` and `codex` keep their models and settings. `claude-silk` runs your Claude Code setup on Silk Compute's models, and `codex --profile silk` runs Codex on them. Every other tool keeps its existing providers and default model.

Create an API key at [platform.silkcompute.com/api-keys](https://platform.silkcompute.com/api-keys). Read the full guide at [silkcompute.com/docs/cli](https://silkcompute.com/docs/cli).

## Commands

```sh
npx silkcompute                  # set up installed coding agents
npx silkcompute add codex zed    # set up specific agents
npx silkcompute update           # add new models and remove retired ones
npx silkcompute remove codex     # remove Silk Compute from one agent
npx silkcompute remove           # remove Silk Compute from all agents
npx silkcompute list             # show installed agents, API key, and models
npx silkcompute models           # list active models and prices
npx silkcompute --dry-run        # preview changes without editing any files
```

Add `--standard` to include standard models, `--model <id>` to set the default model, or `--yes` to skip prompts. `update` remembers those choices.

## Supported agents

| Agent | Start with |
| --- | --- |
| Claude Code | `claude-silk` |
| Codex | `codex --profile silk` |
| OpenCode | `opencode` |
| Pi | `pi` |
| GitHub Copilot | `copilot`, or VS Code's model picker |
| Hermes Agent | `hermes` |
| Oh My Pi | `omp --model silkcompute/<model>` |
| DeepSeek Harness | The desktop app or `dsh web` |
| OpenClaw | `openclaw` |

It also supports Zed, Kimi Code CLI, Qwen Code, Cline, Kilo Code, CodeBuddy, Grok Build, Mistral Vibe, Command Code, MiniMax Code, Droid, OpenHands, Goose, Crush, LLM, Junie, gptme, Nanocoder, Xum, and fx. See [silkcompute.com/docs/cli](https://silkcompute.com/docs/cli#supported-agents) for every config file and start command.

## Manual setup

Cursor, Warp, Amp, Trae, Letta Code, ForgeCode, Qoder, ZCode, Dexto, JetBrains AI Assistant, Xcode, and AiderDesk keep custom models inside their own settings screens. Run `npx silkcompute add cursor`, or any of those names, to print step-by-step instructions with today's models filled in without changing any files.

## Requirements

The CLI runs on macOS, Linux, and Windows and needs Node.js 20.12 or newer.
