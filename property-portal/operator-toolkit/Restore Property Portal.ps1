$key = "$env:USERPROFILE\.ssh\property_portal_ed25519"
& ssh.exe -i $key -o IdentitiesOnly=yes -o BatchMode=yes -o HostKeyAlias=192.168.12.204 `
  portal@property-portal.local "find ~/property-portal-backups -maxdepth 1 -name 'property-portal-*.tar.gz' -printf '%f`n' | sort -r"
$archive = Read-Host "Enter an archive filename from the list above"
if ($archive -notmatch '^property-portal-[0-9]{8}T[0-9]{6}Z\.tar\.gz$') {
  throw "Invalid backup filename."
}
& ssh.exe -tt -i $key -o IdentitiesOnly=yes -o HostKeyAlias=192.168.12.204 `
  portal@property-portal.local "APP_DIR=~/property-portal ~/property-portal/scripts/restore.sh ~/property-portal-backups/$archive"
if ($LASTEXITCODE -ne 0) { throw "Restore did not complete." }
