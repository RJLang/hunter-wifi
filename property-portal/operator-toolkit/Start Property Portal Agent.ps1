$toolRoot = Split-Path -Parent $PSCommandPath
$model = "property-portal-agent"
$endpoint = "http://127.0.0.1:11435"

if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
  throw "Ollama is not installed or not on PATH."
}
if (-not (Test-Path (Join-Path $toolRoot "Modelfile"))) {
  throw "The local agent Modelfile is missing."
}

$existing = & ollama list | Select-String -Quiet "^$model\s"
if (-not $existing) {
  Write-Host "Creating local $model model from qwen3:8b..."
  & ollama create $model -f (Join-Path $toolRoot "Modelfile")
  if ($LASTEXITCODE -ne 0) { throw "Could not create the local Property Portal agent." }
}

try {
  Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$endpoint/api/tags" | Out-Null
}
catch {
  $log = Join-Path $env:TEMP "property-portal-agent-vulkan.log"
  $ollama = (Get-Command ollama).Source
  $command = "set `"OLLAMA_HOST=127.0.0.1:11435`" && set `"OLLAMA_LLM_LIBRARY=vulkan`" && `"$ollama`" serve >> `"$log`" 2>&1"
  Start-Process $env:ComSpec -ArgumentList "/c", $command -WindowStyle Hidden
  $deadline = (Get-Date).AddSeconds(30)
  do {
    Start-Sleep -Milliseconds 500
    try {
      Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$endpoint/api/tags" | Out-Null
      $ready = $true
    }
    catch {
      $ready = $false
    }
  } until ($ready -or (Get-Date) -ge $deadline)
  if (-not $ready) {
    throw "The Vulkan Ollama service did not start. See $log."
  }
}

Write-Host "Property Portal Agent is local and GPU-accelerated through Vulkan. Never paste passwords, tokens, or SSH keys."
$messages = @(
  @{
    role = "user"
    content = "Introduce yourself in one sentence and state that you will not request secrets."
  }
)

while ($true) {
  $request = @{
    model = $model
    stream = $false
    options = @{ num_ctx = 4096; think = $false }
    messages = $messages
  } | ConvertTo-Json -Depth 8

  try {
    $response = Invoke-RestMethod -Uri "$endpoint/api/chat" `
      -Method Post -ContentType "application/json" -Body $request
  }
  catch {
    throw "The local Ollama agent could not respond: $($_.Exception.Message)"
  }

  Write-Host "`nAgent: $($response.message.content)`n"
  $messages += $response.message
  $prompt = Read-Host "You (Enter to exit)"
  if ([string]::IsNullOrWhiteSpace($prompt)) { break }
  $messages += @{ role = "user"; content = $prompt }
}
