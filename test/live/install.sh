#!/usr/bin/env bash
# Installs the agents named, or every one with a command-line tool here, the
# way each one's own docs say, one at a time. One that fails to install is
# left out, and said so. The ids that installed go to $LIVE_OUT/installed.txt.
#
#   bash test/live/install.sh [ids, comma separated]

set -m
out=${LIVE_OUT:-live-out}
mkdir -p "$out"
want=${1:-}
ok=()
failed=()

# Where the installers put their commands.
for dir in "$HOME/.local/bin" "$HOME/.kimi-code/bin" "$HOME/.grok/bin" "$HOME/.hermes/bin" "$HOME/.openclaw/bin" "$HOME/.npm-global/bin"; do
  export PATH="$dir:$PATH"
  [ -n "${GITHUB_PATH:-}" ] && echo "$dir" >> "$GITHUB_PATH"
done
export DISABLE_AUTOUPDATER=1 CONFIGURE=false FX_AUTO_UPGRADE=0

# Runs one install in its own shell with no input, for ten minutes at most.
# Its output goes to a file, cut at 20 MB in case it loops on a prompt, and
# the log shows the end of it.
limited() {
  local log="$out/install-$2.log"
  { bash -c "$1" < /dev/null 2>&1 | head -c 20000000 > "$log"; } &
  local pid=$! rc
  # Job control gives the install a process group of its own, so all of it stops.
  ( sleep 600 && kill -9 -- "-$pid" 2> /dev/null ) &
  local watcher=$!
  wait "$pid"
  rc=$?
  kill "$watcher" 2> /dev/null
  tail -c 3000 "$log"
  return $rc
}

install() {
  local id=$1 command=$2 script=$3
  if [ -n "$want" ] && [[ ",$want," != *",$id,"* ]]; then return; fi
  echo "::group::$id"
  echo "\$ $script"
  limited "$script" "$id"
  echo "disk: $(df -h "$HOME" | tail -1)"
  hash -r
  if command -v "$command" > /dev/null; then
    ok+=("$id")
    echo "$id: $(command -v "$command") $("$command" --version < /dev/null 2>&1 | head -1)"
  else
    failed+=("$id")
    echo "::warning::$id did not install: no $command on PATH"
  fi
  echo "::endgroup::"
}

uv_ready() {
  command -v uv > /dev/null || curl -LsSf https://astral.sh/uv/install.sh | sh
}

install claude-code claude 'curl -fsSL https://claude.ai/install.sh | bash'
install codex codex 'npm install -g @openai/codex'
install opencode opencode 'npm install -g @opencode/cli'
install github-copilot copilot 'npm install -g @github/copilot'
install cline cline 'npm install -g cline'
install kilo kilo 'npm install -g @kilocode/cli'
install mistral-vibe vibe 'curl -LsSf https://mistral.ai/vibe/install.sh | bash'
install goose goose 'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash'
install crush crush 'npm install -g @charmland/crush'
install qwen-code qwen 'npm install -g @qwen-code/qwen-code@latest'
install droid droid 'curl -fsSL https://app.factory.ai/cli | sh'
install kimi-code-cli kimi 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash'
install grok grok 'curl -fsSL https://x.ai/cli/unified/install.sh | bash'
install junie junie 'curl -fsSL https://junie.jetbrains.com/install.sh | bash'
install codebuddy codebuddy 'npm install -g @tencent-ai/codebuddy-code'
install pi pi 'npm install -g --ignore-scripts @earendil-works/pi-coding-agent'
install oh-my-pi omp 'curl -fsSL https://omp.sh/install | sh'
# Its PyPI package, the other install its docs give: the binary from
# install.openhands.dev bundles a libtinfo that breaks the runner's tmux. Its
# SDK imports authlib without asking for it, so that goes in too.
install openhands openhands "$(declare -f uv_ready); uv_ready && uv tool install openhands --python 3.12 --with authlib"
install openclaw openclaw "curl -fsSL --proto '=https' --tlsv1.2 https://openclaw.ai/install.sh | bash -s -- --no-onboard --no-prompt"
install gptme gptme "$(declare -f uv_ready); uv_ready && uv tool install gptme"
install llm llm "$(declare -f uv_ready); uv_ready && uv tool install llm"
install minimax-code mcode 'npm install -g @minimax-ai/code'
install nanocoder nanocoder 'npm install -g @nanocollective/nanocoder'
install mux xum 'npm install -g @coder/xum'
install fx fx 'curl -fsSL https://fx.sh/setup.sh | bash'
install command-code cmd 'npm install -g command-code@latest'
install hermes hermes 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --non-interactive --skip-browser --skip-computer-use --no-gateway-service'

(IFS=,; echo "${ok[*]}") > "$out/installed.txt"
(IFS=,; echo "${failed[*]:-}") > "$out/install-failed.txt"
echo "installed: ${ok[*]}"
echo "failed: ${failed[*]:-none}"
