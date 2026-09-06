# Property Portal Tools

This folder is the Windows operator toolkit for the Raspberry Pi Property Portal.
Run the `.ps1` helpers from this folder or use the matching shortcuts.

## Tools

| Tool | Purpose |
| --- | --- |
| `Open Property Portal.ps1` | Opens the current Pi portal URL in a browser. |
| `Open Property Portal Screen.ps1` | Mirrors and controls the actual Pi touchscreen through an SSH tunnel and TigerVNC. |
| `Set Sprinkler Password.ps1` | Prompts securely and saves the controller password only in the Pi's ignored `.env`. |
| `Backup Property Portal.ps1` | Creates and verifies an immediate Pi backup. |
| `Restore Property Portal.ps1` | Lists backups and starts an intentional restore. |
| `Portal Diagnostics.ps1` | Reports portal, camera, backup timer, and sprinkler health without starting a zone. |
| `Start Property Portal Agent.ps1` | Creates and starts the local Ollama maintenance assistant. |

Read `Portal Operations.md` before a recovery operation.

## Security

- The toolkit never stores a sprinkler or NVR password on Windows.
- Pi SSH uses `%USERPROFILE%\.ssh\property_portal_ed25519`.
- Camera access remains Pi-local; it is not opened to the LAN or Internet.
- Do not approve a sprinkler run unless physically ready to observe the zone.
