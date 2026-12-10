# Installs the agents named, or every one with a command-line tool on
# Windows, the way each one's own docs say. Batches npm packages and runs
# npm, uv, and curl installers in parallel lanes. One that fails to install is
# left out, and said so. The ids that installed go to $env:LIVE_OUT\installed.txt.
#
#   ./test/live/install.ps1 -Agents "codex,claude-code"

param([string]$Agents = '')

$ErrorActionPreference = 'Continue'
$out = if ($env:LIVE_OUT) { $env:LIVE_OUT } else { 'live-out' }
New-Item -ItemType Directory -Force $out | Out-Null
$want = @($Agents -split '[,\s]+' | Where-Object { $_ })
$ok = @()
$failed = @()

# Where the installers put their commands.
$dirs = @(
  "$HOME\.local\bin", "$HOME\bin", "$HOME\.kimi-code\bin", "$HOME\.grok\bin",
  "$env:LOCALAPPDATA\hermes\bin"
)
foreach ($dir in $dirs) {
  $env:PATH = "$dir;$env:PATH"
  if ($env:GITHUB_PATH) { Add-Content -Path $env:GITHUB_PATH -Value $dir }
}
$env:DISABLE_AUTOUPDATER = '1'
$env:CONFIGURE = 'false'
$env:ADD_TO_PATH = '1'

function IsWanted([string]$id) {
  return (-not $want.Count) -or ($want -contains $id)
}

function Start-Limited([string]$name, [string]$script) {
  $file = Join-Path ([IO.Path]::GetTempPath()) "install-$name.ps1"
  $log = Join-Path $out "install-$name.log"
  Set-Content -Path $file -Value $script -Encoding utf8
  $proc = Start-Process pwsh -ArgumentList '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $file `
    -NoNewWindow -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
  return [pscustomobject]@{ Name = $name; Proc = $proc; Log = $log; Started = Get-Date }
}

function Wait-Limited($job, [int]$timeoutMs = 600000) {
  if (-not $job.Proc.WaitForExit($timeoutMs)) {
    taskkill /T /F /PID $job.Proc.Id | Out-Null
    Add-Content -Path "$($job.Log).err" -Value "`nkilled after $([int]($timeoutMs / 60000)) minutes"
  }
}

function Sync-UserPath {
  foreach ($dir in ([Environment]::GetEnvironmentVariable('Path', 'User') -split ';' | Where-Object { $_ })) {
    if (($env:PATH -split ';') -notcontains $dir) {
      $env:PATH = "$dir;$env:PATH"
      if ($env:GITHUB_PATH) { Add-Content -Path $env:GITHUB_PATH -Value $dir }
    }
  }
}

$selected = [System.Collections.Generic.List[object]]::new()
$npmItems = [System.Collections.Generic.List[object]]::new()
$npmPost = [System.Collections.Generic.List[object]]::new()
$uvItems = [System.Collections.Generic.List[object]]::new()
$curlItems = [System.Collections.Generic.List[object]]::new()

function Add-Npm([string]$id, [string]$command, [string]$pkg) {
  if (-not (IsWanted $id)) { return }
  $item = [pscustomobject]@{ Id = $id; Command = $command; Pkg = $pkg; Label = "npm install -g $pkg" }
  $selected.Add($item)
  $npmItems.Add($item)
}

function Add-NpmPost([string]$id, [string]$command, [string]$script) {
  if (-not (IsWanted $id)) { return }
  $item = [pscustomobject]@{ Id = $id; Command = $command; Script = $script; Label = $script }
  $selected.Add($item)
  $npmPost.Add($item)
}

function Add-Uv([string]$id, [string]$command, [string]$script) {
  if (-not (IsWanted $id)) { return }
  $item = [pscustomobject]@{ Id = $id; Command = $command; Script = $script; Label = $script }
  $selected.Add($item)
  $uvItems.Add($item)
}

function Add-Curl([string]$id, [string]$command, [string]$script) {
  if (-not (IsWanted $id)) { return }
  $item = [pscustomobject]@{ Id = $id; Command = $command; Script = $script; Label = $script }
  $selected.Add($item)
  $curlItems.Add($item)
}

Add-Curl claude-code claude 'irm https://claude.ai/install.ps1 | iex'
Add-Npm codex codex '@openai/codex'
Add-Npm opencode opencode '@opencode/cli'
Add-Npm github-copilot copilot '@github/copilot'
Add-Npm cline cline 'cline'
Add-Npm kilo kilo '@kilocode/cli'
Add-Curl goose goose '$env:CONFIGURE = "false"; irm https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1 | iex'
Add-Npm crush crush '@charmland/crush'
Add-Npm qwen-code qwen '@qwen-code/qwen-code@latest'
Add-Curl droid droid 'irm https://app.factory.ai/cli/windows | iex'
Add-Curl kimi-code-cli kimi 'irm https://code.kimi.com/kimi-code/install.ps1 | iex'
Add-Curl grok grok 'irm https://x.ai/cli/unified/install.ps1 | iex'
Add-Curl junie junie "iex (irm 'https://junie.jetbrains.com/install.ps1')"
Add-Npm codebuddy codebuddy '@tencent-ai/codebuddy-code'
Add-NpmPost pi pi 'npm install -g --ignore-scripts --no-audit --no-fund @earendil-works/pi-coding-agent'
Add-Curl oh-my-pi omp 'irm https://omp.sh/install.ps1 | iex'
Add-Uv mistral-vibe vibe 'uv tool install mistral-vibe'
Add-NpmPost openclaw openclaw '& ([scriptblock]::Create((iwr -useb https://openclaw.ai/install.ps1))) -NoOnboard'
Add-Uv llm llm 'uv tool install llm'
Add-Npm minimax-code mcode '@minimax-ai/code'
Add-Npm nanocoder nanocoder '@nanocollective/nanocoder'
Add-Npm mux xum '@coder/xum'
Add-Npm command-code cmdc 'command-code@latest'
Add-Curl hermes hermes '& ([scriptblock]::Create((irm https://hermes-agent.nousresearch.com/install.ps1))) -NonInteractive -SkipBrowser -SkipComputerUse -NoGatewayService'

# Pre-install uv once if needed before starting background lanes.
$needUv = $uvItems.Count -gt 0 -or (IsWanted 'kimi-code-cli') -or (IsWanted 'hermes')
if ($needUv -and -not (Get-Command uv -ErrorAction SilentlyContinue)) {
  Write-Host "::group::uv"
  $uvJob = Start-Limited 'uv' 'irm https://astral.sh/uv/install.ps1 | iex'
  Wait-Limited $uvJob
  foreach ($part in @($uvJob.Log, "$($uvJob.Log).err")) {
    $text = Get-Content -Raw $part -ErrorAction SilentlyContinue
    if ($text) { Write-Host $text.Substring([Math]::Max(0, $text.Length - 2000)) }
  }
  Sync-UserPath
  Write-Host "::endgroup::"
}

# Lane 1 (background): batched npm install -g (with fallback) + npm-touching installers.
$npmLaneJob = $null
if ($npmItems.Count -gt 0 -or $npmPost.Count -gt 0) {
  $lines = [System.Collections.Generic.List[string]]::new()
  $lines.Add('$ErrorActionPreference = "Continue"')
  if ($npmItems.Count -gt 0) {
    $pkgs = ($npmItems | ForEach-Object { "'$($_.Pkg)'" }) -join ' '
    $lines.Add("npm install -g --no-audit --no-fund $pkgs")
    $lines.Add('if ($LASTEXITCODE -ne 0) {')
    foreach ($item in $npmItems) {
      $lines.Add("  if (-not (Get-Command '$($item.Command)' -ErrorAction SilentlyContinue)) { npm install -g --no-audit --no-fund '$($item.Pkg)' }")
    }
    $lines.Add('}')
  }
  foreach ($item in $npmPost) {
    $lines.Add($item.Script)
  }
  $npmLaneJob = Start-Limited 'npm-lane' ($lines -join "`n")
}

# Lane 2 (background): uv tool installs in parallel.
$uvJobs = @()
foreach ($item in $uvItems) {
  $uvJobs += Start-Limited $item.Id $item.Script
}

# Lane 3 (foreground, serialized to avoid HKCU\Environment PATH races): curl/irm installers.
foreach ($item in $curlItems) {
  $job = Start-Limited $item.Id $item.Script
  Wait-Limited $job
  Sync-UserPath
}

if ($npmLaneJob) {
  Wait-Limited $npmLaneJob 1200000
  foreach ($item in $npmItems) {
    Copy-Item $npmLaneJob.Log (Join-Path $out "install-$($item.Id).log") -ErrorAction SilentlyContinue
    Copy-Item "$($npmLaneJob.Log).err" (Join-Path $out "install-$($item.Id).log.err") -ErrorAction SilentlyContinue
  }
  foreach ($item in $npmPost) {
    Copy-Item $npmLaneJob.Log (Join-Path $out "install-$($item.Id).log") -ErrorAction SilentlyContinue
    Copy-Item "$($npmLaneJob.Log).err" (Join-Path $out "install-$($item.Id).log.err") -ErrorAction SilentlyContinue
  }
  Sync-UserPath
}

foreach ($job in $uvJobs) {
  Wait-Limited $job
}
Sync-UserPath

foreach ($item in $selected) {
  Write-Host "::group::$($item.Id)"
  Write-Host "> $($item.Label)"
  $log = Join-Path $out "install-$($item.Id).log"
  foreach ($part in @($log, "$log.err")) {
    $text = Get-Content -Raw $part -ErrorAction SilentlyContinue
    if ($text) { Write-Host $text.Substring([Math]::Max(0, $text.Length - 3000)) }
  }
  $found = Get-Command $item.Command -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) {
    $script:ok += $item.Id
    Write-Host "$($item.Id): $($found.Source)"
  } else {
    $script:failed += $item.Id
    Write-Host "::warning::$($item.Id) did not install: no $($item.Command) on PATH"
  }
  Write-Host "::endgroup::"
}

Set-Content -Path (Join-Path $out 'installed.txt') -Value ($ok -join ',')
Set-Content -Path (Join-Path $out 'install-failed.txt') -Value ($failed -join ',')
Write-Host "installed: $($ok -join ', ')"
Write-Host "failed: $(if ($failed.Count) { $failed -join ', ' } else { 'none' })"
exit 0
