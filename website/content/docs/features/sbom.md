---
title: SBOM Coverage (HH-GH-022)
description: Check that every repository produces a Software Bill of Materials, enforced across the organisation by a ruleset that requires one workflow
---

## Overview

A Software Bill of Materials (SBOM) lists the packages a piece of software is built from. When a new
vulnerability is announced, an SBOM tells you in minutes which repositories are affected.

Control **HH-GH-022 SBOM generated or present** checks that every active repository in the organisation
produces one. HubHelper only **checks**: it never writes to your repositories or settings. The recommended
way to produce SBOMs is for an organisation owner to set up:

1. one workflow in the organisation's `.github` repository that generates an SBOM; and
2. an **organisation ruleset** that requires that workflow on every repository's default branch.

GitHub then runs the workflow on every pull request in every repository, and repository teams cannot
remove it. HH-GH-022 checks that this set-up is in place and sound, and that each repository is covered by
it or has an SBOM some other way.

HH-GH-022 is in both bundled profiles:

| Profile | Severity | Evidence accepted |
| --- | --- | --- |
| `default` | medium | The organisation ruleset, a committed SBOM file, a release asset, or a repository workflow that generates one |
| `strict` | high | The organisation ruleset only |

## Why an organisation ruleset

GitHub can require a workflow through a ruleset's **Require workflows to pass before merging** rule. Compared
with asking each team to add a workflow:

- one workflow covers every repository, including new ones;
- repository administrators cannot delete or weaken it;
- a fix to the workflow reaches everyone at once.

Because the workflow runs in every repository, `<org>/.github` becomes part of every repository's build.
HH-GH-022 therefore also checks that `<org>/.github` is protected and that the ruleset pins the workflow to
a commit.

::: callout warning "Plan requirements"
Organisation rulesets that require workflows need **GitHub Enterprise Cloud**, or **GitHub Enterprise Server
3.12 or later**. On other plans the rulesets API is unavailable. HH-GH-022 then reports no organisation
findings and relies on per-repository evidence instead.
:::

## What GitHub does with a required workflow

These points come from GitHub's documentation on required workflows in rulesets. They decide where the
workflow can run, so HH-GH-022 applies them.

| Behaviour | Effect |
| --- | --- |
| **Visibility** | A workflow in a public repository can run anywhere. One in an internal repository runs in internal and private repositories. One in a private repository runs only in private repositories. |
| **Access** | If `<org>/.github` is private or internal, its Actions settings must allow access from other repositories in the organisation. |
| **Triggers** | Only `pull_request`, `pull_request_target` and `merge_group` work. Branch and path filters in the workflow are ignored. |
| **`GITHUB_TOKEN` events** | Required workflows do not run for pull requests opened by `GITHUB_TOKEN`, as with other workflows. |
| **Direct pushes** | A branch that requires a workflow cannot take direct pushes. Target the default branch only. |
| **Actions disabled** | GitHub does not document what happens in a repository where Actions is turned off. HubHelper reports these repositories separately, with the reason `actions disabled`, so you can check them. |

## Set-up

The HubHelper repository ships the files below in `templates/org-github/`. They mirror the layout of
`<org>/.github`.

```text
<org>/.github
├── .github/workflows/sbom.yml        # the workflow the ruleset requires
└── workflow-templates/               # optional: lets teams add the same workflow by hand
    ├── sbom.yml
    └── sbom.properties.json
```

### 1. Add the workflow

Copy `templates/org-github/.github/workflows/sbom.yml` to `<org>/.github`. It:

- runs on `pull_request` and `merge_group`;
- has only `contents: read` permission and uses no secrets beyond `GITHUB_TOKEN`;
- exports the SBOM from GitHub's dependency graph (SPDX JSON), so it needs no third-party action to generate it;
- uploads the SBOM as the build artefact `sbom`, using `actions/upload-artifact` pinned to a commit SHA.

The dependency graph must be turned on for each repository (it is on by default for public repositories).

::: callout info "Artefact retention"
Each pull request produces an SBOM artefact. GitHub keeps it for the organisation's artefact retention
period (90 days by default), then deletes it. If you need an SBOM for each release, publish one as a release
asset from the repository's own release workflow as well.
:::

### 2. Protect `<org>/.github`

Its default branch should require reviewed pull requests and block force pushes and deletion, as
[HH-GH-021](/docs/features/webhook-monitoring/) requires for every repository. Otherwise anyone who can push
to it can change every repository's build.

### 3. Create the ruleset in evaluate mode

Start from `templates/org-github/ruleset.json`. Replace:

- `repository_id` with the ID of `<org>/.github` (`gh api repos/<org>/.github --jq .id`);
- `sha` with the commit that added the workflow.

```json
{
  "name": "Require SBOM workflow",
  "target": "branch",
  "enforcement": "evaluate",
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

Create it under **Organisation settings → Rules → Rulesets**, or with
`gh api orgs/<org>/rulesets --method POST --input ruleset.json`.

::: callout tip "Pin to a commit, not a branch"
If the ruleset names a branch (`ref`), anyone who can push to that branch of `<org>/.github` changes the
build of every repository at once. A commit SHA means each change to the workflow needs a deliberate ruleset
update. HH-GH-022 reports branch pins in the default profile.
:::

### 4. Switch to active

`evaluate` mode records what would have been blocked without blocking it. Review the results in **Rule
insights**, fix repositories that fail, then change `enforcement` to `active`. HH-GH-022 reports a ruleset in
`evaluate` or `disabled` mode as not enforced, so the switch is not forgotten.

### 5. Check with HubHelper

```bash
hubhelper analyze --org <org>
```

## Findings

All findings use control HH-GH-022. Organisation findings are reported once, against the organisation or
`<org>/.github`. Each repository without an SBOM gets one `sbom-missing` finding.

| Finding | Reported against | Meaning |
| --- | --- | --- |
| `sbom-ruleset-missing` | `<org>` | No organisation ruleset requires the SBOM workflow. |
| `sbom-ruleset-not-enforced` | `<org>` | Rulesets require it, but none is active (they are in `evaluate` or `disabled` mode). |
| `sbom-ruleset-unpinned` | `<org>` | An active ruleset runs the workflow from a branch or tag, not a commit SHA. Off when `require_sha_pinned_ruleset` is `false`. |
| `sbom-org-workflow-invalid` | `<org>/.github` | The repository does not exist, or the workflow at the pinned commit is missing, is not valid YAML, has no supported trigger, or has no step that generates an SBOM. |
| `sbom-org-repo-unprotected` | `<org>/.github` | Its default branch is not protected as step 2 describes. |
| `sbom-org-workflow-inaccessible` | `<org>/.github` | It is private or internal and does not allow other repositories to use its workflows. |
| `sbom-missing` | each repository | No accepted evidence was found. The `reason` detail says why. |

### Reasons for `sbom-missing`

| Reason | Meaning | What to do |
| --- | --- | --- |
| `workflow not visible` | The repository cannot run the organisation workflow because of the visibility rules above, for example a public repository with a private `<org>/.github`. | Make `<org>/.github` public, or give the repository its own SBOM workflow. |
| `no ruleset` | No active ruleset requires the workflow, and there is no other evidence. | Finish the set-up above. |
| `excluded by ruleset` | Active rulesets exist but do not cover this repository (excluded by name, property or branch). | Include it, or accept the exclusion. |
| `actions disabled` | The repository is not covered and has Actions turned off, so a required workflow cannot run in it. | Turn Actions on, or exclude the repository from the ruleset deliberately. |
| `no other evidence` | The profile does not use the organisation ruleset, and nothing else was found. | Commit an SBOM, attach one to releases, or add a workflow that generates one. |

The `sources_checked` detail lists where HubHelper looked, and `evidence_rejected` lists anything it found
but did not accept (for example an SBOM in a format the profile does not accept).

### Repositories that are not assessed

HH-GH-022 skips:

- archived repositories;
- forks, unless `skip_forks` is `false`;
- repositories with no dependencies in the dependency graph (an empty repository, for example), unless
  `skip_without_dependencies` is `false`;
- repositories where HubHelper could not finish looking and found nothing, for example after a `403` or a
  server error. These are skipped rather than reported as missing, so a permission problem does not look
  like a gap.

## Evidence HubHelper accepts

HubHelper checks the sources in the order the profile lists them and stops at the first accepted evidence.

| Source | What counts |
| --- | --- |
| `org-ruleset` | An active ruleset on the repository's default branch requires the organisation SBOM workflow, and the repository can run it. Read from the repository's own branch rules, so it works even without organisation-level permission. |
| `committed` | A file in the default branch that matches `file_patterns`, such as `sbom.spdx.json` or `bom.xml`. |
| `release-asset` | An asset on the latest release that matches `file_patterns`. |
| `workflow` | A workflow in the repository (at most 30 files are read) with a step that matches `workflow_generators`. |

For committed files and release assets the format (SPDX or CycloneDX) is taken from the name, or from the
first part of the content when the name does not say. Only formats in `accepted_formats` count.

## Parameters

| Parameter | Default | Purpose |
| --- | --- | --- |
| `detection_sources` | all four sources | Which evidence counts. The strict profile uses `[org-ruleset]`. |
| `org_workflow_path` | `.github/workflows/sbom.yml` | Path of the workflow in `<org>/.github`. |
| `require_sha_pinned_ruleset` | `true` | Report active rulesets that pin the workflow to a branch or tag. |
| `accepted_formats` | `spdx`, `cyclonedx`, `unknown` | Formats accepted for committed files and release assets. |
| `file_patterns` | 12 common SBOM file names | Glob patterns, matched without regard to case. |
| `workflow_generators` | dependency graph export, Syft, CycloneDX tools, `npm sbom` and others | Text that marks a step as generating an SBOM. |
| `skip_without_dependencies` | `true` | Skip repositories with no dependencies. |
| `skip_forks` | `true` | Skip forks. |

To change them, tailor the control in your own profile; see
[Bring Your Own Policy](/docs/features/bring-your-own-policy/):

```yaml
controls:
  tailoring:
    - id: HH-GH-022
      severity: high
      parameters:
        detection_sources: [org-ruleset, release-asset]
        accepted_formats: [spdx, cyclonedx]
```

## Permissions and cost

HH-GH-022 needs read access only.

| Check | Fine-grained token or GitHub App permission |
| --- | --- |
| Organisation rulesets | Organisation **Administration: read** |
| `<org>/.github` protection and Actions access level | Repository **Administration: read** on `<org>/.github` |
| Branch rules, files, releases, workflows | **Metadata: read**, **Contents: read** |
| Dependency check | **Contents: read**, with the dependency graph turned on |

Without organisation Administration read, HubHelper cannot list rulesets. It then reports no organisation
findings and still uses each repository's branch rules as evidence.

HH-GH-022 adds about one to five API requests per repository, plus a few for the organisation, to each
`analyze` run. If your profile does not include HH-GH-022, none of these requests are made.

## Troubleshooting

**Every repository reports `no ruleset`, but the ruleset exists.** Check that it is `active`, targets
branches, includes `~DEFAULT_BRANCH`, and that `org_workflow_path` matches the path in the ruleset.

**No organisation findings at all.** The token probably cannot read organisation rulesets (permission or
plan). `analyze` then warns `Checked SBOMs without organisation rulesets (organisation rulesets: HTTP 403)`,
or similar, instead of `Checked SBOMs`.

**Public repositories report `workflow not visible`.** `<org>/.github` is private or internal. GitHub will not
run its workflows in public repositories.

**Many repositories are missing from the results.** They were skipped as archived, forks, without
dependencies, or because HubHelper could not read them. Check the token's repository access.

**The workflow is reported as having no SBOM step.** HubHelper looks for text from `workflow_generators` in
each step's `uses` or `run`. If you use another generator, add a matching entry to `workflow_generators`.

## Limits

- Polling `watch` uses the older analyser and does not run HH-GH-022. Use `analyze`.
- HH-GH-022 checks that an SBOM is produced, not that it is complete or current.
- Actions supply-chain checks (which actions the organisation allows, and SHA pinning) belong to the planned
  control HH-GH-023.
