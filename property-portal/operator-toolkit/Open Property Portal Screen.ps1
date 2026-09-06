param(
  [string]$PiHost = "property-portal.local",
  [string]$KeyPath = "$env:USERPROFILE\.ssh\property_portal_ed25519"
)

$viewer = "C:\Program Files\TigerVNC\vncviewer.exe"
if (-not (Test-Path $viewer)) { throw "TigerVNC Viewer is not installed at $viewer." }
if (-not (Test-Path $KeyPath)) { throw "Pi SSH key was not found at $KeyPath." }

if (-not (Test-NetConnection 127.0.0.1 -Port 5900 -InformationLevel Quiet)) {
  Start-Process ssh.exe -ArgumentList @(
    "-i", $KeyPath, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes",
    "-o", "ExitOnForwardFailure=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "HostKeyAlias=192.168.12.204", "-N", "-L", "5900:127.0.0.1:5900",
    "portal@$PiHost"
  ) -WindowStyle Hidden
  $deadline = (Get-Date).AddSeconds(15)
  do {
    Start-Sleep -Milliseconds 500
    $ready = Test-NetConnection 127.0.0.1 -Port 5900 -InformationLevel Quiet
  } until ($ready -or (Get-Date) -ge $deadline)
  if (-not $ready) { throw "Could not connect to the Pi screen. Wait for Pi startup, then retry." }
}
Start-Process $viewer -ArgumentList "127.0.0.1:5900"
