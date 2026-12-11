# SBOM and Actions Supply-Chain Controls — Implementation Plan

| Field    | Value |
|----------|-------|
| Controls | HH-GH-023 — SBOM generated or present; HH-GH-024 — Actions policy and third-party actions |
| Status   | Proposed |
| Created  | 2026-12-11 |

## Summary

Every repository in the organisation should get a Software Bill of Materials (SBOM). The design
divides the work between GitHub and HubHelper:

- **GitHub enforces and creates.** A single reusable SBOM workflow lives in the organisation's
  default repository (`<org>/.github`). An organisation **repository ruleset** with a
  "Require workflows to pass before merging" rule makes that workflow run on every pull request
  to every repository's default branch. The run generates the SBOM. Where a repository has no
  SBOM, the ruleset is what creates one, with no per-repository files or pull requests.
- **The organisation's Actions policy decides which actions may run.** HubHelper does not keep
  its own allowlist or repeat the policy's allowlist and SHA-pinning checks.
- **HubHelper only checks** (`analyze`, read-only, as now):
  - **HH-GH-023:** the SBOM ruleset exists, is active and covers each repository. The workflow it
    requires is sound. Other SBOM evidence (committed files, release assets, a repository's own
    workflow) is recognised too.
  - **HH-GH-024:** the Actions policy is configured strictly enough. It also covers the few risks
    the policy cannot catch in the actions that are in use.

HubHelper does not write to repositories, create rulesets or open pull requests. It ships a
setup guide, the workflow template and an example ruleset so an organisation owner can apply
them, and its findings link to that guide.

## Goals and non-goals

**Goals**

- Report, for every repository, whether an SBOM is generated or present, and why not when it
  is missing (no ruleset, ruleset in evaluate mode, repository excluded, bypass, unsound
  workflow).
- Check that the `<org>/.github` workflow that every repository depends on is itself
  trustworthy.
- Check that the organisation's Actions policy is configured, rather than reimplementing it.
- Report through every existing reporter (console, JSON, HTML, SARIF, compliance) with
  NIST 800-53 and CIS mappings, tunable in YAML.

**Non-goals**

- Any write: no remediation command, no pull requests, no ruleset or policy changes.
- A HubHelper allowlist of actions, or HubHelper's own SHA-pinning check. The Actions policy
  already does both.
- Validating SBOM content against NTIA minimum elements, and signed SBOM attestations (Future
  work).
- Webhook or `stream` support in this iteration.

## Design

### 1. Target setup (configured by an owner, documented by HubHelper)

```text
<org>/.github
├── .github/workflows/sbom.yml        # on: pull_request, merge_group — generates and uploads the SBOM
└── workflow-templates/               # optional: lets teams add the same workflow by hand
    ├── sbom.yml
    └── sbom.properties.json
```

Organisation ruleset (example shipped in `docs` and the website guide):

```json
{
  "name": "Require SBOM workflow",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] },
    "repository_name": { "include": ["~ALL"], "exclude": [".github"] }
  },
  "rules": [
    {
      "type": "workflows",
      "parameters": {
        "do_not_enforce_on_create": true,
        "workflows": [
          { "repository_id": 0, "path": ".github/workflows/sbom.yml", "sha": "<sha>" }
        ]
      }
    }
  ]
}
```

- **Pin by `sha`, not by `ref`.** A branch ref means anyone who can push to `<org>/.github`
  changes every repository's pipeline at once. HH-GH-023 reports a branch-ref pin as a gap.
- **Roll out in `evaluate` mode first, then switch to `active`.** HubHelper reports evaluate
  mode as "not enforced" so the switch is not forgotten.
- **The workflow template** (`templates/org-github/.github/workflows/sbom.yml`, published in the guide) uses
  GitHub's dependency graph SBOM export by default, so it needs no third-party action. It
  uploads the SBOM as a build artefact, sets `permissions: contents: read`, and uses no secrets
  beyond `GITHUB_TOKEN`. Teams that choose another generator (for example Syft) are covered by
  HH-GH-024.
- **What enforcement means.** A required workflow runs on pull requests and merge queues, not
  on releases, so the SBOM is a build artefact of each change. Its retention follows the
  organisation's artefact retention setting. The guide says so, and release publishing stays
  optional (a repository's own workflow or release assets).

**Checked in phase 2, from GitHub's documentation on required workflows in rulesets:**

- Plans: organisation rulesets with the `workflows` rule need GitHub Enterprise Cloud, or GitHub
  Enterprise Server 3.12 or later.
- Visibility: a workflow in a public repository runs anywhere; one in an internal repository runs
  in internal and private repositories; one in a private repository runs only in private
  repositories. The evaluator applies this (`canRunOrgWorkflow`, reason `workflow-not-visible`).
- Only `pull_request`, `pull_request_target` and `merge_group` triggers work, and their filters
  are ignored. Required workflows do not run on events triggered by `GITHUB_TOKEN`, and they block
  direct pushes, so the ruleset targets the default branch only.
- **Not documented:** behaviour in repositories with Actions disabled. The evaluator reports these
  with reason `actions-disabled` so owners can check them. Still an open question.

The guide states each of these.

### 2. HH-GH-023 — SBOM generated or present (`policies/catalog.yaml`)

```yaml
- id: HH-GH-023
  statement: >
    Every active repository SHOULD have a Software Bill of Materials in SPDX or CycloneDX
    format, generated by the organisation's ruleset-required SBOM workflow or otherwise
    committed, published on a release, or generated by its own workflow.
  family: Supply Chain
  evaluator:
    kind: github.repository
    detector: sbom-presence
  parameter:
    - id: detection_sources
      label: Evidence that counts as an SBOM
      type: string-array
      item-type: string
      default: [org-ruleset, committed, release-asset, workflow]
      values: [org-ruleset, committed, release-asset, workflow]
    - id: org_workflow_path
      label: Path of the SBOM workflow in <org>/.github
      type: string
      default: .github/workflows/sbom.yml
    - id: require_sha_pinned_ruleset
      label: The ruleset must pin the workflow by SHA, not by branch
      type: boolean
      default: true
    - id: accepted_formats
      type: string-array
      item-type: string
      default: [spdx, cyclonedx]
    - id: file_patterns          # committed and release-asset sources
      type: string-array
      item-type: string
      default: ["**/*.spdx", "**/*.spdx.json", "**/*.spdx.yaml", "**/*.cdx.json",
                "**/*.cdx.xml", "**/bom.json", "**/bom.xml", "**/sbom.json", "**/sbom.xml"]
    - id: workflow_generators    # a repository's own workflow
      type: string-array
      item-type: string
      default: [anchore/sbom-action, advanced-security/sbom-generator-action,
                "cyclonedx-", "syft ", "npm sbom", "dependency-graph/sbom"]
    - id: skip_without_dependencies
      type: boolean
      default: true
    - id: skip_forks
      type: boolean
      default: true
  default-severity: medium
  mappings:
    NIST-800-53: [CM-8, SR-4, SA-8]
    CIS-Controls: ["2.1", "16.4"]
```

Profiles:

| Profile | Change |
|---------|--------|
| `default.yaml` | Include HH-GH-023 and HH-GH-024 at catalog defaults (any evidence source). |
| `strict.yaml` | HH-GH-023 at `high` with `detection_sources: [org-ruleset]`, so only the enforced org workflow counts. HH-GH-024 at `high`. |
| `branch-protection.yaml`, `copilot.yaml` | Unchanged. |

### 3. Collection

The work splits into organisation-level checks (once per run) and repository-level checks (once
per repository). Neither runs unless the control is in the loaded profile (section 5).

**Organisation level — `src/services/sbom-org-fetcher.ts` (new), result `SbomOrgSnapshot`:**

| Check | API |
|-------|-----|
| SBOM rulesets | `GET /orgs/{org}/rulesets`, then `GET /orgs/{org}/rulesets/{id}` for each. Keep those with a `workflows` rule naming `<org>/.github` + `org_workflow_path`. Record enforcement, conditions, bypass actors, and pin (`sha` or `ref`). |
| Org workflow exists at the pinned SHA | `GET /repos/{org}/.github/contents/{path}?ref=<sha>`. Parse it with `yaml` and confirm it has `pull_request` or `merge_group` triggers and an SBOM generation step (the same `workflow_generators` list). |
| Org repository is protected | Reuse `fetchRepositoryWithProtection` and HH-GH-021's gap logic on `<org>/.github`. |
| Org workflow can be used by other repositories | `GET /repos/{org}/.github/actions/permissions/access` must be `organization` (or `enterprise`) when the repository is private or internal. |
| Actions used by the org workflow | Passed to the HH-GH-024 checks (section 4), so they are covered once. |

A 403 or 404 on the rulesets API (plan or permission) sets `rulesetsUnavailable` with the
reason. The `org-ruleset` source is then "not assessed", and HubHelper does not report the
repositories as missing an SBOM because of it.

**Repository level — `src/services/sbom-fetcher.ts` (new), result `Repository.sbom`:**

| Source | API | Notes |
|--------|-----|-------|
| org-ruleset | `GET /repos/{o}/{r}/rules/branches/{default}`. This call already exists in `branch-protection-fetcher.ts`; extend its `BranchRule` type with `workflows` parameters and share the call when both controls run. | It returns only **active** rules that apply, so conditions, exclusions and evaluate mode are already resolved by GitHub. Evidence if a `workflows` rule names the org workflow. |
| committed | `GET /repos/{o}/{r}/git/trees/{default}?recursive=1` | Match `file_patterns`. A truncated tree means `incomplete`. |
| release-asset | `GET /repos/{o}/{r}/releases/latest` | 404 means no evidence. |
| workflow | Workflow files from the same tree, read through the contents API | `workflow_generators` in `uses:` or `run:`. Parsed `uses:` references are kept for HH-GH-024. |
| dependencies | `GET /repos/{o}/{r}/dependency-graph/sbom` | Only when `skip_without_dependencies`. |

Sources are checked in profile order and stop at the first accepted evidence, so a repository
covered by the ruleset costs one call (two with branch protection, which is shared).

Types in `src/types/index.ts`:

```typescript
export type SbomSource = 'org-ruleset' | 'committed' | 'release-asset' | 'workflow';

export interface SbomEvidence {
  source: SbomSource;
  location: string;           // ruleset id, file path, asset name or workflow path
  format: 'spdx' | 'cyclonedx' | 'unknown';
}

export interface SbomSnapshot {
  evidence: SbomEvidence[];
  hasDependencies?: boolean;
  incomplete?: string;
}

export interface SbomOrgSnapshot {
  rulesets: { id: number; name: string; enforcement: 'active' | 'evaluate' | 'disabled';
              pinnedBy: 'sha' | 'ref'; bypassActors: string[] }[];
  workflowValid?: boolean;          // exists at the pinned SHA, right triggers, generates an SBOM
  workflowProblems: string[];
  orgRepoProtectionGaps: string[];  // from HH-GH-021 logic
  accessLevel?: string;
  rulesetsUnavailable?: string;
}

// Repository: sbom?: SbomSnapshot; fork?: boolean
// EvaluationContext: sbomOrg?: SbomOrgSnapshot; actionsPolicy?: ActionsPolicySnapshot
```

### 4. HH-GH-024 — Actions policy and third-party actions

The organisation's Actions policy already allows or blocks actions, and can require SHA
pinning. HubHelper therefore **checks the policy's configuration** and does not repeat it. It
adds only the checks the policy cannot make.

**Policy configuration — `src/services/actions-policy-fetcher.ts` (new):**

| Check | API | Finding |
|-------|-----|---------|
| Allowed actions are restricted | `GET /orgs/{org}/actions/permissions`: `allowed_actions` | `all` → "any action may run". |
| Selected-actions settings | `GET /orgs/{org}/actions/permissions/selected-actions` | Reported in details: GitHub-owned, verified creators, patterns. No finding by default. Optional `forbid_verified_creators_wildcard` for strict profiles. |
| SHA pinning required | the SHA-pinning field of the organisation's Actions permissions | Off → "actions may be referenced by tag or branch". If the API does not return the field (older GHES, missing permission), this check is **not assessed**; HubHelper does not fall back to its own pinning scan. |
| Repository overrides | `enabled_repositories` and any repository-level permissions read during collection | Informational: repositories where Actions is enabled outside the organisation default. |

**Additional checks the policy cannot make**, on actions referenced by `<org>/.github`'s SBOM
workflow and, if `scan_repository_workflows` is on (the default), by repository workflows
already read for HH-GH-023:

| Check | Why the policy does not cover it | Finding |
|-------|----------------------------------|---------|
| Known advisories (`GET /advisories?ecosystem=actions&affects=<owner>/<repo>`) | The policy allows by name, not by version safety. | `vulnerable` (severity raised to high) |
| SHA belongs to the action's own repository (reachable from a tag or its default branch) | A pinned SHA from a fork resolves through the fork network and still satisfies pinning. | `unreachable-sha` |
| Action repository archived or disabled | The policy does not track maintenance. | `unmaintained` |

There is one issue per repository and action, listing the failed checks. Composite actions and
reusable workflows are expanded to `max_depth` (default 3), with a cycle guard. Results are
cached per `owner/repo@ref` for the run.

```yaml
- id: HH-GH-024
  statement: >
    The organisation's Actions policy SHOULD restrict which actions may run and require
    them to be pinned to a full commit SHA, and actions in use SHOULD be free of known
    advisories, resolve to their own repository, and be maintained.
  family: Supply Chain
  evaluator:
    kind: github.workflow
    detector: actions-supply-chain
  parameter:
    - id: require_restricted_actions      # boolean, default true
    - id: require_sha_pinning_policy      # boolean, default true
    - id: forbid_verified_creators_wildcard  # boolean, default false
    - id: scan_repository_workflows       # boolean, default true
    - id: max_depth                       # number, default 3
  default-severity: medium
  mappings:
    NIST-800-53: [SR-3, SR-5, SA-9, CM-7]
    CIS-Controls: ["2.5", "16.4"]
```

### 5. Wiring into `analyze`

`src/index.ts` currently fetches repositories (around line 221) **before** it loads the policy
(around line 253). The change:

1. On the policy-driven path only (`--legacy` is unchanged), load the policy first. Expose
   `PolicyEngine.includesControl(id)`.
2. After `getRepositories()`:
   - if HH-GH-023 is included, fetch `sbomOrg` once and `repo.sbom` per repository;
   - if HH-GH-024 is included, fetch `actionsPolicy` once.
3. Pass the organisation-level snapshots to the engine through `EvaluationContext`.

Profiles without these controls make no extra calls. A missing or invalid profile now fails
before any GitHub call.

**Phase 1 status: done** (`src/cli/analyze-policy.ts`, `PolicyEngine.includesControl`).

**`watch` (polling) is not covered.** `watch-orchestrator.ts` does not use the policy engine:
it runs the legacy `SecurityAnalyzer`, so neither HH-GH-023 nor HH-GH-024 can run there until
`watch` moves to the policy engine. That is a separate change with its own behaviour impact (its
findings and fingerprints would change), so it is listed under Open questions rather than
folded into these phases.

### 6. HH-GH-023 evaluator — `src/evaluators/sbom-presence-evaluator.ts`

Organisation-level issues are raised once per organisation. Each has its own issue type, so
SARIF and console output group them:

| Issue type | When |
|------------|------|
| `sbom-ruleset-missing` | No ruleset requires the org workflow (and `org-ruleset` is an accepted source). |
| `sbom-ruleset-not-enforced` | Only rulesets in `evaluate` or `disabled` mode. |
| `sbom-ruleset-unpinned` | The ruleset pins by branch ref and `require_sha_pinned_ruleset` is on. |
| `sbom-org-workflow-invalid` | The workflow is missing at the pinned SHA, has the wrong triggers, or has no SBOM step. |
| `sbom-org-repo-unprotected` | `<org>/.github` fails the HH-GH-021 checks. |
| `sbom-org-workflow-inaccessible` | Access level does not let other repositories use it. |

Repository-level issue `sbom-missing`: no accepted evidence. Its `details.reason` is one of
`excluded-by-ruleset`, `no-ruleset`, `actions-disabled`, `no-other-evidence`. It also lists
the ruleset's bypass actors when the repository is covered but can be bypassed.

`metadata.notAssessed` follows HH-GH-021: true when no snapshot was collected, or when
`org-ruleset` is the only accepted source and rulesets are unavailable.

Every finding's recommendation links to the website setup guide.

## Permissions (for the docs)

| Check | Fine-grained / App permission |
|-------|-------------------------------|
| Org rulesets, Actions policy, org repository access level | Organisation Administration: read; Repository Administration: read on `<org>/.github` |
| Per-repository rules, tree, releases, workflow files | Metadata: read, Contents: read |
| Dependency check | Contents: read; dependency graph enabled |
| Advisories, action repositories | Public reads |

No write permission is needed for either control.

## Testing

All tests go in `src/__tests__/`, with Octokit mocked, aiming for at least 75% coverage per file.

| Test file | Covers |
|-----------|--------|
| `sbom-org-fetcher.test.ts` | Ruleset discovery and filtering by workflow; SHA vs ref pin; evaluate and disabled modes; bypass actors; workflow at SHA (missing, wrong triggers, no SBOM step); access level; 403/404 setting `rulesetsUnavailable`. |
| `sbom-fetcher.test.ts` | `workflows` rule from branch rules counts as evidence; shared rules call with branch protection; stop at first accepted source; patterns; format sniffing; truncated tree; release 404; dependency graph 403. |
| `sbom-presence-evaluator.test.ts` | Each organisation and repository issue type; reasons; strict profile accepting only `org-ruleset`; not-assessed paths; parameter validation. |
| `actions-policy-fetcher.test.ts` | `all`, `local_only`, `selected`; SHA-pinning field present, absent (not assessed) and off. |
| `actions-supply-chain-evaluator.test.ts` | Policy findings; advisories with range matching and severity raise; fork-network SHA; archived action repository; composite and reusable expansion with depth limit and cycle guard; caching; no allowlist or pinning scan of its own. |
| `analyze` wiring | Policy loaded before fetching; no extra calls when the controls are absent; `--legacy` unchanged. |
| Policy tests | Catalog and profiles load; strict tailoring; compliance mappings. |

## Documentation and housekeeping

- `website/content/docs/features/sbom.md`: why rulesets, the template, the example ruleset, the
  evaluate-then-active rollout, the results of the phase 1 checks (plan availability, Actions
  disabled, public repositories), artefact retention, and how to read each finding. Also add
  `features/actions-supply-chain.md`. Add both to `navigation` in `website/docmd.config.js`, in
  UK English.
- `templates/org-github/` (workflow, workflow template, example ruleset), plus the example ruleset
  JSON in the guide. Not in the npm package.
- Update the control lists in `README.md` and `CLAUDE.md`; add a `CHANGELOG.md` entry.
- `npm run docs:validate && npm run docs:build`.

## Delivery phases

Each phase is a separate pull request with a conventional-commit title. Each must pass
`npm run lint && npm run build && npm test`.

1. **`refactor(cli): load policy before fetching in analyze`**: the reorder and
   `includesControl`, with no change to results. **Done.**
2. **`feat(policy): add HH-GH-023 SBOM control with org ruleset detection`**: both fetchers,
   evaluator, catalog and profiles, template, guide. Includes the GitHub behaviour checks in
   section 1. **Done.** Differences from the design above: templates live in
   `templates/org-github/`; repositories that could not be read and have no evidence get a low
   `sbom-not-assessed` finding. After the security review: committed files are read and their format
   taken from the content; only organisation rulesets that HubHelper checked count as `org-ruleset`
   evidence; repository workflows must run on a recurring event; profile glob patterns are limited;
   every branch-pinned ruleset is reported.
3. **`feat(policy): add HH-GH-024 Actions policy and supply-chain control`**: policy fetcher,
   additional checks, evaluator, guide. **Done.** Differences from the design above:
   - Workflow files are read by HH-GH-024's own collection (`src/services/actions/`), not reused
     from HH-GH-023, which stops at the first SBOM evidence and so does not read every workflow.
     All workflows of `<org>/.github` are checked, not only the SBOM workflow.
   - Advisory matching is left to GitHub (`affects=<action>@<version>`); the version comes from a
     full release tag on the pinned commit. Advisories with no resolvable version are reported as
     `advisory-version-unknown` at the control's severity.
   - A SHA counts as the action's own when a release tag (first 300 tags) points to it or it is in
     the default branch's history (compare API). Releases from other branches without a tag in the
     first 300 can be false positives; the guide says so.
   - Repository overrides of the policy (`enabled_repositories`) are not reported; findings are
     skipped when Actions is off for the whole organisation.
   - At most 200 distinct actions are checked per run; `analyze` reports any left unchecked.
   - After the security review: uses are resolved with one walk per action (a dense or cyclic
     graph of composite actions had made the per-path walk take hours); direct uses are taken from
     each repository in turn; local actions and reusable workflows are followed; every gap (over 30
     workflows, over 1 MB, unparseable, failed request) is reported; every release version on a
     commit is checked for advisories; `uses:` refs and paths are limited to safe characters and the
     console strips control characters; findings carry a `finding_subject` so each has its own
     fingerprint (HH-GH-023 organisation findings too); only high or critical advisories raise the
     severity.

## Open questions

1. **Release SBOMs.** Required workflows produce an SBOM per change, not per release. Is a
   build artefact enough, or should strict mode also want `release-asset` evidence for
   repositories that publish releases?
2. **Bypass actors.** Should a ruleset that lets anyone other than organisation owners bypass it
   be a finding, or only reported in details (current plan)?
3. **`watch` on the policy engine.** Polling `watch` uses the legacy analyser. Should it move to
   the policy engine (and so gain HH-GH-021 to HH-GH-024), accepting that its existing findings
   and fingerprints change?
4. **Actions disabled.** GitHub does not document whether a required workflow blocks merging in a
   repository with Actions turned off. Confirm on a test organisation before recommending `active`
   enforcement for organisations with such repositories.
5. **Excluded repositories.** Should repositories excluded from the ruleset on purpose (by name
   or custom property) be skipped rather than reported? One option is a profile parameter
   listing accepted exclusions.

## Future work

- HH-GH-025: SBOM freshness (latest SBOM older than the last change to a manifest or lockfile).
- Verify signed SBOM attestations (`actions/attest-sbom`) through the attestations API.
- Validate SBOM content against NTIA minimum elements.
- Webhook verdicts on `repository_ruleset` and `push` to `<org>/.github`, reusing the same
  evaluators.
