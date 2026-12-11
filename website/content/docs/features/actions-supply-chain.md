---
title: Actions Supply Chain (HH-GH-023)
description: Check that the organisation's Actions policy restricts and pins actions, and that the actions in use are free of known advisories, come from their own repository and are maintained
---

## Overview

Every GitHub Actions workflow runs third-party code: the actions and reusable workflows it names in `uses:`.
A compromised or abandoned action runs with the workflow's token and secrets.

Control **HH-GH-023 Actions policy and actions in use** checks two things:

1. **The organisation's Actions policy.** GitHub can already restrict which actions may run and require them
   to be pinned to a commit. HubHelper checks that these settings are on. It does **not** keep its own
   allow-list or repeat the pinning check, because the policy enforces both on every run.
2. **The actions in use**, for the risks the policy cannot see:
   - known security advisories for the version in use;
   - a pinned commit that is not in the action's own repository;
   - an action whose repository is archived or disabled.

HubHelper only reads: it never changes the policy or a workflow.

| Profile | Severity | Differences |
| --- | --- | --- |
| `default` | medium | |
| `strict` | high | Also reports a policy that allows every action from Marketplace verified creators |

Findings for an action with a **high** or **critical** advisory for the version in use are always at least
**high**.

## The Actions policy

Organisation owners set the policy under **Organisation settings → Actions → General → Policies**.

| Finding | Meaning | Fix |
| --- | --- | --- |
| `actions-policy-unrestricted` | The policy allows all actions and reusable workflows. | Choose **Allow `<org>`, and select non-`<org>`, actions and reusable workflows**, and list what you need. |
| `actions-policy-pinning-not-required` | Actions may be referenced by a tag or branch, which their owner can move. | Turn on **Require actions to be pinned to a full-length commit SHA**. |
| `actions-policy-verified-creators` | Strict profile only. The policy allows every action from Marketplace verified creators. Verification vets the publisher, not each action. | Clear **Allow actions created by GitHub Marketplace verified creators** and list the actions instead. |

These findings are reported against the organisation. They are not reported where Actions is turned off for
the whole organisation.

::: callout info "When the pinning setting is not available"
Older GitHub Enterprise Server versions do not return the SHA pinning setting. HubHelper then does not assess
it, and says so when `analyze` runs. It does not fall back to checking pins itself. A token without
organisation Administration read cannot read the policy at all; `analyze` then warns with the HTTP status.
:::

## The actions in use

HubHelper reads the workflow files on the default branch of `<org>/.github` and of every active repository
(at most 30 per repository), and finds every action and reusable workflow they name. It then follows
composite actions and reusable workflows to find the actions they use, up to three levels deep by default.
Local actions and reusable workflows (`./...`) are read from the same repository and followed too (at most
20 per repository), so a remote action wrapped in a local one is still checked.

Archived repositories, and repositories where Actions is turned off, are not read: their workflows do not
run. Docker images (`docker://...`) are not checked.

Anything HubHelper could not read is reported when `analyze` runs, never skipped silently: a repository with
more than 30 workflow files, a file too large for the API (over 1 MB), a file it could not parse, or a
request that failed. A file that does not parse may still run on GitHub, so treat those as unchecked.

When more than 200 distinct actions are found, the first ones checked are taken from each repository in turn,
so one repository naming many actions cannot use up the limit for the others.

Each risky action gives one `action-supply-chain-risk` finding per repository that uses it. The `risks`
detail lists what it failed:

| Risk | Meaning | What to do |
| --- | --- | --- |
| `vulnerable` | The GitHub Advisory Database has an advisory for this action at the version in use. Severity is at least high when an advisory is high or critical. | Update to a fixed version. The `advisories` detail links to each advisory. |
| `advisory-version-unknown` | The action has advisories, but HubHelper could not tell which version is in use (for example `@main`). | Pin to a release, then check again. |
| `unreachable-sha` | The pinned commit is neither a release tag's commit nor on the action's default branch. A commit from a fork can be reached through the original repository, so it passes SHA pinning while running someone else's code. | Pin to a commit from a release of the action itself. |
| `unmaintained` | The action's repository is archived or disabled, so it will not get security fixes. | Replace the action. |

The `workflows` detail lists the workflows in that repository that use the action, and `via` lists the
composite actions or reusable workflows that pull it in, when it is not used directly.

### How the version is found

Advisories apply to version ranges, so HubHelper needs the release a reference runs:

- a full version tag (`@v4.2.2`) is that version;
- a commit SHA, or a moving tag such as `@v4`, takes the version of every full release tag on the same commit;
- anything else (a branch, or a commit with no release tag) has no version.

Every release version on the commit is checked (up to ten), so adding a newer tag to a vulnerable commit does
not hide its advisory. Only the first 300 tags of each action repository are read. GitHub matches each
version against each advisory's affected range.

### Limits of the commit check

A commit counts as the action's own when a release tag points to it or it is in the default branch's
history. An action released from another branch, without a tag in the first 300, would be reported as
`unreachable-sha`. Check its releases before acting on that finding.

## Parameters

| Parameter | Default | Purpose |
| --- | --- | --- |
| `require_restricted_actions` | `true` | Report a policy that allows every action. |
| `require_sha_pinning_policy` | `true` | Report a policy that does not require full commit SHA pinning. |
| `forbid_verified_creators_wildcard` | `false` (`true` in strict) | Report a policy that allows every Marketplace verified creator. |
| `scan_repository_workflows` | `true` | Read every active repository's workflows. With `false`, only `<org>/.github` is read. |
| `max_depth` | `3` | Levels of composite actions and reusable workflows to follow, from 1 (direct uses only) to 5. |

Tailor them in your own profile; see [Bring Your Own Policy](/docs/features/bring-your-own-policy/):

```yaml
controls:
  tailoring:
    - control-id: HH-GH-023
      severity: high
      parameter-values:
        scan_repository_workflows: false
        max_depth: 2
```

## Permissions and cost

HH-GH-023 needs read access only.

| Check | Fine-grained token or GitHub App permission |
| --- | --- |
| Actions policy | Organisation **Administration: read** |
| Workflow files | **Contents: read** on the repositories |
| Action repositories, tags, commits and advisories | Public data; no extra permission for public actions |

Each run makes, for every active repository, one request to list its workflows and one per workflow file.
For every distinct action it makes a few more: the action's repository, up to three pages of tags, a
commit comparison when a SHA is not a release tag's commit, an advisory lookup, and one or two file reads to
follow composite actions. These lookups are shared across every repository that uses the same action. At most
200 distinct actions are checked per run; `analyze` says how many more were found and not checked.

To reduce the cost on a large organisation, set `scan_repository_workflows: false` or a lower `max_depth`. If
your profile does not include HH-GH-023, none of these requests are made.

## Troubleshooting

**`analyze` warns that the SHA pinning setting is not available.** Your GitHub Enterprise Server version does
not offer it.

**`analyze` warns `organisation Actions policy: HTTP 403`.** The token lacks organisation Administration read.

**`analyze` warns that repositories could not be fully scanned or actions could not be fully checked.** A
request failed, a file was too large or could not be parsed, or a repository has more than 30 workflow files
or 20 local actions. Those repositories and actions may have risks that were
not reported. Check the token's access to the repository, or for a private action, to the action's
repository.

**An action is reported as `unreachable-sha` but you believe the pin is correct.** See
[Limits of the commit check](#limits-of-the-commit-check).

**No findings for actions used only by a reusable workflow in another organisation.** HubHelper follows them
only up to `max_depth`, and only if the token can read that repository.

## Limits

- HubHelper reads workflow files on each repository's default branch only.
- Each action's finding has its own fingerprint (`action:<name>@<ref>`) in JSON output, so a newly risky
  action shows as a new finding.
- It does not check whether a workflow is enabled or has run.
- Polling `watch` uses the older analyser and does not run HH-GH-023. Use `analyze`.
- For the SBOM workflow every repository runs through an organisation ruleset, see
  [SBOM Coverage](/docs/features/sbom/).
