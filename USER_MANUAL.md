# Ellora MDM: User and Administrator Manual

Device management for Ellora EPC Pvt. Ltd. company laptops (Windows).

- **Dashboard:** https://ellora-mdm-web.it-admin-cf1.workers.dev
- **Privacy notice for staff:** https://ellora-mdm-web.it-admin-cf1.workers.dev/privacy
- There is no default login. The first super admin is created with `npm run create-admin` (see `docs/RUNBOOK.md`).

---

## 1. How it works

1. **The API** runs on Cloudflare Workers and keeps every device, policy, command and alert in a Cloudflare D1 database.
2. **The dashboard** is the website IT staff sign in to. It holds no data itself.
3. **The agent** (`ElloraMdmAgent.exe`) runs on each laptop as a SYSTEM task from boot, for every Windows user. It
   checks in about every 15 seconds, reports hardware, software and security settings, and carries out commands.

```
 [Laptop: ElloraMdmAgent] --check-in every 15 s--> [API on Cloudflare] <--HTTPS-- [Dashboard]
```

---

## 2. Signing in

Open the dashboard and sign in with the account the administrator gave you. At first sign-in you must choose your own
password (at least 10 characters). You stay signed in while you work, for at most 12 hours.

After 5 wrong passwords from one network, sign-in from that network pauses for 15 minutes. Your account is not locked:
a super admin can press **Unlock** on the Users page.

---

## 3. Enrolling a laptop

**One laptop:**
1. **Devices**, then **+ Add device**. Enter a name (e.g. `ELLORA-HR-01`) and the owner.
2. A one-time code is shown. It works once and expires after 72 hours (a new one can be issued from the device page).
3. On the laptop, run `ElloraMdmAgent.exe` (right-click, *Run as administrator*), enter the code and press Enroll.
   The device turns **Online** within a minute.

**Many laptops (silent install):**
1. **Devices**, then **Enrollment keys**. Create a key with a label and a validity of 1 to 30 days. Copy it: it is shown once.
2. Run on each laptop as administrator: `ElloraMdmAgent.exe --enroll EK-XXXXX-...`
   Each laptop appears under its own computer name. Revoke the key when the rollout is finished.

---

## 4. The device page

- **Hardware info:** serial number, Windows version, CPU, memory, system disk space, signed-in user, agent version.
- **Security and compliance:** BitLocker, firewall, Microsoft Defender, screen-lock timeout and local accounts without a
  password, with the reasons a laptop is non-compliant. Needs agent 2026.12.14.1 or newer.
- **Asset record:** owner, asset tag, purchase date, warranty end, notes, and the history of owners.
- **Location:** the city of the network the laptop uses. Approximate, not GPS.
- **Command history:** every command with who sent it and the result. It refreshes by itself while a command is on its way.

---

## 5. Remote actions

| Button | What happens on the laptop | Expires if offline |
|---|---|---|
| **Lock** | Locks the screen | 24 hours |
| **Restart** | Users get a 5-minute warning, then Windows restarts | 24 hours |
| **Fetch log** | The agent sends its recent log | 24 hours |
| **Reset password** | Sets a new password for a local Windows account; asks for your dashboard password | 1 hour |
| **Lost mode** | Locks every session and shows your message on the sign-in screen until you end it | 7 days |
| **Wipe** | Factory reset with Windows' built-in remote wipe. Erases everything. Asks you to type the device name and your password | 24 hours |
| **Retire** | Stops management; the agent removes itself; history is kept | - |

A command that the laptop has not picked up yet can be **cancelled** from the command history. Wipe and Lost mode need
agent 2026.12.14.1 or newer; the buttons are greyed out on older agents.

Microsoft-account and domain passwords cannot be reset this way: those users reset at account.microsoft.com or with
the domain administrator.

---

## 6. Policies and compliance

A policy sets the security baseline: BitLocker on the system drive, a password on every local account, and the longest
allowed idle time before the screen locks. Firewall and Defender are always checked. Assign policies from the device
page. Laptops are **checked, not forced**: a laptop that does not meet its policies is marked **Non-compliant** with
the exact reasons, and an alert is raised. Fix the setting on the laptop and it turns compliant on its next report.

---

## 7. Agent updates (super admin)

When a new agent version is published (see `docs/RUNBOOK.md`), the Devices page shows **Roll out update (N outdated)**.
1. Choose **Pilot devices**, tick two or three online laptops, and queue.
2. When they report the new version and stay online, roll out to **All outdated devices**.
3. **Pause rollout** cancels every update not picked up yet.

Laptops install only updates signed by Ellora, never an older version, and put the previous version back by
themselves if the new one fails to start.

---

## 8. Users, access and audit log (super admin)

**Create a user:** Users, then **+ New User**. Enter name and email, click Generate for a temporary password, choose
the role, and for a normal user tick the modules and sub-modules they may use. Copy the sign-in details shown once.

**Keep a second super admin** as a break-glass account. The last active super admin cannot be disabled or deleted.

**Change access later:** **Edit access**. **Disable** blocks sign-in and ends the user's sessions at once; so does
setting a new temporary password. **Unlock** clears sign-in throttling for that user.

**Audit Log:** who signed in, changed users, sent commands, rolled out updates, edited, retired or deleted devices.
Kept one year. Passwords are never recorded.

---

## 9. Troubleshooting

| Symptom | What to do |
|---|---|
| "Silent for N days" | The agent is not running. Ask the user to run `ElloraMdmAgent.exe` once as administrator. |
| "not admin" beside the agent version | Reset password and security checks need administrator rights; re-run the EXE as administrator. |
| Wipe or Lost mode greyed out | Roll out the latest agent to that laptop. |
| Enrollment code rejected | It was already used or is older than 72 hours. Issue a new code from the device page. |
| A laptop removed itself | It was retired or deleted, or its token was rejected for 3 days. Enroll it again. |

---

## 10. Limits

- Windows laptops only. macOS and Android appear in the device list for manual tracking but have no agent.
- Policies are checked and reported, not enforced on the laptop.
- The agent is not yet code-signed, so Windows SmartScreen may warn on first run.
