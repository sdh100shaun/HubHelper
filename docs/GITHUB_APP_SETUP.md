# GitHub App setup for HubHelper Copilot reports (DVSA)

## Why we need an App (not a PAT)

Fine-grained Personal Access Tokens return **403 "Resource not accessible by
personal access token"** on `GET /orgs/{org}/copilot/metrics/reports/*`. That's
the endpoint family that carries:

- Per-user chat turns, completions, acceptance rate
- Per-user IDE, model, language breakdown
- Per-user active days over a 28-day rolling window

A GitHub App installed on the `dvsa` organisation **can** call those endpoints.
HubHelper's auth layer (`src/services/github-auth.ts`) already supports App
auth transparently — once the env vars are set, every subcommand uses it
instead of the PAT.

## Permissions this App needs

All **organisation** permissions, all **read-only**. No account permissions,
no webhooks.

| Permission                                | Level | Why                                                   |
|-------------------------------------------|-------|-------------------------------------------------------|
| Members                                   | Read  | Resolve `login` → `user_id`                           |
| Metadata                                  | Read  | Required default                                      |
| Organization administration               | Read  | Billing + settings endpoints                          |
| Organization Copilot seat management      | Read  | List seats and last-activity timestamps               |
| **GitHub Copilot metrics**                | Read  | **Unlocks the metrics API** — if this item appears as a separate toggle in the DVSA app-permissions UI, enable it. If it's not yet listed on the create-app form, the above four are sufficient as of GitHub's 2026-10 rollout and metrics access flows through *Organization administration* + *Copilot seat management* together. |

No `contents`, no `pull_requests`, no `actions`, no `administration` at
account level. No events subscribed.

A declarative copy of these permissions lives at
`scripts/github-app-manifest.json` — you can either paste it into the
"Register GitHub App from manifest" flow or use it as a checklist when
clicking through the UI.

## One-time setup (for a DVSA org admin)

**1. Go to the org App settings**

<https://github.com/organizations/dvsa/settings/apps/new>

**2. Fill in the basic details**

- **GitHub App name**: `HubHelper DVSA Reporter`
- **Homepage URL**: `https://github.com/sdh100shaun/HubHelper`
- **Webhook**: untick "Active"
- **Webhook URL**: leave or put `https://example.invalid/noop`

**3. Set the permissions**

Expand "Organization permissions" and set each row in the table above to **Read-only**.
Leave every other section (Repository permissions, Account permissions) as **No access**.

**4. "Where can this GitHub App be installed?"**

Pick **Only on this account** (restricts to `dvsa`).

**5. Click "Create GitHub App"**

GitHub takes you to the app's settings page. Note the **App ID** (a 7-digit
number near the top). This becomes `GITHUB_APP_ID`.

**6. Generate a private key**

Scroll to "Private keys" and click **Generate a private key**. GitHub
downloads a `.pem` file. Move it somewhere secure:

```
mkdir -p ~/.hubhelper
mv ~/Downloads/hubhelper-dvsa-reporter.*.private-key.pem ~/.hubhelper/dvsa-app.pem
chmod 600 ~/.hubhelper/dvsa-app.pem
```

**7. Install the app on `dvsa`**

Top-left of the app settings page, click **Install App** → **Install** next to
`dvsa`. On the install page, pick **All repositories** (or **Selected** —
doesn't matter, because none of HubHelper's Copilot endpoints are
repository-scoped; the install itself grants org-level read).

After installation, note the URL you're redirected to:

```
https://github.com/organizations/dvsa/settings/installations/<INSTALLATION_ID>
```

That `<INSTALLATION_ID>` becomes `GITHUB_APP_INSTALLATION_ID`.

**8. Hand the three values to whoever runs HubHelper**

- `GITHUB_APP_ID` — from step 5
- `GITHUB_APP_INSTALLATION_ID` — from step 7
- `~/.hubhelper/dvsa-app.pem` — from step 6 (the file path, not its contents)

**9. Verify before first use**

```
export GITHUB_APP_ID=…
export GITHUB_APP_INSTALLATION_ID=…
export GITHUB_APP_PRIVATE_KEY_PATH=~/.hubhelper/dvsa-app.pem
unset GITHUB_TOKEN  # make sure HubHelper picks the App path

node scripts/verify-github-app.mjs
```

The script probes each endpoint HubHelper needs and prints a status table. A
healthy install shows `200` on `/user`, `/orgs/dvsa`, `/copilot/billing`,
`/copilot/billing/seats`, **and** on `/copilot/metrics/reports/organization-1-day`.
If the metrics endpoint still 403s, re-check that *Organization Copilot seat
management* is Read and (if it appeared in step 3) that *GitHub Copilot
metrics* is Read — and give GitHub ~5 minutes for the permission to propagate.

## After setup — first real run

```
hubhelper copilot sync --org dvsa --from 2026-09-01 --to 2026-12-01
hubhelper copilot users --sort activity --limit 300 --format html \
    --reason "Weekly DVSA Copilot usage review (Sep-Dec 2026)" \
    --reason-code licence-review \
    --output reports/weekly/2026-11-29/dvsa-users-app.html
hubhelper copilot insights --org dvsa --from 2026-09-01 --to 2026-12-01 \
    > reports/weekly/2026-11-29/dvsa-insights-app.md
```

The leaderboard and insights will now carry the per-user feature numbers that
were missing in the PAT-based run. The budget-cap gap still stands — that
needs multi-user budgets configured in Copilot admin (orthogonal to this app
setup).

## Rotation / revocation

- **Rotate private key**: on the app's settings page, Generate a new private
  key, overwrite `~/.hubhelper/dvsa-app.pem`, delete the old key via the
  "Delete" link next to the retired fingerprint. Rotation is zero-downtime —
  HubHelper doesn't cache tokens across runs.
- **Revoke access entirely**: uninstall the app from
  `https://github.com/organizations/dvsa/settings/installations`. All existing
  installation tokens become invalid immediately.
- **Audit**: every HubHelper run that touches named data writes to the
  `access_log` / `access_batch` tables. `hubhelper copilot db access-log`
  prints the trail; combine with GitHub's own app-installed audit log for a
  two-source trail.
