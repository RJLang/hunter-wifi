$key = "$env:USERPROFILE\.ssh\property_portal_ed25519"
$ip = & ssh.exe -i $key -o IdentitiesOnly=yes -o BatchMode=yes -o HostKeyAlias=192.168.12.204 `
  portal@property-portal.local "hostname -I | awk '{print `$1}'"
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($ip)) { throw "Could not determine the Pi's current LAN address." }
Start-Process "http://$($ip.Trim())/"
