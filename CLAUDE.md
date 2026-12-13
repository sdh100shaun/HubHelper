# Project Guidelines for Claude Code

## Pre-Commit Checklist

**CRITICAL**: Before committing and pushing ANY changes, Claude MUST run ALL of the following checks and ensure they pass:

### 1. Linting
```bash
npm run lint
```
- **MUST** pass with zero errors and zero warnings
- If errors exist, run `npm run lint:fix` or manually fix them
- **NEVER** commit code with linting errors

### 2. Build
```bash
npm run build
```
- **MUST** compile successfully with zero TypeScript errors
- Deprecation warnings are acceptable
- **NEVER** commit code that doesn't compile

### 3. Tests
```bash
npm test
```
- All tests **MUST** pass
- If tests fail, fix the issues before committing
- **NEVER** commit code with failing tests

### 4. SBOM Generation (if applicable)
```bash
npm run sbom:generate
```
- Run if changes affect dependencies
- Ensure SBOM generates without errors

## Complete Pre-Commit Command

Run this before EVERY commit:

```bash
npm run lint && npm run build && npm test
```

If ANY of these fail, **DO NOT COMMIT**.

## Commit Message Format

This project uses **Conventional Commits**. Every commit message MUST follow this format:

```
<type>(<scope>): <subject>

[optional body]

[optional footer]
```

### Allowed Types
- `feat` - New feature
- `fix` - Bug fix
- `docs` - Documentation changes
- `style` - Code style/formatting
- `refactor` - Code refactoring
- `perf` - Performance improvements
- `test` - Test changes
- `build` - Build system changes
- `ci` - CI configuration changes
- `chore` - Maintenance tasks
- `security` - Security improvements
- `revert` - Revert previous commit

### Examples
```bash
feat(lists): add repository list management
fix(lint): resolve biome configuration issues
docs(readme): update installation instructions
```

## Code Quality Standards

### TypeScript
- Use strict type checking
- Avoid `any` types (warnings acceptable in tests)
- Prefer interfaces over types for objects
- Use `unknown` instead of `any` when type is truly unknown

### Code Style
- 2-space indentation
- Single quotes for strings
- Semicolons required
- 100-character line width
- Trailing commas (ES5 style)

### Documentation Language
- All user-facing documentation must use **UK English** spellings
- Use "organisation" (not "organization"), "customise" (not "customize"), "colour" (not "color"), "behaviour" (not "behavior"), "analyse" (not "analyze") in prose
- Technical terms, CLI command names (`analyze`), JSON field names, and code remain unchanged

### Error Handling
- Log caught errors with `formatError(error)` from `src/utils/debug.ts`; never pass an `Error` object to `console.*`,
  which prints its stack trace (and so internal paths) even outside debug mode
- Always handle errors gracefully
- Provide meaningful error messages
- Log errors without exposing sensitive data
- Use try-catch for async operations

### Testing
- Maintain >75% code coverage per file
- Test both success and failure cases
- Mock external dependencies
- Use descriptive test names

## File Organization

```
src/
├── types/           # TypeScript interfaces
├── services/        # Business logic
├── analyzers/       # Analysis engines
├── reporters/       # Output formatters
└── __tests__/       # Test files

website/             # Public docs site (docmd) — see "Documentation Site"
├── content/docs/    # User-facing documentation pages (Markdown)
└── content/index.md # Landing page (hand-written HTML)
docs/                # Internal plans, specs and RFCs (not published)
.claude/            # Claude-specific files
```

## Git Workflow

All branches, commit messages, and pull request titles **MUST** follow the [Conventional Commits v1.0.0](https://www.conventionalcommits.org/en/v1.0.0/) specification.

### Conventional Commits Format

```
<type>[optional scope]: <description>

[optional body]

[optional footer(s)]
```

**Allowed types:**

| Type | When to use |
|------|-------------|
| `feat` | New feature (triggers MINOR version bump) |
| `fix` | Bug fix (triggers PATCH version bump) |
| `docs` | Documentation changes only |
| `style` | Formatting, whitespace — no logic change |
| `refactor` | Code restructure with no feature/fix |
| `perf` | Performance improvement |
| `test` | Adding or correcting tests |
| `build` | Build system or dependency changes |
| `ci` | CI/CD configuration changes |
| `chore` | Maintenance tasks (no src/test change) |
| `security` | Security improvements |
| `revert` | Reverts a previous commit |

**Breaking changes** — append `!` after the type or add a `BREAKING CHANGE:` footer:
```
feat(api)!: remove deprecated endpoint
```
Breaking changes correlate with a MAJOR semver bump.

**Scope** — optional, in parentheses, describes the module affected:
```
fix(auth): handle expired token refresh correctly
```

### Branch Naming

Branches must embed the conventional commit type in the name:

```
claude/<type>/<short-description>-<suffix>
```

Examples:
- `claude/feat/realtime-stream-PcL6i`
- `claude/fix/token-refresh-H5bVu`
- `claude/chore/update-deps-H5bVu`

Rules:
- Must start with `claude/`
- Must include the conventional commit `<type>` segment
- Must end with a short unique suffix (e.g. `-H5bVu`) for tracking

### Pull Request Titles

PR titles **must** follow the same format as a conventional commit subject line:

```
<type>[optional scope]: <description>
```

Examples:
- `feat(stream): add realtime GitHub activity stream with policy evaluation`
- `fix(auth): handle expired token edge case`
- `chore(deps): bump @octokit/rest to 21.x`

The PR title is used as the squash-merge commit message, so it must be valid on its own.

### Pushing Changes
- Always use: `git push -u origin <branch-name>`
- If push fails due to network, retry up to 4 times with exponential backoff

### Before Creating PR
1. ✅ All checks pass (lint, build, test)
2. ✅ Branch name follows `claude/<type>/<description>-<suffix>` pattern
3. ✅ PR title follows conventional commit format
4. ✅ Commit messages follow conventional commit format
5. ✅ Documentation updated (if applicable)
6. ✅ CHANGELOG updated (for user-facing changes)
7. ✅ No sensitive data in commits
8. ✅ Plan files checked for sensitive information (see "Plans and Design Docs Are Public")

## Security Practices

### Secrets Management
- **NEVER** commit tokens, passwords, or API keys
- **NEVER** put sensitive data (tokens, passwords, API keys, real org/user names from production, customer data, internal URLs, real example outputs containing secrets) into plan files, RFCs, design docs, issue bodies, PR descriptions, or commit messages — use placeholders like `<token>`, `<org>`, `$GITHUB_TOKEN` instead
- Use environment variables (`process.env`)
- Store sensitive config in `.env` (gitignored)
- Use `.env.example` for templates

### Plans and Design Docs Are Public
This repository is public, so every pushed plan, spec or RFC (`docs/`, `docs/rfcs/`, `.claude/`) is
published. Before committing or pushing a new or changed plan file, Claude **MUST** review the diff for
sensitive information and redact anything found:
- Tokens, keys, passwords, webhook URLs, private keys, AWS account IDs or ARNs
- Real organisation, repository or user names other than this project's own; use `<org>`, `myorg`, `<user>`
- Email addresses: use `example.com` addresses only (RFC 2606), never a domain that could be real
- Internal or private URLs and hostnames, including Claude session links (`claude.ai/code/session_...`),
  API Gateway or relay endpoints, and local paths such as `/home/...`, `/Users/...` or scratchpad paths
- Real output from production runs, customer data or security findings about real systems

Quick scan before pushing (review every match by hand; no match is not proof of safety):
```bash
git diff --cached -- docs .claude | grep -nE \
  'gh[pousr]_|github_pat_|AKIA|xox[abpr]-|hooks\.slack\.com|webhook\.office\.com|BEGIN .*KEY|arn:aws:|[0-9]{12}|@[A-Za-z0-9.-]+\.[a-z]{2,}|https?://|/home/|/Users/|claude\.ai/code'
```
If something sensitive has already been pushed, redact it in a new commit and tell the user: it remains in
git history, and a real secret must be revoked or rotated, not just removed.

### Dependencies
- Run `npm audit` regularly
- Update vulnerable dependencies promptly
- Generate SBOM for supply chain transparency

### Error Messages
- Sanitize errors before logging
- Don't expose internal paths or secrets
- Provide helpful but safe error messages

## Documentation Requirements

### Code Comments
- Add comments for non-obvious logic
- Document public APIs with JSDoc
- Explain WHY, not WHAT
- Keep comments up-to-date

### User Documentation
- Update README.md for new features
- Create detailed user guides in `website/content/docs/` and add them to `navigation` in `website/docmd.config.js`
- Include examples and use cases
- Add troubleshooting sections

## CI/CD Integration

### GitHub Actions Workflows
- All PRs trigger CI validation
- Commits must pass: lint, build, test, security audit
- Conventional commits validated automatically (`conventional-commits.yml`: PR title and commit subjects)
- SBOM generated on releases

### Local Validation
Before pushing, run:
```bash
# Full validation suite
npm run lint && npm run build && npm test && npm run sbom:generate

# Quick check
npm run lint && npm run build
```

## Common Issues & Solutions

### Linting Failures
**Problem**: Biome config version mismatch  
**Solution**: Update biome.json schema version to match CLI

**Problem**: Import order errors  
**Solution**: Run `npm run lint:fix`

### Build Failures
**Problem**: TypeScript errors  
**Solution**: Fix type errors, avoid `any` types

### Test Failures
**Problem**: Tests not running  
**Solution**: Ensure jest is installed: `npm install`

**Problem**: `jest-haste-map: duplicate manual mock found: chalk` warning  
**Solution**: Already fixed — `jest.config.js` excludes `/dist/` via `modulePathIgnorePatterns`. Do not remove that entry.

## Performance Guidelines

- Use pagination for API calls
- Implement caching where appropriate
- Avoid blocking operations
- Use async/await for I/O
- Batch API requests when possible

## Accessibility

- Use descriptive variable names
- Keep functions small and focused
- Avoid deep nesting (max 3 levels)
- Write self-documenting code
- Add comments for complex algorithms

## Review Checklist

Before considering work complete, verify:

- [ ] All checks pass (lint, build, test)
- [ ] Conventional commit format used
- [ ] No TODO or FIXME comments without issues
- [ ] Documentation updated
- [ ] No console.log in production code
- [ ] Error handling in place
- [ ] Tests written and passing
- [ ] No hardcoded values (use config)
- [ ] Type-safe (no `any` unless justified)
- [ ] Security considered
- [ ] Performance acceptable
- [ ] Code reviewed (self-review minimum)

## Getting Help

- Check existing issues
- Review documentation in docs/
- Read CONTRIBUTING.md
- Check SECURITY.md for security concerns
- Review implementation plans in .claude/

---

**Remember**: Quality over speed. Taking time to run checks prevents pipeline failures and maintains codebase health.

**Always run the full check suite before committing:**
```bash
npm run lint && npm run build && npm test
# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

HubHelper (`@sdh100shaun/hubhelper`) is an AI-powered **policy-driven** security analysis tool for GitHub organizations. It uses declarative YAML policies to define security controls, evaluate compliance, and generate standardized reports (console, JSON, HTML, SARIF, compliance frameworks).

### Policy-Driven Architecture

HubHelper uses a declarative policy engine instead of hardcoded detection logic:

- **Control Catalog** (`policies/catalog.yaml`) — Defines the security controls with evaluator configurations, framework mappings (NIST 800-53, CIS Controls), and default severities
- **Policy Profiles** (`policies/*.yaml`) — Customizable profiles (default, strict) that reference catalog controls and apply tailoring
- **Evaluators** (`src/evaluators/`) — Pluggable control evaluators registered via decorators
- **Policy Engine** (`src/policy/`) — Loads policies, resolves controls, executes evaluators, aggregates results

**Key Benefit:** Security teams can customize controls, severities, and thresholds by editing YAML files without code changes.

## Commands

```bash
# Build
npm run build            # TypeScript compilation (tsc) → dist/

# Dev
npm run dev              # Run with tsx (e.g. npm run dev analyze --org myorg --days 30)

# Test
npm test                 # Jest (ESM via ts-jest)
npm run test:watch       # Watch mode
npm run test:coverage    # Coverage report (text + lcov + html)

# Lint & Format (Biome)
npm run lint             # biome check .
npm run lint:fix         # biome check --apply .
npm run format           # biome format --write .

# Documentation site (docmd, npm workspace in website/)
npm run docs:start       # Dev server with live reload at http://127.0.0.1:3000/
npm run docs:build       # Build to website/build/
npm run docs:serve       # Serve the build at http://localhost:3000/HubHelper/
npm run docs:validate    # Check internal links
```

## Architecture

**CLI entry point:** `src/index.ts` — `analyze` loads the policy (`src/cli/analyze-policy.ts`) before fetching, so a bad
profile fails before any GitHub call. Commander.js with `analyze`, `check-repo`, `query`, `watch` (polling, or `--mode webhook`), and `stream` commands.

**Policy-driven data flow:**
```
GitHubFetcher → PolicyEngine.evaluate() → Evaluators (9 controls) → PolicyEngineResult → Reporters
                                                                                          ├─ Console
                                                                                          ├─ JSON
                                                                                          ├─ HTML
                                                                                          ├─ SARIF (GitHub Code Scanning)
                                                                                          └─ Compliance (frameworks)
```

**Realtime stream data flow (`stream` command):**
```
GitHubEventsFetcher (ETag polling) → RealtimeOrchestrator → PolicyEngine.evaluate()
                                                           → StreamReporter (per-event violations)
```

**Webhook org monitoring (`watch --mode webhook`, hosted receiver):**
```
GitHub App webhook → hosted/receiver (Lambda) → WebhookEventHandler (verify, parse, owner lookup, de-dupe)
                                               ├─ NotificationDispatcher → Slack / Teams
                                               └─ RelayBroadcaster → WebSocket relay → RelayClient
                                                                                     → WebhookWatchRunner (CLI)
```
The handler is shared: the Lambda verifies signatures; the CLI trusts the IAM-authorised relay.

### Core Components

- **policies/** — YAML-based security policies
  - `catalog.yaml` — Control definitions with framework mappings
  - `default.yaml` — Balanced security profile (default)
  - `strict.yaml` — Stricter thresholds and elevated severities
  - `branch-protection.yaml` — HH-GH-021 only; used for the compliance verdict on webhook alerts

- **policy/** — Policy engine infrastructure
  - `engine.ts` — Orchestrates policy evaluation; `includesControl(id)` tells callers whether a control will run,
    so data only one control needs is fetched only when that control is in the profile;
    `getControlParameters(id)` gives its resolved parameters. `evaluate(...)` takes an optional last
    `OrgEvaluationData` argument for organisation-level data (`sbomOrg`, `actionsSupplyChain`)
  - `loader.ts` — Parses and validates YAML policies; `resolveCatalogPath` only allows a `.yaml`/`.yml` catalogue
    inside the profile's directory or the working directory (symlinks resolved)
  - `resolver.ts` — Resolves controls with tailoring
  - `evaluator-registry.ts` — Decorator-based evaluator registration
  - `types.ts` — Zod schemas and TypeScript types

- **evaluators/** — Control evaluators (registered via `@registerEvaluator`)
  - `base-evaluator.ts` — Shared parameter validation and utilities
  - `self-merge-evaluator.ts` — HH-GH-001: Detects self-merged PRs
  - `security-pr-classifier.ts` — HH-GH-003: Identifies security PRs
  - `disabled-actions-evaluator.ts` — HH-GH-004: Flags disabled Actions
  - `paused-workflow-evaluator.ts` — HH-GH-005: Detects paused workflows
  - `disabled-workflow-evaluator.ts` — HH-GH-006: Detects disabled workflows
  - `action-failure-evaluator.ts` — HH-GH-008: Monitors action failures
  - `repeated-failure-classifier.ts` — HH-GH-007: Repeated failures
  - `security-pr-volume-evaluator.ts` — HH-GH-009: Meta-control for PR volume
  - `default-branch-protection-evaluator.ts` — HH-GH-021: Default branch protection (exports
    `branchProtectionGaps`, reused for `<org>/.github`)
  - `sbom-presence-evaluator.ts` — HH-GH-022: SBOM generated or present (org ruleset, committed file, release
    asset or repository workflow); organisation findings come from `context.sbomOrg`
  - `actions-supply-chain-evaluator.ts` — HH-GH-023: Actions policy settings (restricted, SHA pinning
    required) and risky actions in use; data from `context.actionsSupplyChain`

- **reporters/** — Output formatters
  - `console-reporter.ts` — Terminal output (chalk/ora)
  - `json-reporter.ts` — JSON export
  - `html-reporter.ts` — HTML reports
  - `sarif-reporter.ts` — SARIF 2.1.0 (GitHub Code Scanning integration)
  - `compliance-reporter.ts` — Framework compliance reports (NIST, CIS)
  - `stream-reporter.ts` — Compact per-event stream output for the `stream` command
  - `webhook-reporter.ts` — Console output for `watch --mode webhook`

- **services/** — GitHub API integration
  - `github-fetcher.ts` — Octokit client for repos, PRs, workflows
  - `github-events-fetcher.ts` — ETag-based polling of `/orgs/{org}/events` for the `stream` command
  - `watch-orchestrator.ts` — Continuous monitoring mode
  - `realtime-orchestrator.ts` — Per-event policy evaluation loop for the `stream` command
  - `state-manager.ts` — Stateful change detection
  - `change-detector.ts` — Issue deduplication
  - `webhook-watch.ts` — `watch --mode webhook`: listens on the relay and prints or forwards alerts
  - `branch-protection-fetcher.ts` — Effective default-branch protection (classic + active rulesets)
  - `sbom/` — HH-GH-022 data: `collect.ts` (`collectSbomData`, called by `analyze` only when
    `engine.getControlParameters('HH-GH-022')` is defined), `sbom-org-fetcher.ts` (org rulesets and the workflow
    in `<org>/.github`), `sbom-fetcher.ts` (per-repository evidence), `sbom-files.ts` (pure helpers). Request
    failures record the HTTP status only; a repository that could not be read and has no evidence gets a low
    `sbom-not-assessed` finding. Evidence is written by repository authors, so it is checked, not trusted:
    committed files are read, only checked organisation rulesets count, and profile globs are limited
  - `actions/` — HH-GH-023 data: `collect.ts` (`collectActionsData`, called by `analyze` only when the control is
    in the profile; `describeActionsCollection` gives its status line), `actions-policy-fetcher.ts` (organisation
    Actions policy), `actions-supply-chain-fetcher.ts` (follows composite actions and reusable workflows; checks
    advisories, own-repository SHAs and archived repositories, cached per run, capped at 200 actions),
    `action-references.ts` (pure `uses:` and version parsing). HubHelper checks the Actions policy's settings
    and never keeps its own allow-list or pinning check
  - `webhooks/` — Shared webhook core: signature check, event parsing, owner lookup (cached, with a
    timeout), alert building, relay client and SigV4 presigner, and `compliance-verdict.ts`, which
    re-runs the policy engine on the changed repository (HH-GH-021 only; other controls are not assessed)
  - `webhooks/defaults.ts` — Every webhook timeout, retry, cache and relay value. The hosted time
    budget is derived from GitHub's 10-second limit; `webhook-defaults.test.ts` checks the values still
    fit GitHub's and API Gateway's limits. Change values here, not inline, and update the guide's figures.
  - `webhooks/notifiers/` — Slack and Teams notifiers, YAML alert routing, retries within a time budget,
    and secret resolution (webhook URLs are secrets and are redacted from errors)

- **templates/org-github/** — Starter files for `<org>/.github` (SBOM workflow, workflow template, example ruleset).
  Not shipped in the npm package; `sbom-files.test.ts` checks they pass HubHelper's own checks

- **hosted/** — AWS Lambda entry points for hosted mode, deployed by `infra/template.yaml` (AWS SAM)
  - `lambda.ts` — Builds the receiver once per cold start; WebSocket `$connect`/`$disconnect`/`$default`
  - `receiver.ts` — HTTP handler: alert, relay, record the delivery
  - `delivery-ledger.ts` / `connection-store.ts` — DynamoDB tables for handled deliveries and relay connections
  - `relay-broadcaster.ts` — Posts events to relay connections; `secrets-manager-resolver.ts` — cached secrets

- **analyzers/** — AI-powered analysis
  - `security-analyzer.ts` — Legacy analyzer (deprecated, use policy-driven)
  - `ai-analyzer.ts` — Pattern analysis via `@github/copilot-sdk`

- **utils/** — Security and validation
  - `input-validator.ts` — GitHub token/org/days validation
  - `path-validator.ts` — Path traversal prevention
  - `html-sanitizer.ts` — XSS prevention
  - `security-utils.ts` — Shared `isSecurityRelated()` helper (keyword/label/file detection)
  - `debug.ts` — Debug mode (global `--debug` or `HUBHELPER_DEBUG=1`); `ConsoleReporter.printError` only prints stack
    traces when it is on. Log caught errors with `formatError(error)`, never by passing the `Error` to `console.*`
    (Node then always prints the stack)

- **types/index.ts** — Core interfaces: `Repository`, `PullRequest`, `Workflow`, `SecurityIssue`, `AnalysisResult`, `OrganizationActivity`, `GitHubEvent`, `StreamConfig`, `StreamEventResult`

## Documentation Site

The public site (https://sdh100shaun.github.io/HubHelper/) is built with **docmd** (`@docmd/core`, pinned exactly because it is pre-1.0) from the `website/` npm workspace. It replaced Docusaurus, whose build chain carried most of the repo's `npm audit` findings. See `website/README.md` for full details.

- **Config** — `website/docmd.config.js`: base path comes from `url`; sidebar order is the explicit `navigation` array (frontmatter such as `sidebar_position` is ignored); menubar, footer and theme live under `layout`/`theme`.
- **Plugins** — docmd enables every bundled plugin by default. Keep the explicit `plugins` block: only search, SEO, sitemap and llms are on; the AI assistant (hosted relay), analytics, git, OpenAPI, Mermaid, MDX, OKF and playground are off. Do not enable anything that sends data to a third party without asking.
- **Content** — Markdown in `website/content/docs/`. Use absolute site links (`/docs/getting-started/`). Callouts use `::: callout tip "Title"` … `:::` (types: info, tip, warning, danger, success). Give every code fence a language (`text` for plain output).
- **Landing page** — `website/content/index.md` is hand-written HTML with `noStyle: true`; docmd passes it through without Markdown processing. Styles: `website/assets/css/hubhelper.css`; behaviour: `website/assets/js/landing.js`. Keep its links relative.
- **Theme** — dark-only HubHelper palette in `hubhelper.css`; text colours must meet WCAG AAA. `e2e/accessibility.spec.ts` runs axe against the built site (CI: `playwright.yml`).
- **Verify a docs change** — `npm run docs:validate` and `npm run docs:build` must succeed with no warnings; for layout/styling changes also serve the build and run the accessibility tests.

## Working with Policies

### Adding a New Control

1. **Define in catalog** (`policies/catalog.yaml`):
   ```yaml
   - id: HH-GH-010
     statement: New control statement
     family: pull-request
     evaluator:
       kind: github.pull-request
       detector: new-detector
       parameters:
         - name: threshold
           type: number
           required: false
     default-severity: medium
     mappings:
       NIST-800-53: [CM-3]
   ```

2. **Create evaluator** (`src/evaluators/new-detector-evaluator.ts`):
   ```typescript
   @registerEvaluator('new-detector')
   export class NewDetectorEvaluator extends BaseEvaluator {
     readonly controlId = 'HH-GH-010';
     readonly kind = 'github.pull-request' as const;
     
     async evaluate(context, parameters, severity): Promise<EvaluationResult> {
       // Implementation
     }
   }
   ```

3. **Add to profiles** (`policies/default.yaml`, `policies/strict.yaml`):
   ```yaml
   controls:
     include:
       - HH-GH-010
     tailoring:
       - id: HH-GH-010
         severity: high  # Override default
   ```

### Customizing Existing Controls

Edit profiles to tailor controls without touching code:
- Change severity levels
- Adjust parameter values (thresholds, keywords, etc.)
- Enable/disable controls via `include` list

## Key Conventions

- **ES Modules** — `"type": "module"` in package.json; TypeScript targets ES2022
- **Biome** for linting/formatting — 100-char line width, 2-space indent, single quotes, trailing commas (ES5)
- **Tests** live in `src/__tests__/` matching `*.test.ts`; mocks in `src/__mocks__/`
- **Node >=24** required; CI tests against 24, 26
- **No linter suppression comments** outside of test files — `biome-ignore` and similar suppression comments are only allowed in `src/__tests__/**/*.test.ts` files. Production code in `src/` must pass linting without suppressions.
- **Evaluator registration** — Use `@registerEvaluator('detector-name')` decorator to register evaluators
- **Control IDs** — Format: `HH-GH-###` (HH = HubHelper, GH = GitHub, ### = sequential number)

## Quality Gates

All work sessions must satisfy these standards before considering work complete:

1. **Linting** — `npm run lint` must pass with zero errors or warnings.
2. **Unit tests** — `npm test` must pass with zero failures.
3. **Test coverage** — Every new or modified function must have corresponding tests in `src/__tests__/`.
4. **CI compatibility** — Changes must pass the full GitHub Actions CI matrix (`npm run lint`, `npm run build`, `npm test` across Node 24/26). Run `npm run lint && npm run build && npm test` locally before finishing.

## Environment Variables

```
GITHUB_TOKEN=<personal_access_token>
GITHUB_ORG=<organization_name>
```
