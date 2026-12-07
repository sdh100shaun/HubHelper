# Plan: Auto-generate documentation for features and fixes on pull requests

Status: Proposed · Owner: TBC · Related: [`AGENTIC_WORKFLOW_PLAN.md`](./AGENTIC_WORKFLOW_PLAN.md)

Key names below follow gh-aw `v1.4.0` (the version `gh-aw-validate.yml` pins). gh-aw changes quickly, so
confirm them with `gh aw compile --strict` before merging.

## Goal

When a pull request adds a feature or fixes a bug, a workflow drafts or updates the user documentation for it,
commits the changes **to that pull request's branch**, and leaves one short comment saying what it generated, or
that no documentation changes were needed. The author and
reviewers then review the docs alongside the code, as part of the same pull request. Nothing is merged or
published without a person approving the pull request.

## Approach: a gh-aw agentic workflow

The repository already uses GitHub Agentic Workflows (`gh-aw/workflows/hubhelper-org-audit.md`,
`gh-aw-validate.yml`), so this follows the same pattern rather than adding a second way of running agents:

- The **agent** runs read-only in gh-aw's firewalled sandbox. It reads the diff and the existing docs, and edits
  files in its workspace.
- Its **writes go through safe outputs**: `push-to-pull-request-branch` (commit the docs) and `add-comment`
  (the summary). A separate job validates and applies them, so the agent never holds a write token.
- A **deterministic pre-job** decides whether to run at all and gathers the context, so the agent isn't spent on
  pull requests that don't need it.

```text
pull_request ──▶ docs_gate (custom job)          ──▶ agent (sandbox, read-only)       ──▶ safe_outputs
                 • feat/fix PR? not fork? not bot?   • reads diff + context.json         • push-to-pull-request-branch
                 • opt-out label?                    • edits website/content/docs/**,       (docs files only)
                 • changed files → docs-map          •   docmd.config.js, README.md      • add-comment (1, replaces
                 • writes context.json artifact      • docs:validate + docs:build           older ones)
                                                     • or decides no change needed       • pushed as the auto-docs App
```

## Files to add

| File | Purpose |
|------|---------|
| `.github/workflows/auto-docs.md` | gh-aw source: frontmatter + agent instructions |
| `.github/workflows/auto-docs.lock.yml` | Compiled by `gh aw compile`; committed alongside the source |
| `.github/docs-map.yml` | Maps source paths to the doc pages that describe them (see below) |
| `.github/workflows/gh-aw-validate.yml` | Extend `paths` and the compile step to cover `.github/workflows/*.md` |
| `website/content/docs/contributing.md` | Short section on what the bot does and how to opt out |

## When it runs

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, labeled]
    branches: [main]
    paths:
      - 'src/**'
      - 'policies/**'
      - 'hosted/**'
      - 'infra/**'
      - '!src/__tests__/**'
  workflow_dispatch:
    inputs:
      pr:
        description: Pull request number to document
        required: true
```

The `docs_gate` job then skips the agent (sets `should_run=false`) unless **all** of these hold:

1. **It is a feature or a fix.** The PR title is a conventional-commit `feat` or `fix`
   (`^(feat|fix)(\(.+\))?!?:`). Conventional commits are already enforced by `conventional-commits.yml`, so this
   is a reliable signal. A `docs:generate` label forces a run for other types (for example a `refactor` that
   changes a default).
2. **It is not opted out.** No `docs:skip` label.
3. **It is not a draft.** Drafts wait until `ready_for_review`, so the agent doesn't redo docs on every WIP push.
4. **It is not from a fork.** Safe outputs cannot push to a fork's branch, and fork PRs must not reach the
   engine's secrets. gh-aw blocks forks by default; keep it that way. Fork PRs get docs written by a maintainer.
5. **The last commit is not the bot's own.** Skip when the head commit message carries the
   `[auto-docs]` trailer (see *Loop prevention*).

## The gate job (deterministic, outside the sandbox)

Runs with `contents: read`, `pull-requests: read`. It writes `context.json` as an artifact for the agent:

- PR number, title, body, labels, head SHA, base SHA.
- Changed files, split into source, tests, docs and config.
- **Candidate doc pages**, from `.github/docs-map.yml`:

  ```yaml
  # Source glob → doc pages that describe it. First match wins; unmatched features get a new page.
  - match: ['src/index.ts']
    docs: ['/docs/api-reference/', '/docs/getting-started/']
  - match: ['policies/catalog.yaml', 'src/evaluators/**']
    docs: ['/docs/features/policy-standards/', '/docs/features/bring-your-own-policy/']
  - match: ['src/services/webhooks/**', 'hosted/**', 'infra/**']
    docs: ['/docs/features/webhook-monitoring/', '/docs/github-app/']
  - match: ['src/analyzers/**']
    docs: ['/docs/features/ai-integration/', '/docs/features/copilot-insights/']
  - match: ['src/services/github-events-fetcher.ts', 'src/services/realtime-orchestrator.ts']
    docs: ['/docs/api-reference/']
  ```

- **CLI surface change**: a diff of the Commander options from `src/index.ts`, made by running
  `node dist/index.js <command> --help` on base and head. New or changed flags are the most common docs gap, and
  this gives the agent facts instead of leaving it to infer them from the diff.
- **Control catalogue change**: new or changed `HH-GH-###` IDs in `policies/catalog.yaml`.
- Whether the PR **already touches docs**. If the author wrote docs, the agent reviews and fills gaps rather
  than rewriting theirs.

## The agent

Frontmatter (sketch):

```yaml
description: Draft user documentation for a feature or fix and push it to the pull request for review
engine:
  id: copilot              # Copilot Fusion is the target model routing; see "Engine: Copilot Fusion"
timeout-minutes: 15
permissions:
  contents: read
  pull-requests: read
  copilot-requests: write
network:
  allowed: [defaults, node] # npm registry for docs:build
tools:
  github:
    toolsets: [pull_requests, repos]
  edit:
  bash: ['npm ci', 'npm run docs:validate', 'npm run docs:build', 'git diff', 'git status', 'cat', 'jq', 'ls']
safe-outputs:
  push-to-pull-request-branch:
    target: triggering
    if-no-changes: ignore
    commit-title-suffix: ' [auto-docs]'
  add-comment:
    max: 1
    target: triggering
    hide-older-comments: true
  github-app:              # check the key name with `gh aw compile --strict`; see "GitHub App"
    app-id: ${{ vars.AUTO_DOCS_APP_ID }}
    private-key: ${{ secrets.AUTO_DOCS_APP_PRIVATE_KEY }}
```

`noop` is deliberately not offered: every run that reaches the agent ends with a comment, including when no docs
changes are needed.

Instructions in the Markdown body tell the agent to:

1. Read `context.json`, the PR diff, `CLAUDE.md` (sections *Documentation Site* and *Documentation Language*)
   and every candidate page.
2. Decide what the change needs, by type:
   - **`feat`**: **update** existing pages, or **add** a new page under `website/content/docs/features/` (and
     add it to `navigation` in `website/docmd.config.js`).
   - **`fix`**: correct pages that describe the old, wrong behaviour; update changed defaults, flags, output or
     error messages; add a troubleshooting entry when the fix changes what users see or must do (for example a
     new error message or a workaround that is no longer needed). A fix doesn't get a new page.
   - **Nothing**, when there is no user-visible change (for example an internal refactor, or a fix to behaviour
     the docs never described). It still posts the comment, with a one-line reason.
3. Follow the house rules: UK English in prose (CLI names and JSON fields unchanged); absolute site links
   (`/docs/getting-started/`); `::: callout` syntax; a language on every code fence; placeholders such as
   `<org>` and `$GITHUB_TOKEN`, never real names or tokens.
4. Write only what the diff supports. Every flag, default and example must come from the code or the `--help`
   output in `context.json`. Mark anything uncertain with a `<!-- auto-docs: please check … -->` comment rather
   than guessing.
5. Update `README.md` only where it already has a section about the changed feature; never add new sections.
   Leave `CHANGELOG.md` to the release process.
6. Run `npm run docs:validate` and `npm run docs:build`. If either fails, fix it; if it still fails, push
   nothing and say so in the comment.
7. If this PR already has an `[auto-docs]` commit, update those pages in place rather than adding new ones, and
   don't overwrite edits a person has made since (check `git log` on each file).

### Engine: Copilot Fusion

Decision: use the **Copilot engine with Copilot Fusion** (Copilot's `auto` model routing), billed to the
organisation through `copilot-requests: write`, like `hubhelper-org-audit.md`.

**Blocker (checked 2026-12-07):** gh-aw can't select Fusion yet. With `engine.model: auto` plus an
`--auto-tier` argument, gh-aw resolves `auto` to a fixed model before launch, and the Copilot CLI then rejects
the tier ("Auto preference requires the selected model to be `auto`"). Supporting it needs the agent firewall's
api-proxy to run the Copilot CLI natively:

- `github/gh-aw-firewall#11514` (native Auto routing): closed as *not planned* on 2026-11-13; its draft PR #11517
  was closed unmerged because the authentication and spend-control contract isn't settled.
- `github/gh-aw#74970` (`--auto-tier` conflicts with the harness resolving `auto`): open. Track this one.

**Until it lands:**

1. Ship with `engine: { id: copilot }` and no `model`, so gh-aw uses its default Copilot model. Don't set
   `model: auto` with an `--auto-tier` argument: it fails at launch.
2. A weekly scheduled check (a Claude Code scheduled task, kept outside this workflow) watches `github/gh-aw` and
   reports when Fusion becomes selectable.
3. When `gh-aw#74970` ships, bump `GH_AW_VERSION`, set `engine.model: auto` and the Fusion tier the gh-aw
   docs name at that point, and confirm with `gh aw compile --strict` and one `workflow_dispatch` dry run.
   Tier names seen in the issue discussion (`balance`, `hydrafusion-max`) aren't confirmed by any official doc
   yet, so don't copy them in unchecked.
4. Don't work around it by running the Copilot CLI in a plain Actions job: that loses the sandbox, firewall and
   threat detection this plan relies on.

### Restricting what it can change

The push safe output must only carry documentation. Enforce it in two places:

- **In the safe output** with gh-aw's allowed-files setting (check the current key name with
  `gh aw compile --strict`), limited to `website/content/docs/**`, `website/docmd.config.js` and `README.md`.
- **In a CI check** (a small job in `ci.yml`): fail if a commit whose message carries `[auto-docs]` touches any
  other path. This is belt and braces in case the safe output's key changes.

## The comment

One comment per PR, replaced on each run (`hide-older-comments`), kept short:

```markdown
### 📝 Auto-docs

Drafted documentation for **feat(stream): add realtime activity stream** in commit `abc1234`:

- **Added** `website/content/docs/features/realtime-stream.md`: usage, flags, example output
- **Updated** `website/content/docs/api-reference.md`: `stream` command and its 4 options
- **Updated** `website/docmd.config.js`: added the page to the Features sidebar

`docs:validate` ✅ · `docs:build` ✅ · 2 points marked `auto-docs: please check`

Please review these like any other change. Edit freely: later runs won't overwrite your edits.
Add the `docs:skip` label to turn this off for this PR.
```

When nothing is needed, it still posts a short comment, so reviewers know the workflow ran and checked:

```markdown
### 📝 Auto-docs

No documentation changes needed for **fix(auth): handle expired token refresh correctly**: the fix restores the
behaviour already described in `/docs/authentication/`, and no flags, defaults or messages changed.

If you think the docs should change, add the `docs:generate` label to run it again, or edit them yourself.
```

The comment is replaced on each run, so a PR carries one current comment, not a trail.

## Loop prevention and CI

- Commits pushed with the default `GITHUB_TOKEN` **don't trigger other workflows**, so CI wouldn't run on the
  docs commit and branch protection could block merging. The safe-outputs job pushes and comments with the
  **auto-docs GitHub App** (see *GitHub App*), so `ci.yml`, `deploy-docs.yml`'s build check and
  `playwright.yml` run on the docs as well.
- That push then re-triggers `auto-docs` itself (`synchronize`). The gate's check on the `[auto-docs]` trailer
  in the head commit stops the loop, and `concurrency: auto-docs-${{ github.event.pull_request.number }}` with
  `cancel-in-progress: true` stops overlapping runs on rapid pushes.
- The commit message must pass `conventional-commits.yml`: `docs(auto): document <feature> [auto-docs]`.

## GitHub App

The safe-outputs job authenticates as a **dedicated GitHub App** (working name *HubHelper Docs Bot*), not with
`GITHUB_TOKEN`, so its commits trigger CI and are clearly attributed to the bot in the PR history.

- **Not the existing HubHelper App.** Our own guidance (`/docs/github-app/`, *Minimum Permissions*) says not to
  grant that App `Contents: Write`, because its key reads the whole organisation. A separate App keeps the
  write key small.
- **Permissions:** Contents: Read and write; Pull requests: Read and write; Metadata: Read. Nothing else.
- **Installation:** this repository only.
- **Credentials:** `AUTO_DOCS_APP_ID` as a repository variable and `AUTO_DOCS_APP_PRIVATE_KEY` as a repository
  secret. Only the safe-outputs job reads them; the agent never sees them.
- **Branch protection:** if `main` requires signed commits, check that commits made through the App's API are
  signed (GitHub signs commits created through the REST API) or exempt the bot.

## Security

- Agent is read-only; only the safe-outputs job writes, and only to the triggering PR's branch.
- No forks: their code and PR text never reach the engine or its credentials.
- PR title, body and diff are untrusted input to the agent. gh-aw's threat-detection job reviews the agent's
  output before safe outputs apply; keep it on (the default).
- The allowed-files restriction plus the guard check stop a prompt-injected agent from changing code, workflows
  or policies.
- Network limited to `defaults` and `node`.

## Rollout

1. **On from day one** for `feat` and `fix` PRs, with `docs:skip` to opt out. For the first few weeks, check
   every output by hand and tune the prompt and `docs-map.yml`.
2. **Review after a month:** how many suggestions were kept, edited or reverted; time per run; cost. Drop or
   rework it if most drafts need rewriting.

## Testing

- `gh aw compile --strict` in `gh-aw-validate.yml` (extend its `paths` to `.github/workflows/*.md`).
- A unit test for the gate's title and label logic, if it moves into a script (`scripts/auto-docs-gate.ts`)
  rather than inline shell.
- Dry runs with `workflow_dispatch` against past `feat` PRs (for example the realtime stream and webhook
  monitoring PRs) and compare the output with the docs that were written by hand.
- Dry runs against past `fix` PRs, including at least one that needed no docs change, to check the
  "no changes needed" comment and that the agent doesn't invent docs for internal fixes.

## Decisions

- **Engine:** Copilot on gh-aw's default model now; switch to Copilot Fusion when gh-aw supports it (see
  *Engine: Copilot Fusion*).
- **Scope:** `feat` and `fix` PRs run automatically; other types only with `docs:generate`.
- **No-change runs:** always post a short comment.
- **Push identity:** a dedicated GitHub App, not `GITHUB_TOKEN` and not the existing HubHelper App.
- **Rollout:** on for `feat` and `fix` PRs from day one; no label-only pilot.
- **README:** only sections that already cover the changed feature.
