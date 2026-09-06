$key = "$env:USERPROFILE\.ssh\property_portal_ed25519"
& ssh.exe -i $key -o IdentitiesOnly=yes -o BatchMode=yes -o HostKeyAlias=192.168.12.204 `
  portal@property-portal.local "~/property-portal/scripts/backup.sh"
if ($LASTEXITCODE -ne 0) { throw "Pi backup failed." }
