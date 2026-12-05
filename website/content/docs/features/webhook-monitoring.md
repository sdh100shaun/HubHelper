---
title: Webhook Org Monitoring
description: Alert Slack and Microsoft Teams within seconds when someone changes branch protection or rulesets in any of your organisations
---

## Overview

`hubhelper watch --mode webhook` turns HubHelper from a point-in-time scanner into a continuous monitor. A
GitHub App installed on each organisation sends webhooks whenever branch protection or rulesets change.
HubHelper checks who made the change and, when an organisation owner did, alerts your team in Slack and
Microsoft Teams.

It runs in two places that share the same event-handling core:

| Mode | Where | What it does |
| --- | --- | --- |
| **Hosted** | AWS Lambda behind API Gateway | Receives every webhook, alerts Slack and Teams, and relays events to listeners |
| **Local** | `hubhelper watch --mode webhook` on a laptop | Listens on the hosted relay and prints alerts; can also forward them |

::: callout info "Polling is still the default"
`hubhelper watch` without `--mode` keeps polling on an interval, exactly as before. Webhook mode is an
option alongside it.
:::

## What is monitored

| Event | Actions | Covers |
| --- | --- | --- |
| `branch_protection_rule` | created, edited, deleted | Classic branch protection rules |
| `repository_ruleset` | created, edited, deleted | Repository and organisation rulesets |
| `branch_protection_configuration` | enabled, disabled | Protection switched on or off for a repository |

For every event HubHelper looks up the sender's role in that organisation:

| Sender | Default behaviour |
| --- | --- |
| Organisation owner | **Alert** |
| Role could not be checked (an API error, or no answer within 1 second in hosted mode) | **Alert**, so an owner is never missed |
| Member, outside collaborator, bot or app | Logged only |

Set `alert-on: all` in the routing config (or `--alert-on all` locally) to alert on every sender, for
example to catch enterprise owners who are not members of the organisation.

Deletions and protection being disabled are **high** severity; other changes are **medium**. Each alert
names the organisation, repository, setting, action, who made the change and when, and links to the
setting and to the organisation audit log filtered to that person.

## Compliance verdict

Each alert also says whether the repository still meets policy after the change. HubHelper reads the
default branch's effective protection, combining classic branch protection with every **active**
ruleset (rulesets in evaluate mode do not count), and runs the policy engine on that one repository
with the `branch-protection` profile.

| Verdict | Meaning |
| --- | --- |
| Compliant | Every control in the profile passes |
| Non-compliant | Lists each failing control, for example `HH-GH-021 Default branch "main" of acme/api: deletion allowed` |
| Not assessed | The change was organisation-wide, the profile has controls that need more than branch protection data, the check failed, or it took longer than 2.5 seconds in hosted mode |

The profile includes control **HH-GH-021 Default branch protection**: pull requests with at least one
approval, and force pushes and deletion blocked. Tailor it in `policies/branch-protection.yaml`:

```yaml
tailoring:
  - control-id: HH-GH-021
    parameter-values:
      min_approvals: 2
      require_force_push_block: true
      require_deletion_block: true
```

Organisation rulesets are reported as not assessed, because they can apply to many repositories at
once.

Only branch protection controls (currently HH-GH-021) can give a verdict, because an alert fetches
only the default branch's protection. A profile with other controls, such as `default`, is reported
as not assessed rather than compliant.

## Set up the GitHub App

Webhook mode reuses the HubHelper GitHub App (see [GitHub App Setup](/docs/github-app/)). Update it as
follows.

### Permissions

| Permission | Level | Why |
| --- | --- | --- |
| Repository → Administration | Read-only | Receive branch protection and repository ruleset events, and read classic protection for the verdict |
| Organisation → Administration | Read-only | Receive organisation ruleset events |
| Organisation → Members | Read-only | Check whether the sender is an owner |

### Events

Subscribe to **Branch protection rule**, **Branch protection configuration** and **Repository ruleset**.

### Webhook

1. Tick **Active**.
2. Set the **Webhook URL** to the `WebhookUrl` output of the hosted stack (next section).
3. Generate a long random **Webhook secret**, for example with `openssl rand -hex 32`, and keep it for the
   next step.

::: callout warning "Owners must approve new permissions"
Adding permissions asks every organisation that has the app installed to accept them. Events for an
organisation only start once its owners approve.
:::

## Deploy the hosted receiver

The hosted receiver is an AWS SAM application in `infra/`. Its README has the full steps; in short:

1. Create the secrets in AWS Secrets Manager, as plain strings:

   | Secret | Value |
   | --- | --- |
   | `hubhelper/webhook-secret` | The webhook secret from the GitHub App |
   | `hubhelper/app-private-key` | The GitHub App's private key (PEM) |
   | `hubhelper/<NAME>` | One per destination in your routing config: the Slack or Teams webhook URL |

2. Write a routing config (below).
3. Build and deploy:

   ```bash
   npm ci
   npm run build:lambda
   sam deploy --guided --template-file infra/template.yaml --parameter-overrides \
     GitHubAppId=<app-id> \
     AlertRoutingYaml="$(cat alert-routing.yaml)"
   ```

4. Copy the outputs: `WebhookUrl` goes into the GitHub App; `RelayUrl` and `RelayListenerPolicyArn` are
   for local listeners.

The stack holds an HTTP API and Lambda for the webhook, a WebSocket API whose `$connect` route requires
IAM authorisation, a DynamoDB table of open relay connections, and a DynamoDB table of handled deliveries
(see [Redeliveries](#redeliveries)). GitHub events never pass through a third-party relay such as
smee.io.

To change the stack later, edit the template and run `sam deploy` again. The relay redeploys itself
when its routes change, so there is no separate step.

GitHub waits 10 seconds for an answer, so the receiver bounds every step: 1 second for the owner
lookup, 2.5 seconds for the compliance verdict, and 2.5 seconds for each Slack or Teams request.

## Route alerts to Slack and Teams

The routing config maps organisations to destinations. It names the secret that holds each webhook URL,
never the URL itself.

```yaml
version: 1
alert-on: owners # or: all

destinations:
  security-slack:
    type: slack
    webhook-url-secret: HUBHELPER_SLACK_SECURITY_WEBHOOK_URL
  security-teams:
    type: teams
    webhook-url-secret: HUBHELPER_TEAMS_SECURITY_WEBHOOK_URL

routes:
  - organisations: [example-org]
    destinations: [security-slack, security-teams]
  - organisations: ["*"] # organisations no other route names
    destinations: [security-slack]
```

Every route that names an organisation applies, so an organisation can alert several channels. The
hosted receiver reads each secret as `hubhelper/<webhook-url-secret>` from Secrets Manager; the CLI reads
it from the environment variable of that name.

- **Slack**: create an [incoming webhook](https://api.slack.com/messaging/webhooks) for the channel. The
  URL must start with `https://hooks.slack.com/`.
- **Teams**: in the channel, add a workflow from the **Post to a channel when a webhook request is
  received** template and copy its URL. Your Microsoft 365 admins may need to allow Workflows for the
  team. The older Office 365 connectors are being retired and are not supported.

A failed delivery is retried with backoff, as long as the retry can finish within GitHub's 10-second
limit. One channel failing never stops the other.

To rotate a webhook URL, update its secret. The hosted receiver caches secrets for 5 minutes, so the new
URL is used within that time, with no redeploy. Webhook URLs are never written to logs or error
messages.

## Listen locally

Developers whose AWS role has the `RelayListenerPolicy` attached can watch live:

```bash
export HUBHELPER_RELAY_URL=wss://<id>.execute-api.<region>.amazonaws.com/prod
hubhelper watch --mode webhook
```

| Option | Default | Description |
| --- | --- | --- |
| `--relay-url <url>` | `HUBHELPER_RELAY_URL` | The stack's `RelayUrl` output |
| `--org <a,b>` | all | Only show these organisations |
| `--alert-on <who>` | `owners` | `owners` or `all` |
| `--notify <file>` | off | Also send alerts using this routing config (webhook URLs from environment variables) |
| `--compliance [profile]` | off | Add a compliance verdict; the profile defaults to `branch-protection` |
| `-v, --verbose` | off | Also show logged changes and skipped events |

The CLI signs the relay URL with your usual AWS credentials (environment variables, `aws sso login`,
profiles), and uses your GitHub credentials (`GITHUB_TOKEN` or GitHub App variables) to check sender
roles. It sends a heartbeat every five minutes and reconnects on its own when API Gateway closes the
connection.

```text
● Connected to relay — waiting for changes (Ctrl-C to stop)
09:30:12 ALERT high Branch protection rule "main" deleted in acme/api
  @jo (organisation owner) deleted branch protection rule "main" in acme/api.
  Setting:   https://github.com/acme/api/settings/branches
  Audit log: https://github.com/organizations/acme/settings/audit-log?q=…
```

::: callout tip "Leave alerting to the hosted receiver"
The hosted receiver already alerts Slack and Teams. Use `--notify` locally only to test a routing
config, or you will send every alert twice.
:::

## Roll-out

1. Deploy the hosted stack and set the app's webhook URL, secret, permissions and events.
2. Start with **one** organisation: approve the new permissions there and route it to a test channel.
3. Make a test change, such as editing a rule on a sandbox repository, and check the alert arrives in
   Slack and Teams.
4. Check **Advanced → Recent deliveries** on the GitHub App: every delivery should show a `202` response.
5. Point the route at the real channels, then approve the permissions in the remaining organisations,
   adding routes as you go.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Deliveries show `401` | The webhook secret in Secrets Manager does not match the app's |
| Deliveries show `500` | A secret named in the stack is missing; check the Lambda's CloudWatch logs |
| No deliveries at all | The organisation has not approved the new permissions, or the events are not subscribed |
| Delivered but no alert | The sender was not an owner (try `--alert-on all` locally with `-v` to see it), or the organisation has no route |
| Alert in Slack but not Teams | The Teams workflow URL is wrong or Workflows is blocked for the team; the receiver logs the HTTP status |
| Redelivered but no alert | The delivery was already handled; the receiver answers `duplicate delivery` |
| Local client keeps reconnecting | Your AWS credentials are missing or expired, or your role lacks `RelayListenerPolicy` |

### Redeliveries

GitHub does not retry failed deliveries on its own. After an outage, redeliver them from the app's
**Recent deliveries** page. Redelivering is safe:

- A delivery that already alerted, or was only logged, is skipped as a duplicate, whichever Lambda
  instance handles it. Handled delivery IDs are kept for four days, longer than GitHub keeps deliveries.
- A delivery whose alert reached no Slack or Teams destination is not recorded, so redelivering it
  alerts again.
