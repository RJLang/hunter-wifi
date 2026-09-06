$ErrorActionPreference = "Stop"

$source = Join-Path (Split-Path -Parent $PSScriptRoot) "property-portal\operator-toolkit"
$destination = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Property Portal Tools"

if (-not (Test-Path $source)) { throw "Toolkit source is missing: $source" }
New-Item -ItemType Directory -Force $destination | Out-Null
Copy-Item (Join-Path $source "*") $destination -Recurse -Force

$shell = New-Object -ComObject WScript.Shell
$shortcutScripts = @{
  "Open Property Portal" = "Open Property Portal.ps1"
  "Property Portal Screen" = "Open Property Portal Screen.ps1"
  "Set Sprinkler Password" = "Set Sprinkler Password.ps1"
  "Backup Property Portal" = "Backup Property Portal.ps1"
  "Restore Property Portal" = "Restore Property Portal.ps1"
  "Portal Diagnostics" = "Portal Diagnostics.ps1"
  "Property Portal Agent" = "Start Property Portal Agent.ps1"
}

foreach ($name in $shortcutScripts.Keys) {
  $shortcut = $shell.CreateShortcut((Join-Path $destination "$name.lnk"))
  $shortcut.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
  $shortcut.Arguments = "-NoExit -NoProfile -ExecutionPolicy Bypass -File `"$destination\$($shortcutScripts[$name])`""
  $shortcut.WorkingDirectory = $destination
  $shortcut.IconLocation = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe,0"
  $shortcut.Save()
}

Write-Host "Installed Property Portal Tools at $destination"
