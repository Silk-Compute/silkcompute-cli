#!/usr/bin/env bash
# Installs the agents named, or every one with a command-line tool here, the
# way each one's own docs say. Batches npm packages and runs independent
# installers in parallel while keeping bash 3.2 compatibility (macOS). One that
# fails to install is left out, and said so. The ids that installed go to
# $LIVE_OUT/installed.txt.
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

wanted() {
  [ -z "$want" ] || [[ ",$want," == *",$1,"* ]]
}

# Runs one install command in its own shell with no input, for ten minutes at
# most, writing output to $out/install-$2.log (cut at 20 MB in case it loops).
run_limited() {
  local script=$1 log="$out/install-$2.log"
  (
    set -m
    { bash -c "$script" < /dev/null 2>&1 | head -c 20000000 > "$log"; } &
    local pid=$! rc
    # Job control gives the install a process group of its own, so all of it stops.
    ( sleep 600 && kill -9 -- "-$pid" 2> /dev/null ) &
    local watcher=$!
    wait "$pid"
    rc=$?
    kill "$watcher" 2> /dev/null
    wait "$watcher" 2> /dev/null
    exit "$rc"
  )
}

# Track selected agents in declaration order for reporting: "id|command|label"
selected=()
npm_ids=()
npm_cmds=()
npm_pkgs=()
uv_ids=()
uv_cmds=()
uv_scripts=()
curl_ids=()
curl_cmds=()
curl_scripts=()
npm_post_ids=()
npm_post_cmds=()
npm_post_scripts=()

add_npm() {
  local id=$1 cmd=$2 pkg=$3
  wanted "$id" || return 0
  selected+=("$id|$cmd|npm install -g $pkg")
  npm_ids+=("$id")
  npm_cmds+=("$cmd")
  npm_pkgs+=("$pkg")
}

add_npm_post() {
  local id=$1 cmd=$2 script=$3
  wanted "$id" || return 0
  selected+=("$id|$cmd|$script")
  npm_post_ids+=("$id")
  npm_post_cmds+=("$cmd")
  npm_post_scripts+=("$script")
}

add_uv() {
  local id=$1 cmd=$2 script=$3
  wanted "$id" || return 0
  selected+=("$id|$cmd|$script")
  uv_ids+=("$id")
  uv_cmds+=("$cmd")
  uv_scripts+=("$script")
}

add_curl() {
  local id=$1 cmd=$2 script=$3
  wanted "$id" || return 0
  selected+=("$id|$cmd|$script")
  curl_ids+=("$id")
  curl_cmds+=("$cmd")
  curl_scripts+=("$script")
}

add_curl claude-code claude 'curl -fsSL https://claude.ai/install.sh | bash'
add_npm codex codex '@openai/codex'
add_npm opencode opencode '@opencode/cli'
add_npm github-copilot copilot '@github/copilot'
add_npm cline cline 'cline'
add_npm kilo kilo '@kilocode/cli'
add_curl mistral-vibe vibe 'curl -LsSf https://mistral.ai/vibe/install.sh | bash'
add_curl goose goose 'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash'
add_npm crush crush '@charmland/crush'
add_npm qwen-code qwen '@qwen-code/qwen-code@latest'
add_curl droid droid 'curl -fsSL https://app.factory.ai/cli | sh'
add_curl kimi-code-cli kimi 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash'
add_curl grok grok 'curl -fsSL https://x.ai/cli/unified/install.sh | bash'
add_curl junie junie 'curl -fsSL https://junie.jetbrains.com/install.sh | bash'
add_npm codebuddy codebuddy '@tencent-ai/codebuddy-code'
add_npm_post pi pi 'npm install -g --ignore-scripts --no-audit --no-fund @earendil-works/pi-coding-agent'
add_curl oh-my-pi omp 'curl -fsSL https://omp.sh/install | sh'
# Its PyPI package, the other install its docs give: the binary from
# install.openhands.dev bundles a libtinfo that breaks the runner's tmux. Its
# SDK imports authlib without asking for it, so that goes in too.
add_uv openhands openhands 'uv tool install openhands --python 3.12 --with authlib'
add_npm_post openclaw openclaw "curl -fsSL --proto '=https' --tlsv1.2 https://openclaw.ai/install.sh | bash -s -- --no-onboard --no-prompt"
add_uv gptme gptme 'uv tool install gptme'
add_uv llm llm 'uv tool install llm'
add_npm minimax-code mcode '@minimax-ai/code'
add_npm nanocoder nanocoder '@nanocollective/nanocoder'
add_npm mux xum '@coder/xum'
add_curl fx fx 'curl -fsSL https://fx.sh/setup.sh | bash'
add_npm command-code cmd 'command-code@latest'
add_curl hermes hermes 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --non-interactive --skip-browser --skip-computer-use --no-gateway-service'

# Install uv once upfront if any uv-using agent is selected so parallel lanes don't race on it.
need_uv=0
if [ "${#uv_ids[@]}" -gt 0 ]; then need_uv=1; fi
for id in mistral-vibe kimi-code-cli hermes; do
  if wanted "$id"; then need_uv=1; fi
done
if [ "$need_uv" -eq 1 ] && ! command -v uv > /dev/null; then
  echo "::group::uv"
  run_limited 'curl -LsSf https://astral.sh/uv/install.sh | sh' uv
  tail -c 2000 "$out/install-uv.log"
  echo "::endgroup::"
  hash -r
fi

# Lane 1: batch all standard npm packages into one npm install -g, with per-package fallback,
# followed by special npm-touching installers (pi, openclaw).
run_npm_lane() {
  if [ "${#npm_pkgs[@]}" -gt 0 ]; then
    local batch_cmd="npm install -g --no-audit --no-fund ${npm_pkgs[*]}"
    if run_limited "$batch_cmd" npm-batch; then
      for id in "${npm_ids[@]}"; do
        cp "$out/install-npm-batch.log" "$out/install-$id.log" 2> /dev/null || true
      done
    else
      # One bad package shouldn't stop the rest: retry only the missing ones individually.
      hash -r
      local i
      for i in "${!npm_ids[@]}"; do
        if ! command -v "${npm_cmds[$i]}" > /dev/null; then
          run_limited "npm install -g --no-audit --no-fund ${npm_pkgs[$i]}" "${npm_ids[$i]}" || true
        else
          cp "$out/install-npm-batch.log" "$out/install-${npm_ids[$i]}.log" 2> /dev/null || true
        fi
      done
    fi
  fi
  local i
  for i in "${!npm_post_ids[@]}"; do
    run_limited "${npm_post_scripts[$i]}" "${npm_post_ids[$i]}" || true
  done
}

# Lane 2: uv tool installs (concurrent, uv locks its own cache and writes isolated tool venvs).
run_uv_lane() {
  local pids=() i
  for i in "${!uv_ids[@]}"; do
    run_limited "${uv_scripts[$i]}" "${uv_ids[$i]}" &
    pids+=($!)
  done
  local p
  for p in "${pids[@]}"; do wait "$p" 2> /dev/null || true; done
}

# Lane 3: standalone curl installers (bounded concurrency of 4, bash 3.2 safe).
run_curl_lane() {
  local max_jobs=4 pids=() i
  for i in "${!curl_ids[@]}"; do
    run_limited "${curl_scripts[$i]}" "${curl_ids[$i]}" &
    pids+=($!)
    while [ "${#pids[@]}" -ge "$max_jobs" ]; do
      local next=() p
      for p in "${pids[@]}"; do
        if kill -0 "$p" 2> /dev/null; then
          next+=("$p")
        else
          wait "$p" 2> /dev/null || true
        fi
      done
      pids=("${next[@]}")
      [ "${#pids[@]}" -ge "$max_jobs" ] && sleep 0.5
    done
  done
  local p
  for p in "${pids[@]}"; do wait "$p" 2> /dev/null || true; done
}

lane_pids=()
if [ "${#npm_pkgs[@]}" -gt 0 ] || [ "${#npm_post_ids[@]}" -gt 0 ]; then
  run_npm_lane &
  lane_pids+=($!)
fi
if [ "${#uv_ids[@]}" -gt 0 ]; then
  run_uv_lane &
  lane_pids+=($!)
fi
if [ "${#curl_ids[@]}" -gt 0 ]; then
  run_curl_lane &
  lane_pids+=($!)
fi
for p in "${lane_pids[@]}"; do wait "$p" 2> /dev/null || true; done

hash -r
for entry in "${selected[@]}"; do
  IFS='|' read -r id command label <<< "$entry"
  echo "::group::$id"
  echo "\$ $label"
  [ -f "$out/install-$id.log" ] && tail -c 3000 "$out/install-$id.log"
  if command -v "$command" > /dev/null; then
    ok+=("$id")
    echo "$id: $(command -v "$command") $("$command" --version < /dev/null 2>&1 | head -1)"
  else
    failed+=("$id")
    echo "::warning::$id did not install: no $command on PATH"
  fi
  echo "::endgroup::"
done

echo "disk: $(df -h "$HOME" | tail -1)"
(IFS=,; echo "${ok[*]}") > "$out/installed.txt"
(IFS=,; echo "${failed[*]:-}") > "$out/install-failed.txt"
echo "installed: ${ok[*]}"
echo "failed: ${failed[*]:-none}"
