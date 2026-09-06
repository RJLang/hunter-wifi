param(
  [string]$PiHost = "192.168.12.204",
  [string]$KeyPath = "$env:USERPROFILE\.ssh\property_portal_ed25519"
)

$viewer = "C:\Program Files\TigerVNC\vncviewer.exe"

if (-not (Test-Path -LiteralPath $viewer)) {
  throw "TigerVNC Viewer is not installed at $viewer."
}
if (-not (Test-Path -LiteralPath $KeyPath)) {
  throw "Pi SSH key was not found at $KeyPath."
}

if (-not (Test-NetConnection -ComputerName 127.0.0.1 -Port 5900 -InformationLevel Quiet)) {
  Start-Process -FilePath "ssh.exe" -ArgumentList @(
    "-i", $KeyPath,
    "-o", "IdentitiesOnly=yes",
    "-o", "BatchMode=yes",
    "-o", "ExitOnForwardFailure=yes",
    "-o", "StrictHostKeyChecking=yes",
    "-N",
    "-L", "5900:127.0.0.1:5900",
    "portal@$PiHost"
  ) -WindowStyle Hidden
  Start-Sleep -Seconds 2
}

Start-Process -FilePath $viewer -ArgumentList "127.0.0.1:5900"
