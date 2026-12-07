# Plan: Auto-generate documentation for features and fixes on pull requests

Status: Built, awaiting GitHub App set-up · Owner: TBC · Related: [`AGENTIC_WORKFLOW_PLAN.md`](./AGENTIC_WORKFLOW_PLAN.md)

Key names below follow gh-aw `v1.4.0` (the version `gh-aw-validate.yml` pins) and were checked by compiling
the workflow with `gh aw compile --strict`.

## Goal

When a pull request adds a feature or fixes a bug, a workflow drafts or updates the user documentation for it,
commits the changes **to that pull request's branch**, and leaves one short comment saying what it generated, or
that no documentation changes were needed. The author and reviewers then review the docs alongside the code, as
part of the same pull request. Nothing is merged or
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
pull_request ──▶ docs_gate (custom job)          ──▶ agent job                        ──▶ safe_outputs
                 • feat/fix PR? not fork? not bot?   steps (outside the sandbox):        • push-to-pull-request-branch
                 • docs:skip / docs:generate?        • npm ci, build, context script        (docs files only)
                 • draft?                            agent (sandbox, read-only):         • add-comment (1, replaces
                                                     • reads context, edits docs            the previous one)
                                                     • docs:validate + docs:build        • as the auto-docs App
```

## Files

| File | Purpose |
|------|---------|
| `.github/workflows/auto-docs.md` | gh-aw source: frontmatter + agent instructions |
| `.github/workflows/auto-docs.lock.yml` | Compiled with `gh aw compile auto-docs --strict`; committed with the source |
| `.github/workflows/auto-docs-guard.yml` | CI check that `[auto-docs]` commits only change docs |
| `.github/docs-map.yml` | Maps source paths to the doc pages that describe them |
| `scripts/auto-docs-gate.ts` | Decides whether the agent runs (tested in `src/__tests__/auto-docs-gate.test.ts`) |
| `scripts/auto-docs-context.ts` | Gathers the agent's context (tested in `auto-docs-context.test.ts`) |
| `scripts/auto-docs-guard.ts` | Used by the guard check (tested in `auto-docs-guard.test.ts`) |
| `.github/workflows/gh-aw-validate.yml` | Also compiles `.github/workflows/*.md` in strict mode |
| `website/content/docs/contributing.md` | What the bot does and how to opt out |

The scripts are TypeScript that Node 24 runs directly (type stripping), so the workflow needs no build step for
them. They live outside `src/` so they don't ship in the npm package.

## When it runs

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, labeled]
    branches: [main]
    paths: ['src/**', 'policies/**', 'infra/**', 'config/**', '!src/__tests__/**', '!src/__mocks__/**']
  workflow_dispatch:
```

**Manual runs.** `workflow_dispatch` takes a `branch` input. The gate looks up the open pull request from that
branch to `main` and fails with a clear message if there is none, because the docs commit and the comment both
go to that pull request. The agent job checks out the branch (`checkout.ref: ${{ inputs.branch }}`), and the
safe outputs target the pull request number the gate found.

```bash
gh workflow run auto-docs.lock.yml -f branch=<branch>
```

A manual run is an explicit request, so it runs on any type, on drafts, after an auto-docs commit and despite
`docs:skip`, but only on an open pull request from this repository. Only people with write access can run a
workflow. gh-aw also adds its reserved `aw_context` input to the form; leave it empty. Adding the
`docs:generate` label is the other way to run it on demand.

The compiler warns that the branch is checked out on the host before the build steps run. That is the same
trust as a pull request event, where the PR's code is built in the same steps: the branch must belong to this
repository and have an open pull request, and only writers can start the run.

The `docs_gate` job (`scripts/auto-docs-gate.ts`, fed from the pull request and its head commit) skips the
agent unless **all** of these hold. A skipped run shows as *skipped*, not failed.

0. **The App is configured.** While `AUTO_DOCS_APP_CLIENT_ID` is empty or still a `PLACEHOLDER` value, every
   run is skipped, so nothing is spent on inference that couldn't be pushed.
1. **It is not from a fork.** Safe outputs cannot push to a fork's branch, and fork PRs must not reach the
   engine's secrets. gh-aw also blocks forks by default (the compiled job condition checks the head repository).
2. **It is not a draft.** Drafts wait until `ready_for_review`.
3. **It is not opted out.** No `docs:skip` label (this wins over `docs:generate`).
4. **The event wasn't caused by the auto-docs App** (`vars.AUTO_DOCS_APP_SLUG` + `[bot]`).
5. For `labeled` events: **the label added is `docs:generate`**. Any other label is ignored, so labelling a PR
   doesn't start a paid run. A `docs:generate` label runs it even straight after an auto-docs commit.
6. Otherwise: **the head commit isn't the bot's own** (no `[auto-docs]` in its subject), and the PR title is a
   conventional-commit **`feat` or `fix`**, or the PR carries `docs:generate`.

## Context for the agent

`steps:` in the agent job run before the agent starts, outside the sandbox: `npm ci`, `npm run build`, then
`scripts/auto-docs-context.ts`, which writes to `/tmp/gh-aw/agent/auto-docs/`:

- `context.json`: changed files by kind (source, test, docs, policy, config), `candidateDocs` from
  `.github/docs-map.yml` (test files don't count), and `docsTouched`. If the author wrote docs, the agent
  reviews and fills gaps rather than rewriting theirs.
- `diff.patch`: the PR's diff, without lockfiles.
- `cli-help.txt`: `--help` for every command and subcommand, from the PR's own build. New or changed flags are
  the most common docs gap, and this gives the agent facts instead of leaving it to infer them from the diff.

## The agent

See `.github/workflows/auto-docs.md` for the full frontmatter. In short: `engine: copilot`,
`copilot-requests: write`, read-only `contents` and `pull-requests`, `network: [defaults, node]`, the GitHub
`pull_requests` and `repos` toolsets, `edit`, and a short bash allowlist (read-only file commands,
`npm run docs:validate`, `npm run docs:build`, and `git status/diff/log/show/add/commit`).

Every run that reaches the agent is told to end with exactly one comment, including when no docs changes are
needed.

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
   output in `cli-help.txt`. Mark anything uncertain with a `<!-- auto-docs: please check … -->` comment rather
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

1. Ship with `engine: copilot` and no `model`. gh-aw v1.4.0 then uses its own model routing (goal: cost,
   mode: auto) to pick a model per run; a repository variable `GH_AW_MODEL_AGENT_COPILOT` overrides it. Don't
   set `model: auto` with an `--auto-tier` argument: it fails at launch.
2. A weekly scheduled check (a Claude Code scheduled task, kept outside this workflow) watches `github/gh-aw` and
   reports when Fusion becomes selectable.
3. When `gh-aw#74970` ships, bump `GH_AW_VERSION`, set `engine.model: auto` and the Fusion tier the gh-aw
   docs name at that point, recompile with `gh aw compile auto-docs --strict`, and check one labelled run.
   Tier names seen in the issue discussion (`balance`, `hydrafusion-max`) aren't confirmed by any official doc
   yet, so don't copy them in unchecked.
4. Don't work around it by running the Copilot CLI in a plain Actions job: that loses the sandbox, firewall and
   threat detection this plan relies on.

### Restricting what it can change

The push safe output must only carry documentation. It is enforced in two places:

- **In the safe output:** `allowed-files` is an exclusive allowlist (`website/content/docs/**`,
  `website/docmd.config.js`, `README.md`); a patch touching anything else is refused. `protected-files` is
  `blocked`, with only `README.md` excluded, so lockfiles, `.github/` and other protected files can never be
  pushed.
- **In CI:** `auto-docs-guard.yml` checks every commit with `[auto-docs]` in its subject against the same list
  (`scripts/auto-docs-guard.ts`). A unit test keeps the two lists in step.

## The comment

One comment per PR, updated in place on each run (`replace-older-comments`), kept short:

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
  **auto-docs GitHub App** (see *GitHub App*), so CI and the docs build checks run on the docs commit too.
- That push re-triggers `auto-docs` itself (`synchronize`). The gate skips events caused by the App and head
  commits with `[auto-docs]` in the subject, so it stops there. `concurrency` per PR with
  `cancel-in-progress: true` stops overlapping runs on rapid pushes.
- `fallback-as-pull-request: false`: if the author pushes while the agent is working, the push fails rather than
  opening a second PR; the author's next push runs it again.
- The commit subject passes `conventional-commits.yml`: `docs(auto): <what was documented> [auto-docs]`.

## GitHub App

The safe-outputs job authenticates as a **dedicated GitHub App** (working name *HubHelper Docs Bot*), not with
`GITHUB_TOKEN`, so its commits trigger CI and are clearly attributed to the bot in the PR history.

- **Not the existing HubHelper App.** Our own guidance (`/docs/github-app/`, *Minimum Permissions*) says not to
  grant that App `Contents: Write`, because its key reads the whole organisation. A separate App keeps the
  write key small.
- **Permissions:** Contents: Read and write; Pull requests: Read and write; Metadata: Read. Nothing else: in
  particular no Workflows (so it can never change `.github/workflows/`), Administration, Secrets or
  Environments permission.
- **No bypass:** never add the App to a ruleset's or branch protection's bypass list.
- **Installation:** this repository only.
- **Repository variables:** `AUTO_DOCS_APP_CLIENT_ID` (the App's client ID) and `AUTO_DOCS_APP_SLUG` (its URL
  name; the gate uses `<slug>[bot]` to ignore the App's own pushes).
- **Environment secret:** `AUTO_DOCS_APP_PRIVATE_KEY`, in an `auto-docs` environment (see *Protecting the private
  key*). Only the `safe_outputs` and `conclusion` jobs name that environment, so only they can read it.
- **Signed commits:** gh-aw replays the agent's commits through GitHub's signed-commit API by default, so
  branches that require signed commits accept them.

### Setting it up

1. Create a GitHub App (Settings → Developer settings → GitHub Apps), with no webhook, and the permissions above.
2. Install it on this repository only.
3. Generate a private key, then replace the placeholders:

   ```bash
   gh variable set AUTO_DOCS_APP_CLIENT_ID --body "<client-id>"
   gh variable set AUTO_DOCS_APP_SLUG --body "<app-slug>"
   gh secret set AUTO_DOCS_APP_PRIVATE_KEY --env auto-docs < <path-to-private-key.pem>
   ```

   Then delete the downloaded `.pem` file: GitHub keeps no copy you need, and you can generate a new key at any
   time.
4. The `docs:generate` and `docs:skip` labels exist (the placeholder script below creates them).
5. Make sure Copilot is enabled for the organisation, so `copilot-requests: write` can bill inference to it.

**Placeholders.** `scripts/auto-docs-placeholders.sh` creates the `auto-docs` environment, the two variables
and the environment secret with `PLACEHOLDER` values (never overwriting existing ones), and the two labels, so
the names exist before the App does. While the client ID is a placeholder, the gate skips every run.

### Protecting the private key

A GitHub App with its private key in Actions is GitHub's recommended way for a workflow to act as a bot. It is
better than a personal access token (not tied to a person, finer permissions) and the key itself never reaches
GitHub's API: each run mints an installation token that lasts at most an hour, scoped to this repository and to
what the safe outputs need, and gh-aw revokes it when the job ends. The key is still a long-lived credential,
so:

- **Environment secret, not repository secret.** Repository secrets are readable by every job of every
  workflow in the repository, including third-party actions in CI. An environment secret is only given to jobs
  that name the environment. Here that is `safe_outputs` and `conclusion`; the gate, the agent job (which runs
  `npm ci` and builds the PR's code) and every other workflow never receive it.
- **Least privilege bounds the damage.** The App can do no more than someone with write access already can:
  push to branches and comment on pull requests in this one repository. It cannot change workflows, settings or
  secrets, and it isn't a bypass actor, so branch protection still applies to it.
- **Rotate.** Generate a new key, update the secret, then delete the old key in the App's settings (an App can
  hold more than one key, so there is no gap). Do this on a schedule (for example every 90 days), and at once if
  someone with write access leaves or a leak is suspected.
- **Don't keep copies.** Set the secret straight from the downloaded file and delete the file.

**What this does not stop.** `pull_request` runs use the workflow files from the PR's branch, so anyone with write
access could edit the workflow in their own PR to name the environment and print the key. Environment branch
rules don't help here: `pull_request` runs are matched as `refs/pull/<n>/merge`, so the rule this workflow needs
would admit any PR. Requiring reviewers on the environment would stop it, but then every run waits for a
person. Because the App's permissions don't go beyond what a writer already has, the practical risk is a writer
keeping bot access after their own access is removed, which rotation covers. If that is not acceptable, the
options are:

1. **Keyless tokens.** Exchange the job's GitHub OIDC token for a short-lived installation token through a token
   broker (for example Chainguard's Octo-STS, hosted or self-run), with a trust policy that only accepts this
   workflow on this repository. No private key is stored at all. This needs a custom token step instead of
   gh-aw's `github-app:` block.
2. **`GITHUB_TOKEN` only.** No extra credential, but CI doesn't run on the docs commit until the author pushes
   again.



## Security

- Agent is read-only; only the safe-outputs job writes, and only to the triggering PR's branch.
- No forks: their code and PR text never reach the engine or its credentials.
- The App's private key is an `auto-docs` environment secret, read only by the safe-output jobs (see
  *Protecting the private key*).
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

- Unit tests for the gate, context and guard scripts (`src/__tests__/auto-docs-*.test.ts`), including a check
  that every page in `docs-map.yml` exists and that the guard's list matches the workflow's `allowed-files`.
- `gh aw compile --strict --no-emit` for `.github/workflows/*.md` in `gh-aw-validate.yml`.
- After the App is set up: run it by hand on a test branch with an open PR, then label a few past `feat` PRs (for example the realtime stream and webhook monitoring
  PRs, reopened as test branches) with `docs:generate` and compare the output with the docs written by hand.
- The same with past `fix` PRs, including at least one that needed no docs change, to check the "no changes
  needed" comment and that the agent doesn't invent docs for internal fixes.

## Decisions

- **Engine:** Copilot on gh-aw's default model now; switch to Copilot Fusion when gh-aw supports it (see
  *Engine: Copilot Fusion*).
- **Scope:** `feat` and `fix` PRs run automatically; other types only with `docs:generate`.
- **No-change runs:** always post a short comment.
- **Push identity:** a dedicated GitHub App, not `GITHUB_TOKEN` and not the existing HubHelper App.
- **Rollout:** on for `feat` and `fix` PRs from day one; no label-only pilot.
- **README:** only sections that already cover the changed feature.
