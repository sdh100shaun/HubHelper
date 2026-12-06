# HubHelper Watch: Org Monitoring Plan

**Status:** Implemented (phases 1 and 2); roll-out pending
**Last Updated:** 2026-12-04

## Context

The existing `watch` command polls an organisation on an interval (see `WATCH_FEATURE_SPEC.md`), and `stream` polls the Events API (see `REALTIME_STREAM_PLAN.md`). This plan adds an event-driven webhook mode to `watch`, using GitHub App webhooks across multiple organisations.

Webhook mode sits alongside the current polling behaviour as a CLI option rather than replacing it: polling stays the default, and webhook mode is chosen with a flag (for example `hubhelper watch --mode webhook`).

## Summary

HubHelper gains a `watch` command that turns it from a point-in-time compliance scanner into a continuous monitor across multiple GitHub organisations. It listens to GitHub webhooks, spots changes to settings such as branch protection made by organisation owners, and alerts the team in Slack and Microsoft Teams.

Goals:

- Know within minutes when an organisation owner changes branch protection or rulesets, in any monitored organisation
- Reuse the existing GitHub App authentication, so one app installed per organisation covers everything
- Run the same logic as a hosted service and as a local CLI process
- Lay the groundwork for phase 2, where each change is checked against HubHelper policy

## Scope

Delivery is split into two phases, so alerts arrive early and compliance checking builds on a working event pipeline.

| Phase | Delivers | Out of scope |
| --- | --- | --- |
| 1. Alerts | Alert in Slack and Teams when an organisation owner changes branch protection or rulesets | Judging whether the change breaks policy |
| 2. Compliance | Re-run the HubHelper policy scan on the affected repository and say whether the change broke compliance | Automatic remediation |

Phase 2 reuses the existing scanner, aimed at the single repository that changed rather than the whole organisation.

## Architecture

Both modes feed the same event-handling core, so behaviour is identical on a laptop and in production.

```mermaid
flowchart TD
  orgs["GitHub organisations<br/>HubHelper GitHub App installed on each, one webhook"]
  hosted["Hosted mode<br/>API Gateway + Lambda"]
  local["Local mode<br/>hubhelper watch via WebSocket"]
  core["Shared core<br/>Verify signature · parse event · owner check · build alert"]
  slack["Slack<br/>Block Kit message"]
  teams["Microsoft Teams<br/>Adaptive Card"]
  phase2["Phase 2 scan<br/>HubHelper policy check"]
  orgs --> hosted
  orgs --> local
  hosted --> core
  local --> core
  core --> slack
  core --> teams
  core -.-> phase2
```

The dashed link is phase 2, added later without changing the entry points or notifiers.

## Local relay

Local mode receives events through HubHelper's own relay, an API Gateway WebSocket fed by the hosted receiver, so GitHub events never pass through third-party services such as smee.io.

1. The receiver Lambda verifies the webhook signature, then pushes the event to every open connection through the API Gateway management API.
2. `$connect` and `$disconnect` routes record and remove connection IDs in a DynamoDB table.
3. The `$connect` route is protected by an IAM or Lambda authoriser, so only approved developers can listen.
4. `hubhelper watch --mode webhook` opens the socket with the developer's AWS credentials and feeds events into the shared core.
5. API Gateway drops idle connections after about 10 minutes, so the client sends a heartbeat and reconnects automatically.

## Events and owner detection

The GitHub App subscribes to the events below, and every payload's `sender` is checked against that organisation's membership role.

| Event | Actions of interest | Why |
| --- | --- | --- |
| `branch_protection_rule` | created, edited, deleted | Classic branch protection changes |
| `repository_ruleset` | created, edited, deleted | Repository and organisation rulesets |
| `branch_protection_configuration` | enabled, disabled | Protection switched on or off for a repository |

Owner check:

1. Verify the `X-Hub-Signature-256` header against the app's webhook secret; reject anything that fails.
2. Read `organization.login` and `sender.login` from the payload.
3. Look up the sender's role in that organisation via the membership API; `admin` means owner.
4. Cache roles for a short period to stay well inside API rate limits.
5. Owner change → raise an alert; other senders → log only (configurable later).

## Alerting to Slack and Teams

One normalised alert is built per event, then sent through a notifier per channel, so adding a channel later means adding one adapter.

- **Alert content:** organisation, repository, branch or ruleset name, action, who made the change, time, and a link to the setting or audit log
- **Slack:** incoming webhook with a Block Kit message
- **Teams:** Workflows webhook with an Adaptive Card set up per channel from the post-when-a-webhook-request-is-received template; M365 admins may need to allow Workflows for the team (the older Office 365 connectors are being retired)
- **Routing:** config maps each organisation to its Slack and Teams destinations
- **Secrets:** webhook URLs and the app private key held in a secrets store, never in config files
- **Failures:** retry with backoff; a failed send is logged and never blocks the other channel

## Delivery plan

The work runs in order, each step usable on its own; no dates are set yet. Hosted mode comes before local mode because the local client listens on the relay that hosted mode deploys.

1. **Core event handler:** signature check, event parsing, owner lookup, normalised alert model, with unit tests from recorded payloads (`src/services/webhooks/`)
2. **Notifiers:** Slack and Teams adapters plus per-organisation routing config (`src/services/webhooks/notifiers/`, example in `config/alert-routing.example.yaml`)
3. **Hosted mode:** Lambda behind API Gateway, WebSocket API and DynamoDB connection table, secrets in a secrets store, deployed as infrastructure as code (`src/hosted/`, AWS SAM template in `infra/`)
4. **Local mode:** `hubhelper watch --mode webhook` running the core against events streamed over the WebSocket relay, leaving the existing polling mode unchanged (`src/services/webhook-watch.ts`, `src/services/webhooks/relay-client.ts`)
5. **Roll-out:** update the GitHub App's event subscriptions and permissions, install on each organisation, start with one and widen (runbook: `website/content/docs/features/webhook-monitoring.md`)
6. **Phase 2:** call the existing scanner for the changed repository and add a compliant or non-compliant verdict to the alert (control HH-GH-021 and the `branch-protection` profile; `src/services/webhooks/compliance-verdict.ts`)

## Risks and open questions

| Risk | Mitigation |
| --- | --- |
| Missed webhooks during an outage | Check GitHub's recent-deliveries list and redeliver failures; a periodic catch-up scan in phase 2 |
| Alert noise from routine owner work | Start with owners only, add filters or quiet hours if volume is high |
| Spoofed requests to the public endpoint | Mandatory signature verification; drop unsigned requests |
| API rate limits across many organisations | Short-lived role cache and installation tokens per organisation |

Open questions:

- [ ] Who may connect to the local relay, and how is that access granted?
- [ ] Should non-owner changes alert too, or stay log-only?
- [ ] One shared Slack and Teams channel, or one per organisation?
- [ ] Where does the hosted service run: the existing AWS landing zone account, or a dedicated tooling account?
- [x] Does webhook mode replace the current polling `watch`? No: it sits alongside it as a CLI option.

## Review notes

Points found while reviewing this plan against the GitHub webhook and API Gateway documentation, and how the implementation handles them.

| Finding | Resolution |
| --- | --- |
| Local mode (step 3) depended on hosted mode (step 4) but was listed first | Steps reordered: hosted mode is step 3, local mode step 4 |
| The app needs permissions the plan did not list | Repository **Administration: read** (all three events), organisation **Administration: read** (organisation rulesets) and organisation **Members: read** (owner lookup); recorded in the roll-out step |
| `auth-app` is configured with one installation, but one app on several organisations has one installation each | Webhook payloads carry `installation.id`; `createInstallationClientFactory` builds and caches a client per installation |
| Organisation rulesets arrive on `repository_ruleset` with no `repository` | The parser marks them organisation scoped and links to the organisation ruleset page |
| The membership API also returns pending invitations, with the role the person was invited to | Only `state: active` counts; pending is treated as not a member |
| Bots and apps are never members, and a failed lookup must not hide an owner | `Bot` senders are classed without an API call; a failed lookup returns `unknown`, which alerts and is not cached |
| Enterprise owners who are not organisation members return 404 and would only be logged | Covered by the existing open question on non-owner changes; `alertOn: all` alerts on every sender |
| GitHub redelivers failed deliveries and operators can redeliver by hand | Deliveries are de-duplicated on `X-GitHub-Delivery` within each running instance; a redelivery that reaches a different Lambda instance alerts again (a DynamoDB conditional write would close this if it matters) |
| The signature must be computed over the raw body; API Gateway may base64-encode it | The handler verifies the exact bytes received; the Lambda decodes `isBase64Encoded` bodies first |
| GitHub expects a response within 10 seconds | Notifier retries run inside a fixed time budget so the receiver answers in time |
| API Gateway WebSocket messages are limited to 128 KB and connections last at most 2 hours | Larger events are not relayed (they are still alerted by the hosted receiver); the client reconnects on close as well as idle timeout |
| The catalog had no control about branch protection, so a policy scan could not judge these changes | Phase 2 adds HH-GH-021 (default branch protection) and a `branch-protection` profile; the verdict reads effective protection from classic rules and active rulesets |
| A scan of the whole profile needs data (pull requests, workflow runs) that one webhook does not carry | The verdict runs the `branch-protection` profile against one repository's live protection; HH-GH-021 reports "not assessed" where no protection data was collected, so `analyze` is unaffected |
| Organisation rulesets can affect many repositories | Their verdict is "not assessed"; checking every targeted repository is left for later |
