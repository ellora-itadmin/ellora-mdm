# Runbook

All commands run from the repository root in PowerShell unless a folder is named.

## Everyday checks
```
npm run install:all     # first time only
npm run check           # worker + dashboard tests, dashboard type-check/build
npm run check:agent     # agent unit tests (update signature checks), needs the .NET 8 SDK
```

## Deploy the API (worker)
1. Apply new database migrations first: `cd worker; npx wrangler d1 migrations apply ellora-mdm-db --remote`
2. `npx wrangler deploy`
3. Check: `https://ellora-mdm-api.it-admin-cf1.workers.dev/api/health` and `/api/health/ready` both return `ok: true`.

Migrations are additive and run before the code that needs them. Never edit an applied migration; add a new file.
The GitHub "Deploy" workflow does the same three steps after the tests pass (needs the `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` secrets and a reviewer on the `production` environment).

## Deploy the dashboard
Always from the administrator's machine, because the dashboard also serves the signed agent package:
```
cd web
npm run build
npx wrangler deploy
```
`web/public/agent-update/` must hold the current signed package (step 2 below) before you build, or the published update disappears.

## The update-signing key
Agent updates are accepted only if `manifest.json` is signed with the ECDSA P-256 key at
`%USERPROFILE%\.ellora-mdm\update-signing-key.pem`. Its public half is built into the agent (`Updater.cs`).
- **Back it up now** to an offline place (an encrypted USB drive in the office safe, or the company password manager).
  If it is lost, laptops will refuse every future update until someone reinstalls the agent by hand on each one.
- Never commit it, email it, or copy it to a shared drive. If it may have leaked, generate a new key, put the new public
  key in `Updater.cs`, release that agent version (signed with the OLD key), then sign later releases with the new one.

## Release a new agent version
1. Raise `AgentVersion` in `desktop-agent/AgentCore.cs` (format `YYYY.M.D.N`; it must be higher than the last release,
   the agent refuses downgrades).
2. `./scripts/package-agent.ps1`: builds `dist/ElloraMdmAgent.exe`, writes the chunks and `manifest.json` to
   `web/public/agent-update/` and signs the manifest (`manifest.sig`).
3. Rebuild and deploy the dashboard (above). The Devices page reads the published version from the manifest, so there
   is no version number to edit in the dashboard.
4. **Pilot first.** On the Devices page (super admin only) press **Roll out update**, choose *Pilot devices*, tick 2 or 3
   laptops that are online, and queue. Wait until they report the new version and stay online for 15 minutes.
5. Then press **Roll out update** again and choose *All outdated devices*. Offline laptops take it when they next come online.
6. **Pause** at any time with *Pause rollout* (cancels every update not yet picked up). Laptops that already installed the
   update keep it; a laptop whose new version does not report within 5 minutes restores the previous build by itself.
7. Give new laptops `dist\ElloraMdmAgent.exe` (run once as administrator), or use a company enrollment key for silent installs:
   `ElloraMdmAgent.exe --enroll EK-XXXXX-...` (create keys under Devices > Enrollment keys; they expire in 1 to 30 days).

Agents older than 2026.12.14.1 cannot run Wipe or Lost mode and do not report security settings; the dashboard greys
these out until the laptop is updated.

## Rollback
- API/dashboard: `npx wrangler rollback` in `worker/` or `web/` restores the previous version.
- Agent: the agent refuses downgrades, so release the previous source under a NEW higher version number and roll it out.

## Retire, delete, re-enroll
- **Retire** (Devices list or device page) stops management: its token stops working, pending commands are cancelled,
  and the agent removes itself at its next check-in. The record stays for asset history.
- **Delete record** is offered only for retired, wiped or never-enrolled devices and removes all history.
- To re-enroll a laptop, add it again (new one-time code, valid 72 hours) or use an enrollment key.

## Signing everyone out
- One user: disable them, or reset their password (Users page). Their sessions end immediately.
- Everyone: `cd worker; npx wrangler secret put JWT_SECRET` with a new random value.

## Locked out of sign-in
Sign-in is throttled after 5 wrong passwords from one network (15 minutes), never locked per account, so another network
always works. A super admin can press **Unlock** on the Users page. Keep a second super admin as a break-glass account.
If every super admin is lost: `cd worker; npm run create-admin` (asks before writing to the live database).

## Laptops showing "Silent for N days"
The agent is not running there (laptop off, old user-level agent, or removed). Ask the user to run `ElloraMdmAgent.exe` once
as administrator. A laptop whose token is rejected keeps retrying for 3 days before it removes itself, so a server mistake
cannot uninstall the fleet; only Retire or Delete removes it at once.

## Logs and alerts
- `npx wrangler tail ellora-mdm-api` shows JSON lines with `requestId`, `path`, `status`, `ms`. Errors returned to the
  dashboard include the same `requestId`.
- Optional Teams alerts for wipes, compliance failures and offline devices: create an incoming webhook in the IT channel,
  then `cd worker; npx wrangler secret put TEAMS_WEBHOOK_URL`.
