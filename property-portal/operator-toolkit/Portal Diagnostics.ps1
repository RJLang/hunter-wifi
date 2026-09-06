$key = "$env:USERPROFILE\.ssh\property_portal_ed25519"
& ssh.exe -i $key -o IdentitiesOnly=yes -o BatchMode=yes -o HostKeyAlias=192.168.12.204 `
  portal@property-portal.local "cd ~/property-portal && docker compose ps && systemctl --user is-active property-portal-backup.timer && curl --fail --silent http://127.0.0.1:8000/api/status && curl --fail --silent http://127.0.0.1:8090/status >/dev/null && echo 'Camera bridge: healthy'"
if ($LASTEXITCODE -ne 0) { throw "One or more portal checks failed; review the output above." }
