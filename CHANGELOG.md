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
- **HH-GH-022 SBOM generated or present** control, in the `default` (medium) and `strict` (high) profiles: every
  active repository must produce a Software Bill of Materials. HubHelper checks for an organisation ruleset that
  requires an SBOM workflow from `<org>/.github` (active, pinned to a commit, workflow valid, `<org>/.github`
  protected and visible to the repositories it must run in), and otherwise accepts a committed SBOM (read and
  checked to be SPDX or CycloneDX), a release asset or a repository workflow that generates one. The strict
  profile accepts only the organisation ruleset. Repositories HubHelper cannot finish checking get a
  low-severity `sbom-not-assessed` finding.
  Read-only; `analyze` makes these extra requests only when the profile includes the control. See the
  [SBOM Coverage guide](https://sdh100shaun.github.io/HubHelper/docs/features/sbom/).
- **HH-GH-023 Actions policy and actions in use** control, in the `default` (medium) and `strict` (high) profiles.
  It checks that the organisation's Actions policy restricts which actions may run and requires full commit SHA
  pinning (strict also rejects allowing every Marketplace verified creator), without repeating the policy's own
  checks. It then reads the workflows of `<org>/.github` and every active repository, follows composite actions
  and reusable workflows (local ones too), and reports actions with known advisories for the version in use
  (at least high for a high or critical advisory),
  actions pinned to a commit that is not in their own repository, and actions from archived repositories.
  Read-only. See the
  [Actions Supply Chain guide](https://sdh100shaun.github.io/HubHelper/docs/features/actions-supply-chain/).
- `templates/org-github/`: an SBOM workflow (dependency graph export, actions pinned by SHA), a workflow
  template and an example organisation ruleset in evaluate mode.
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

### Changed

- `analyze --profile` now accepts the names `default` and `strict` as well as a path. Custom profile paths must be
  `.yaml`/`.yml` files inside the current directory, as `stream --profile` already required.
- A `policies/default.yaml` or `policies/strict.yaml` in the current directory still takes precedence over the
  bundled copy.
- Package metadata now points at the `sdh100shaun/HubHelper` repository and the documentation site.
- `analyze` now loads the policy profile before fetching from GitHub. A missing or invalid profile fails at once,
  without using API rate limit, instead of after the whole organisation has been fetched. Results are unchanged;
  `--legacy` still loads no profile.

### Security

- A policy profile's `catalog-ref.href` must now point to a `.yaml`/`.yml` file inside the profile's own directory or
  the current directory, with symbolic links resolved first. Previously a profile could load a catalogue from
  anywhere on disk. The bundled profiles are unaffected.
- Error output no longer prints stack traces, which exposed install and source paths. This covers command errors
  and the warnings logged when a GitHub request or a control evaluation fails. Use the new global `--debug` flag, or
  set `HUBHELPER_DEBUG=1`, to show them.

### Removed

- `.github/workflows/scheduled-security-scan.yml`, which installed a package that doesn't exist. The agentic
  workflow replaces it.
