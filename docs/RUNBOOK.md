# Runbook

All commands run from the repository root in PowerShell. Use `npx wrangler@4` (wrangler 4).

## Everyday checks
```
npm run install:all     # first time only
npm run check           # tests + dashboard type-check/build
```

## Deploy the API (worker)
1. Apply new database migrations first: `cd worker; npx wrangler@4 d1 migrations apply ellora-mdm-db --remote`
2. `npx wrangler@4 deploy`
3. Check: `https://ellora-mdm-api.it-admin-cf1.workers.dev/api/health` and `/api/health/ready` both return `ok: true`.

Migrations are additive and run before the code that needs them. Never edit an applied migration; add a new file.

## Deploy the dashboard
```
cd web
npm run build
npx wrangler@4 deploy
```

## Release a new agent version
1. Change `AgentVersion` in `desktop-agent/AgentCore.cs` and `CURRENT_AGENT_VERSION` in `web/src/pages/Devices.tsx` to the same value.
2. `./scripts/package-agent.ps1` (builds `dist/ElloraMdmAgent.exe`, writes chunks and `manifest.json`).
3. Rebuild and deploy the dashboard (the chunks are static assets, so the web app must be rebuilt AFTER step 2).
4. Verify the hosted package: download `/agent-update/manifest.json` and compare `sha256` with `Get-FileHash dist\ElloraMdmAgent.exe`.
5. In the dashboard press **Rollout Update**. Offline laptops take it when they next come online.
6. Give new laptops / stuck laptops `dist\ElloraMdmAgent.exe` (Run as administrator once).

## Rollback
- API/dashboard: `npx wrangler@4 rollback` in `worker/` or `web/` restores the previous version.
- Agent: re-package the previous source, deploy the web app, press Rollout Update. (The agent also rolls itself back if an update fails to start.)

## Laptops showing "Silent for N days"
The agent is not running there (laptop off, old user-level agent, or removed). Ask the user to run `ElloraMdmAgent.exe` once as administrator.

## Logs
`npx wrangler@4 tail ellora-mdm-api` shows JSON lines with `requestId`, `path`, `status`, `ms`. Errors returned to the dashboard include the same `requestId`.