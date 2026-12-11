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
remove it unless the ruleset lets them bypass it. HH-GH-022 checks that this set-up is in place and sound, and that each repository is covered by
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
- repository administrators cannot delete or weaken it, as long as the ruleset's bypass list does not
  include them (keep it empty, or limited to organisation owners);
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
Where it is off, the export fails, so the job fails and, once the ruleset is active, blocks merging. The
dependency graph covers the common package ecosystems only; repositories in other ecosystems produce an
SBOM with no dependencies, and HubHelper skips them by default (`skip_without_dependencies`).

::: callout info "Artefact retention"
Each pull request produces an SBOM artefact. GitHub keeps it for the organisation's artefact retention
period (90 days by default), then deletes it. If you need an SBOM for each release, publish one as a release
asset from the repository's own release workflow as well. In a public repository anyone can download the
artefact; it lists only what the repository's public manifests already show.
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
| `sbom-ruleset-unpinned` | `<org>` | One or more active rulesets run the workflow from a branch or tag, not a commit SHA. Each is named, even if another ruleset is pinned. Only the ruleset's `sha` field counts as a pin. Off when `require_sha_pinned_ruleset` is `false`. |
| `sbom-org-workflow-invalid` | `<org>/.github` | The repository does not exist or the token cannot see it, or the workflow at the pinned commit is missing, is not valid YAML, has no supported trigger, or has no step that generates an SBOM. |
| `sbom-org-repo-unprotected` | `<org>/.github` | Its default branch is not protected as step 2 describes. |
| `sbom-org-workflow-inaccessible` | `<org>/.github` | It is private or internal and does not allow other repositories to use its workflows. |
| `sbom-missing` | each repository | No accepted evidence was found. The `reason` detail says why. |
| `sbom-not-assessed` | each repository | Always **low** severity. HubHelper could not finish checking the repository, so it neither passes nor fails it. The `failure` detail gives the HTTP status. |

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
Repositories where HubHelper could not finish looking and found nothing, for example after a `403` or a server
error, get a low-severity `sbom-not-assessed` finding instead of `sbom-missing`. A permission problem then
does not look like a gap, and the repository does not drop out of the report either. The same applies to
the organisation ruleset source when `<org>/.github` itself could not be read.

## Evidence HubHelper accepts

HubHelper checks the sources in the order the profile lists them and stops at the first accepted evidence.

| Source | What counts |
| --- | --- |
| `org-ruleset` | An active **organisation** ruleset on the repository's default branch requires the organisation SBOM workflow, and the repository can run it. Read from the repository's own branch rules. Repository rulesets do not count, because a repository administrator chooses their commit. When HubHelper can read the organisation's rulesets, the rule must also come from one of the active rulesets it has checked. |
| `committed` | A non-empty file in the default branch that matches `file_patterns`, such as `sbom.spdx.json` or `bom.xml`, whose content is SPDX or CycloneDX. Files in test, fixture, example, `node_modules` and `vendor` directories are ignored. |
| `release-asset` | An asset on the latest release that matches `file_patterns`. |
| `workflow` | A workflow in the repository (at most 30 files are read) that runs on `push`, `pull_request`, `pull_request_target`, `merge_group`, `release` or `schedule`, with a step that matches `workflow_generators`. Shell comments, and jobs or steps with `if: false`, are ignored. |

Committed files are read (at most three per repository), and their format is taken from the content, not
the name. A file larger than 1 MB cannot be read through the API, so its format is taken from its name.
Release assets are not downloaded, so their format is taken from their name. Only formats in
`accepted_formats` count.

::: callout warning "Evidence other than the ruleset is self-attested"
The `committed`, `release-asset` and `workflow` sources show that a repository *claims* to produce an SBOM.
A repository author can make any of them pass without producing a useful SBOM, for example by committing a
stale file or adding a workflow that is never run. HubHelper does not check that a workflow is enabled or
has run, or that an SBOM is complete or current. Where that matters, use the strict profile, which accepts
only the organisation ruleset.
:::

## Parameters

| Parameter | Default | Purpose |
| --- | --- | --- |
| `detection_sources` | all four sources | Which evidence counts. The strict profile uses `[org-ruleset]`. |
| `org_workflow_path` | `.github/workflows/sbom.yml` | Path of the workflow in `<org>/.github`. |
| `require_sha_pinned_ruleset` | `true` | Report active rulesets that pin the workflow to a branch or tag. |
| `accepted_formats` | `spdx`, `cyclonedx` | Formats accepted for committed files and release assets. Add `unknown` to accept non-empty files whose format cannot be told. |
| `file_patterns` | 12 common SBOM file names | Glob patterns, matched without regard to case. At most 50 patterns of up to 200 characters, each with at most six wildcards. Braces (`{a,b}`) and extglob groups (`*(a\|b)`) are refused, because they are slow to match against every path. |
| `workflow_generators` | dependency graph export, Syft, CycloneDX tools, `npm sbom` and others | Text that marks a step as generating an SBOM. |
| `skip_without_dependencies` | `true` | Skip repositories with no dependencies. |
| `skip_forks` | `true` | Skip forks. |

To change them, tailor the control in your own profile; see
[Bring Your Own Policy](/docs/features/bring-your-own-policy/):

```yaml
controls:
  tailoring:
    - control-id: HH-GH-022
      severity: high
      parameter-values:
        detection_sources: [org-ruleset, release-asset]
        accepted_formats: [spdx]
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

HH-GH-022 adds API requests to each `analyze` run: a few for the organisation, and for each repository one
request when the organisation ruleset covers it. A repository with no SBOM costs the most, because every
source is checked: up to about 37 requests (branch rules, the file tree, three file reads, the latest
release, up to 30 workflow files and the dependency graph). On a large organisation without the ruleset,
this can use a noticeable share of the hourly rate limit. If your profile does not include HH-GH-022, none
of these requests are made.

## Troubleshooting

**Every repository reports `no ruleset`, but the ruleset exists.** Check that it is `active`, targets
branches, includes `~DEFAULT_BRANCH`, and that `org_workflow_path` matches the path in the ruleset.

**No organisation findings at all.** The token probably cannot read organisation rulesets (permission or
plan). `analyze` then warns `Checked SBOMs, but some organisation settings could not be read (organisation
rulesets: HTTP 403)`, or similar, instead of `Checked SBOMs`.

**Public repositories report `workflow not visible`.** `<org>/.github` is private or internal. GitHub will not
run its workflows in public repositories.

**Many repositories are missing from the results.** They were skipped as archived, forks or without
dependencies. Repositories HubHelper could not read appear as `sbom-not-assessed`; check the token's
repository access.

**A committed SBOM is not found.** It may be in a test, fixture, example or vendored directory, be empty,
or not start like an SPDX or CycloneDX document. Check that its content has `spdxVersion` or
`"bomFormat": "CycloneDX"` near the top.

**The workflow is reported as having no SBOM step.** HubHelper looks for text from `workflow_generators` in
each step's `uses` or `run`. If you use another generator, add a matching entry to `workflow_generators`.

## Limits

- Polling `watch` uses the older analyser and does not run HH-GH-022. Use `analyze`.
- HH-GH-022 checks that an SBOM is produced, not that it is complete or current.
- Which actions the organisation allows, SHA pinning, and the safety of the actions the SBOM workflow uses
  are checked by [HH-GH-023](/docs/features/actions-supply-chain/).
