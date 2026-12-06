# HubHelper regression suite (Playwright, GitHub Actions)

## Problem
The repo has Playwright e2e only for HTML reports, auth structure, and docs accessibility. There is no regression coverage of the CLI, the non-HTML reporters, policies, or the docs site. Add a fast, offline, deterministic, fully parallel suite.

## Approach
Playwright tests with no network or secrets (the GitHub API is never called), in `e2e/regression/`:

1. **cli/**: spawn the built `dist/index.js` per test in an isolated temp cwd and temp HOME, so tests never share state.
   `--help`/`--version`/each subcommand help (option surface), unknown command exit code, `list create/add/remove/show/repos/delete` including duplicate/invalid repo errors, `query --from` validation (bad path, traversal, non-JSON, wrong shape), missing org/token errors.
2. **reporters/**: in-process using fixtures. JSON (schema version), CSV, Markdown, SARIF (valid structure/rules), compliance (JSON/MD/HTML), console output with chalk stripped.
3. **policy/**: every `policies/*.yaml` loads and resolves, catalog is valid; PolicyEngine on fixture data gives expected findings per evaluator; custom policy errors.
4. **security utils**: path-validator, input-validator, html-sanitizer regressions.
5. **docs/**: build the site once and check the built files for every page under `website/content/docs` in parallel (page built, title and heading, internal links resolve under the `/HubHelper/` base path). No server or browser is needed; the existing accessibility tests load the served site in a browser.
6. Existing e2e (reports, auth, a11y) stays and is included.

## Speed / parallelism
- `fullyParallel: true`; workers use all CPUs in CI; per-test isolated temp dirs mean no serial dependencies.
- CLI/reporter/policy/util tests need no browser, so they run in a separate `regression-node` project with no browser launch cost; browsers only for HTML and docs.
- Run compiled `dist` (build once) rather than `tsx` per test.
- GitHub Actions: new `regression.yml` (push/PR/`workflow_dispatch`). A build job uploads `dist` and the docs build; the node tests run as a 4-shard matrix and the browser tests as one job per browser project. Blob reports are merged into one HTML report. A concurrency group cancels superseded runs; npm and Playwright browser caches are used.
- Config: lower per-test timeout (10s node / 30s browser), `retries: 2` in CI (the existing Playwright setting).

## Decisions
- `regression.yml` sits beside `playwright.yml`.
- Chromium only on PRs; all five browser projects via manual dispatch (`all_browsers`).

## Todos
1. config: add `regression-node` project to `playwright.config.ts`, add `test:regression` scripts (done locally)
2. cli-tests: CLI helper and specs
3. reporter-tests
4. policy-tests
5. util-tests
6. docs-smoke-tests
7. workflow: `.github/workflows/regression.yml` with sharded node tests and a merged report; update the workflows README
8. validate: lint, build, run the suite, check timing
