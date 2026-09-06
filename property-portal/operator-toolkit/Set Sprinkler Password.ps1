param(
  [string]$PiHost = "property-portal.local",
  [string]$KeyPath = "$env:USERPROFILE\.ssh\property_portal_ed25519"
)

if (-not (Test-Path $KeyPath)) { throw "Pi SSH key was not found at $KeyPath." }

$securePassword = Read-Host "Sprinkler controller password" -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)

try {
  $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  if ([string]::IsNullOrWhiteSpace($password) -or $password -match "[`r`n]") {
    throw "The password must not be empty or contain line breaks."
  }

  $python = @'
import os
import re

path = os.path.expanduser("~/property-portal/.env")
password = os.read(0, 4096).decode("utf-8").rstrip("\r\n")
if not password or "\r" in password or "\n" in password:
    raise SystemExit("Invalid password input.")
with open(path, encoding="utf-8") as source:
    contents = source.read()
contents, count = re.subn(r"(?m)^SPRINKLER_PASSWORD=.*$", f"SPRINKLER_PASSWORD={password}", contents)
if count != 1:
    raise SystemExit("SPRINKLER_PASSWORD is missing from the Pi configuration.")
temporary = f"{path}.tmp"
with open(temporary, "w", encoding="utf-8") as destination:
    destination.write(contents)
os.chmod(temporary, 0o600)
os.replace(temporary, path)
'@
  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($python))
  $remote = "temporary=`$(mktemp); printf '%s' '$encoded' | base64 -d > `"`$temporary`"; python3 `"`$temporary`"; status=`$?; rm -f `"`$temporary`"; exit `$status"
  $password | & ssh.exe -i $KeyPath -o IdentitiesOnly=yes -o BatchMode=yes -o HostKeyAlias=192.168.12.204 "portal@$PiHost" $remote
  if ($LASTEXITCODE -ne 0) { throw "The password was not saved on the Pi." }

  & ssh.exe -i $KeyPath -o IdentitiesOnly=yes -o BatchMode=yes -o HostKeyAlias=192.168.12.204 "portal@$PiHost" `
    "cd ~/property-portal && docker compose up -d --force-recreate portal camera-bridge"
  if ($LASTEXITCODE -ne 0) { throw "The password was saved, but portal services did not restart." }
  Write-Host "Password saved only on the Pi. Portal services restarted."
}
finally {
  if ($pointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  }
}
