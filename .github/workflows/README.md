# GitHub Workflows

This directory contains GitHub Actions workflows for the HubHelper project.

## Available Workflows

### 1. CI Workflow (`ci.yml`)

Runs on every push and pull request to ensure code quality.

**Triggers:**
- Push to any branch
- Pull requests

**Jobs:**
- Linting (Biome)
- TypeScript compilation
- Unit tests
- Coverage reporting (requires ≥75%)

### 2. Documentation Deployment (`deploy-docs.yml`)

Deploys documentation site to GitHub Pages.

**Triggers:**
- Push to `main` branch (when `website/**` changes)
- Manual workflow dispatch

**Deployment:**
- Builds the [docmd](https://docmd.io) static site in `website/` (`npm run docs:build`)
- Deploys `website/build` to GitHub Pages
- Available at: https://sdh100shaun.github.io/HubHelper/

### 3. npm Publishing (`npm-publish.yml`)

Publishes package to npm registry.

**Triggers:**
- GitHub Release (published)
- Manual workflow dispatch

**Requirements:**
- `NPM_TOKEN` secret configured
- Runs linting and build before publishing
- Publishes with provenance for security

### 4. gh-aw Validate (`gh-aw-validate.yml`)

Compiles the agentic workflows in `gh-aw/workflows/` with the pinned gh-aw CLI in strict mode (`--no-emit`), so
a broken workflow can't be released. It also compiles this repository's own agentic workflows
(`.github/workflows/*.md`, such as `auto-docs.md`).

**Triggers:**
- Push to `main` or `claude/**`, and pull requests to `main`, when `gh-aw/**` or `.github/workflows/*.md`
  changes
- Manual workflow dispatch

### Auto-docs (`auto-docs.md`, `auto-docs-guard.yml`)

`auto-docs.md` is a [GitHub Agentic Workflow](https://github.github.com/gh-aw/), compiled to
`auto-docs.lock.yml` with `gh aw compile auto-docs --strict`. On `feat` and `fix` pull requests to `main`
(and on any pull request labelled `docs:generate`), a Copilot agent drafts or updates the documentation in
`website/content/docs/`, pushes it to the pull request branch as a `docs(auto): … [auto-docs]` commit, and
posts one comment saying what it changed, or that nothing was needed. `docs:skip` turns it off for a pull
request; drafts and forks are skipped. To run it by hand on a branch with an open pull request to `main`:

```bash
gh workflow run auto-docs.lock.yml -f branch=<branch>
```

- `scripts/auto-docs-gate.ts` decides whether the agent runs; `scripts/auto-docs-context.ts` gathers the
  changed files, the candidate pages from `.github/docs-map.yml`, the diff and `--help` for every command.
- Pushes and comments go through a dedicated GitHub App, so CI runs on the docs commit. Configure
  `AUTO_DOCS_APP_CLIENT_ID` and `AUTO_DOCS_APP_SLUG` (repository variables) and `AUTO_DOCS_APP_PRIVATE_KEY`
  (a secret of the `auto-docs` environment, so only the safe-output jobs can read it). The App needs Contents
  and Pull requests write, on this repository only. `scripts/auto-docs-placeholders.sh` creates them with
  placeholder values, plus the environment and the two labels; runs are skipped until the client ID is real.
- `auto-docs-guard.yml` checks, independently, that every `[auto-docs]` commit only changes
  `website/content/docs/**`, `website/docmd.config.js` or `README.md`.

After editing `auto-docs.md`, recompile and commit the lock file:

```bash
gh aw compile auto-docs --strict
```

See `docs/AUTO_DOCS_WORKFLOW_PLAN.md` for the design.

### 5. Regression Tests (`regression.yml`)

Runs the Playwright regression suite after building the CLI and documentation.
Browser-free tests run in four parallel shards; existing browser tests run in
Chromium. Blob reports are uploaded from each test job.

**Triggers:**
- Push to `main` or `claude/**`
- Pull requests targeting `main`
- Manual workflow dispatch, with an `all_browsers` option to run Chromium,
  Firefox, WebKit and the mobile Chrome and Safari projects

For local commands and guidance on adding regression coverage, see
[Testing](../../CONTRIBUTING.md#testing).

### 6. Conventional Commits (`conventional-commits.yml`)

Checks that the pull request title and every commit subject follow
[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), using the types in `CLAUDE.md`.
Squash merges use the title as the commit message, so the title matters most. In commits, subjects that GitHub
and Copilot write themselves are skipped: merge commits, the Revert button's default title, committed review
suggestions and browser edits (`Update <file>`), the Copilot coding agent's `Initial plan` and Copilot
Autofix's `Potential fix for …`. The title gets no such exemption, and nor does a pull request's only commit,
because the repository's squash setting uses a lone commit's message instead of the title.
Commits are listed with `git log`, so pull requests of any size are fully checked, and the step fails if they
cannot be listed. The check lives in
`scripts/check-conventional-commits.mjs`, which you can also run locally:

```bash
node scripts/check-conventional-commits.mjs --title "feat(api): add a thing"
git log --format=%s origin/main..HEAD | node scripts/check-conventional-commits.mjs
```

**Triggers:**
- Pull requests targeting `main`: opened, reopened, new commits, and title edits

To block merges that fail it, add **Conventional Commits** as a required status check in the `main`
branch ruleset.

## Running HubHelper on a schedule

The old `scheduled-security-scan.yml` example has been removed. HubHelper now ships a
[GitHub Agentic Workflow](https://github.github.com/gh-aw/) in `gh-aw/`, which runs a weekly HubHelper scan and
has an agent triage the results into a digest discussion and issues. It lives outside `.github/workflows/`, so it
never runs in this public repository.

Install it into a **private** security repository in your organisation:

```bash
gh aw add sdh100shaun/HubHelper/gh-aw
```

See the [agentic workflow guide](https://sdh100shaun.github.io/HubHelper/docs/agentic-workflows/) for the
GitHub App, secrets and customisation.

## Workflow Security

### Best Practices

1. **Use GitHub Apps instead of tokens** for automated workflows
   - Tokens expire automatically (1 hour)
   - Better audit trail
   - Separate identity from users
   - See [GitHub App documentation](https://sdh100shaun.github.io/HubHelper/docs/github-app/)

2. **Store secrets securely**
   - Use repository/organization secrets
   - Never commit tokens to git
   - Limit access to secrets

3. **Review workflow permissions**
   - Use minimum required permissions
   - Avoid `write-all` or `contents: write` unless necessary

4. **Monitor workflow runs**
   - Check Actions tab regularly
   - Review artifacts and logs
   - Investigate failed runs

## Troubleshooting

### Workflow doesn't run on schedule

- Verify workflow is on default branch (main/master)
- Check Actions are enabled in repository settings
- Scheduled workflows pause after 60 days of repository inactivity
- Run manually to reactivate

### "Bad credentials" error

- Verify App ID is correct
- Check private key is complete (including BEGIN/END lines)
- Ensure GitHub App is installed on organization
- Regenerate private key if needed

### "Resource not accessible by integration"

- Check GitHub App permissions
- Verify app has required permissions:
  - Actions: Read
  - Pull requests: Read
  - Metadata: Read
- Save permissions and wait 60 seconds for propagation

### No artifacts uploaded

- Check workflow completed successfully
- Verify upload-artifact step ran
- Artifacts expire after retention period (90 days default)
- Download before expiration


