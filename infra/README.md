# HubHelper hosted org monitoring

`template.yaml` is an AWS SAM template for the hosted half of webhook org monitoring
(see `docs/WATCH_WEBHOOK_MONITORING_PLAN.md`):

- **Webhook receiver**: an HTTP API route (`POST /webhook`) and a Lambda function that verify
  GitHub App deliveries, alert Slack and Teams for owner changes to branch protection or
  rulesets, and relay monitored events to local listeners.
- **Delivery ledger**: a DynamoDB table of handled delivery IDs, kept for four days, so a
  manual redelivery is not alerted twice by a different Lambda instance. A delivery that
  reached no destination is not recorded, so redelivering it tries again.
- **Relay**: a WebSocket API whose `$connect` route requires IAM authorisation, a DynamoDB
  table of open connections, and a heartbeat route. The stage redeploys automatically
  when routes change.
- **RelayListenerPolicy**: a managed policy to attach to developers who may run
  `hubhelper watch --mode webhook`.

The Lambda code lives in `src/hosted/`. `npm run build:lambda` bundles it with esbuild into
`dist-lambda/`, together with the policy files the compliance verdict reads; the template deploys that
directory as it is. The AWS SDK is left out of the bundle because the Node.js Lambda runtime provides it.

## Before deploying

Create these secrets in Secrets Manager, in the region you deploy to, as plain strings:

| Secret | Value |
| --- | --- |
| `hubhelper/webhook-secret` | The GitHub App's webhook secret |
| `hubhelper/app-private-key` | The GitHub App's private key (PEM) |
| `hubhelper/<NAME>` | One per `webhook-url-secret` in your routing config: the Slack or Teams webhook URL |

Write a routing config based on `config/alert-routing.example.yaml`.

## Deploy

```bash
npm ci
npm run build:lambda
sam deploy --guided --template-file infra/template.yaml --parameter-overrides \
  GitHubAppId=<app-id> \
  AlertRoutingYaml="$(cat alert-routing.yaml)"
```

No `sam build` step is needed: `dist-lambda/` is already bundled.

Each alert carries a compliance verdict from the `ComplianceProfile` parameter (default
`policies/branch-protection.yaml`, control HH-GH-021). To check against your own thresholds, edit that
file before `npm run build:lambda`; set the parameter to an empty string to turn the verdict off.

Then:

1. Set the `WebhookUrl` output as the GitHub App's webhook URL.
2. Attach the `RelayListenerPolicyArn` output to the roles of developers who may listen locally.
3. Give developers the `RelayUrl` output for `hubhelper watch --mode webhook --relay-url`.

## Validate

```bash
pip install cfn-lint
cfn-lint infra/template.yaml
```
