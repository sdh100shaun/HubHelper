# GitHub Copilot Instructions

## Commands

```bash
# Build
npm run build            # TypeScript → dist/ via tsc
npm run dev              # Run without building: tsx src/index.ts [command] [options]

# Test
npm test                 # Full suite (Jest + ts-jest, ESM mode)
npm run test:watch       # Watch mode
npm run test:coverage    # Coverage report to coverage/
npx jest --testPathPattern=security-analyzer   # Run a single test file by name
npm run test:regression:node  # Browser-free Playwright regression tests
npm run test:regression       # Node and Chromium Playwright regression tests

# Lint & Format (Biome — not ESLint)
npm run lint             # Check
npm run lint:fix         # Auto-fix
npm run format           # Format in place

# Pre-commit gate (must all pass)
npm run lint && npm run build && npm test

# Documentation site (docmd, in website/)
npm run docs:start       # Dev server with live reload
npm run docs:build       # Build to website/build/
npm run docs:serve       # Serve the build at http://localhost:3000/HubHelper/
npm run docs:validate    # Check internal links
```

Requires **Node.js 24+**.

## Documentation site

The public docs are built with [docmd](https://docmd.io) from the `website/` workspace (it replaced Docusaurus). Pages are Markdown in `website/content/docs/`; the sidebar is the `navigation` array in `website/docmd.config.js`; the landing page `website/content/index.md` is hand-written HTML. Callouts use `::: callout tip "Title"` … `:::`. Keep the explicit `plugins` block that disables the AI assistant, analytics and other plugins docmd would otherwise enable. See `website/README.md`.

## Architecture

**Entry point:** `src/index.ts` — Commander.js CLI with commands: `analyze`, `check-repo`, `watch`, `list` (subcommands), `report`.

**Data flow for `analyze`:**
```
GitHubFetcher → SecurityAnalyzer → AIAnalyzer → Reporters (console / JSON / HTML)
```

**Layer responsibilities:**
- `src/services/github-fetcher.ts` — All Octokit API calls; fetches repos, PRs, workflows
- `src/analyzers/security-analyzer.ts` — Detects: self-merges, security PRs, disabled Actions, paused/disabled workflows
- `src/analyzers/ai-analyzer.ts` — Risk patterns and recommendations via `@github/copilot-sdk`
- `src/analyzers/compliance-analyzer.ts` — Member profile compliance (name/email policy)
- `src/services/compliance-checker.ts` — Fetches org members and delegates to ComplianceAnalyzer
- `src/services/repository-list-manager.ts` — CRUD for named repo lists; persisted to `.gh-lists/lists.json`
- `src/services/list-report-generator.ts` — Generates `ListReport` from a saved repo list
- `src/reporters/` — Console (chalk/ora), JSON, HTML, CSV, Markdown output formatters
- `src/utils/` — Input validation, path traversal prevention, HTML sanitization (XSS)
- `src/types/index.ts` — All shared interfaces; `src/types/watch.ts` — watch-mode types

**Key types** (from `src/types/index.ts`): `Repository`, `PullRequest`, `Workflow`, `SecurityIssue`, `AnalysisResult`, `ComplianceResult`, `RepositoryList`, `ListReport`.

## Key Conventions

### ES Modules
The project uses `"type": "module"`. TypeScript imports **must** use `.js` extensions even when importing `.ts` source files:
```ts
import { GitHubFetcher } from './services/github-fetcher.js';  // ✅
import { GitHubFetcher } from './services/github-fetcher';     // ❌
```

### Testing
- Tests live in `src/__tests__/*.test.ts`; module mocks in `src/__mocks__/`
- Jest uses `ts-jest/presets/default-esm` with `moduleNameMapper` to strip `.js` extensions at runtime
- `src/index.ts` is excluded from coverage collection
- Mock external dependencies (Octokit, fs, chalk) — never hit the network in tests
- When adding a feature, add or extend Playwright regression tests covering its observable behaviour and relevant failure or edge cases. Keep tests deterministic, independent and parallel-safe; mock external services and avoid secrets or live network access.
- Put browser-free regression tests in `e2e/regression/node/` and browser UI tests in the relevant `e2e/` suite. Before running the node suite, run `npm run build` and `npm run docs:build`. For browser tests, install the required Playwright browser and serve the built docs with `npm run docs:serve`.

### Biome (not ESLint)
- `noExplicitAny` is a **warning** (not error), but avoid `any` in production code
- `noNonNullAssertion` is **off** — non-null assertions (`!`) are permitted where safe
- Run `npm run lint:fix` to auto-resolve import order and formatting issues

### Security utilities (always use these)
All user-supplied strings must be validated before use:
- `validateOrganizationName`, `validateGitHubToken`, `validateDays` — from `src/utils/input-validator.ts`
- `validateFilePath` — from `src/utils/path-validator.ts`; prevents path traversal; enforces allowed extensions
- `sanitizeHtml` — from `src/utils/html-sanitizer.ts`; use in HTML reporters before injecting user content

### Documentation language
All user-facing documentation must use **UK English** spellings: "organisation", "customise", "colour", "behaviour", "analyse". Technical terms, CLI command names, JSON field names, and source code are exempt.

### Commit format (Conventional Commits)
```
<type>(<scope>): <subject>
```
Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `security`, `revert`

### Environment variables
```
GITHUB_TOKEN=<pat>
GITHUB_ORG=<org-name>
```
Read from `.env` (via dotenv) or passed with `--token` / `--org` flags. Never hardcode.

### Repository list storage
Lists are stored locally in `.gh-lists/lists.json` (relative to CWD). The `RepositoryListManager` handles atomic writes via rename. Format: `org/repo` strings inside named list objects.
