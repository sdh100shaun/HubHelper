# Changelog

All notable changes to HubHelper are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Webhook org monitoring** (`watch --mode webhook`): reacts within seconds when someone changes branch
  protection or rulesets in any organisation where the HubHelper GitHub App is installed. Owner changes alert
  Slack (Block Kit) and Microsoft Teams (Adaptive Card); other senders are logged. A hosted receiver
  (AWS Lambda, `infra/template.yaml`) handles alerting, and developers can listen locally through its
  IAM-authorised WebSocket relay. Each alert says whether the repository is still compliant, using the new
  `branch-protection` profile. Redelivering a webhook that already alerted is skipped as a duplicate, and
  every step fits inside GitHub's 10-second delivery timeout. Polling remains the default `watch` mode. See
  the [Webhook Org Monitoring guide](https://sdh100shaun.github.io/HubHelper/docs/features/webhook-monitoring/).
- **HH-GH-021 Default branch protection** control: the default branch must require reviewed pull requests and
  block force pushes and deletion, through classic protection or an active ruleset.
- **GitHub Agentic Workflow** (`gh-aw/`): a weekly `hubhelper-org-audit` workflow that runs a HubHelper scan and
  has a Copilot agent triage the findings into a digest discussion and issues. Install it with
  `gh aw add sdh100shaun/HubHelper/gh-aw`. See the
  [Agentic Workflows guide](https://sdh100shaun.github.io/HubHelper/docs/agentic-workflows/).
- **Bundled policy profiles**: the npm package now includes `policies/catalog.yaml`, `default.yaml` and
  `strict.yaml`, and `--profile default` / `--profile strict` work from any directory.
- **Finding identity in JSON reports**: `schema_version`, and `control_id` plus a stable `fingerprint` on every
  issue, so automation can tell new findings from ones already reported.
- CI job (`gh-aw-validate.yml`) that compiles the agentic workflows in strict mode.
- **Auto-docs workflow** (`.github/workflows/auto-docs.md`): on `feat` and `fix` pull requests, a Copilot
  agent drafts or updates the documentation, pushes it to the pull request for review, and comments with what
  it changed, or that nothing was needed. `docs:generate` runs it on demand; `docs:skip` turns it off.

### Changed

- `analyze --profile` now accepts the names `default` and `strict` as well as a path. Custom profile paths must be
  `.yaml`/`.yml` files inside the current directory, as `stream --profile` already required.
- A `policies/default.yaml` or `policies/strict.yaml` in the current directory still takes precedence over the
  bundled copy.
- Package metadata now points at the `sdh100shaun/HubHelper` repository and the documentation site.

### Removed

- `.github/workflows/scheduled-security-scan.yml`, which installed a package that doesn't exist. The agentic
  workflow replaces it.
