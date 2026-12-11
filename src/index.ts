#!/usr/bin/env node

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { config } from 'dotenv';
import ora from 'ora';
import { AIAnalyzer } from './analyzers/ai-analyzer.js';
import { SecurityAnalyzer } from './analyzers/security-analyzer.js';
import { loadAnalysisPolicy } from './cli/analyze-policy.js';
import { buildCopilotCommand } from './cli/copilot-command.js';
import type { PolicyEngine, PolicyEngineResult } from './policy/engine.js';
import { BUILT_IN_PROFILES, resolveProfilePath } from './policy/profile-resolver.js';
import { ComplianceReporter } from './reporters/compliance-reporter.js';
import { ConsoleReporter } from './reporters/console-reporter.js';
import { HTMLReporter } from './reporters/html-reporter.js';
import { JSONReporter } from './reporters/json-reporter.js';
import { MarkdownReporter } from './reporters/markdown-reporter.js';
import { SarifReporter } from './reporters/sarif-reporter.js';
import {
  ACTIONS_CONTROL_ID,
  collectActionsData,
  describeActionsCollection,
} from './services/actions/collect.js';
import { AIExplainerService } from './services/ai-explainer.js';
import type { AIModel } from './services/copilot-ai-client.js';
import { CopilotService } from './services/copilot-service.js';
import { type AuthConfig, resolveAuthFromEnv } from './services/github-auth.js';
import { GitHubFetcher } from './services/github-fetcher.js';
import { PolicyAuthorService } from './services/policy-author.js';
import { RealtimeOrchestrator } from './services/realtime-orchestrator.js';
import { collectSbomData, SBOM_CONTROL_ID } from './services/sbom/collect.js';
import { WatchOrchestrator } from './services/watch-orchestrator.js';
import { WebhookWatchRunner } from './services/webhook-watch.js';
import type {
  ActionsSupplyChainSnapshot,
  AnalysisResult,
  SbomOrgSnapshot,
  StreamConfig,
} from './types/index.js';
import type { WatchConfig } from './types/watch.js';
import { formatError, setDebugMode } from './utils/debug.js';
import {
  validateDays,
  validateGitHubToken,
  validateOrganizationName,
} from './utils/input-validator.js';
import { validateFilePath } from './utils/path-validator.js';

// Load environment variables
// dotenv 17+ logs a banner to stdout by default, which would corrupt piped JSON/SARIF output.
config({ quiet: true });

// Policies bundled with the package: dist/index.js (or src/index.ts) sits one level below them.
const BUNDLED_POLICIES_DIR = fileURLToPath(new URL('../policies/', import.meta.url));

/**
 * Resolve CLI auth: explicit --token flag wins (validated as PAT),
 * otherwise auto-detect from environment (App auth or PAT).
 * Returns null and has already printed the error on failure.
 */
function resolveCliAuth(
  tokenOption: string | undefined,
  consoleReporter: ConsoleReporter
): AuthConfig | null {
  if (tokenOption) {
    const validation = validateGitHubToken(tokenOption);
    if (!validation.valid) {
      consoleReporter.printError(new Error(validation.error!));
      consoleReporter.printInfo('Set GITHUB_TOKEN environment variable or use --token flag');
      return null;
    }
    return { mode: 'pat', token: validation.sanitized as string };
  }
  try {
    const auth = resolveAuthFromEnv();

    if (auth.mode === 'pat') {
      const validation = validateGitHubToken(auth.token);
      if (!validation.valid) {
        consoleReporter.printError(new Error(validation.error!));
        consoleReporter.printInfo('Set GITHUB_TOKEN environment variable or use --token flag');
        return null;
      }

      return { mode: 'pat', token: validation.sanitized as string };
    }

    return auth;
  } catch (err) {
    consoleReporter.printError(err as Error);
    consoleReporter.printInfo(
      'Set GITHUB_TOKEN (PAT) or GITHUB_APP_ID + GITHUB_APP_INSTALLATION_ID + ' +
        'GITHUB_APP_PRIVATE_KEY[_PATH] (GitHub App)'
    );
    return null;
  }
}

/** `watch --mode webhook`: listen on the hosted relay for protection changes. */
async function runWebhookWatch(
  options: Record<string, unknown>,
  authConfig: AuthConfig,
  consoleReporter: ConsoleReporter
): Promise<void> {
  const relayUrl = (options.relayUrl as string | undefined) || process.env.HUBHELPER_RELAY_URL;
  if (!relayUrl) {
    consoleReporter.printError(new Error('Webhook mode needs the relay URL'));
    consoleReporter.printInfo(
      'Use --relay-url or set HUBHELPER_RELAY_URL (the stack RelayUrl output)'
    );
    process.exit(1);
  }

  const alertOn = options.alertOn as string;
  if (alertOn !== 'owners' && alertOn !== 'all') {
    consoleReporter.printError(new Error('--alert-on must be owners or all'));
    process.exit(1);
  }

  // --org is optional here: a comma-separated filter rather than a single target.
  const organisations: string[] = [];
  const orgInput = (options.org as string | undefined) || process.env.GITHUB_ORG;
  for (const org of orgInput ? orgInput.split(',') : []) {
    const validation = validateOrganizationName(org.trim());
    if (!validation.valid) {
      consoleReporter.printError(new Error(validation.error!));
      process.exit(1);
    }
    organisations.push(validation.sanitized as string);
  }

  let notifyConfigPath: string | undefined;
  if (options.notify) {
    notifyConfigPath = validateFilePath(options.notify as string, {
      allowedExtensions: ['.yaml', '.yml'],
      createDirIfMissing: false,
    });
  }

  let complianceProfilePath: string | undefined;
  if (options.compliance === true || options.compliance === 'branch-protection') {
    complianceProfilePath = join(BUNDLED_POLICIES_DIR, 'branch-protection.yaml');
  } else if (typeof options.compliance === 'string') {
    complianceProfilePath = resolveProfilePath(options.compliance, {
      bundledDir: BUNDLED_POLICIES_DIR,
    });
  }

  const runner = new WebhookWatchRunner({
    relayUrl,
    authConfig,
    organisations,
    alertOn,
    notifyConfigPath,
    complianceProfilePath,
    verbose: options.verbose === true,
  });
  const stop = () => runner.stop();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await runner.start();
}

const program = new Command();

program
  .name('gh-tools')
  .description('AI-powered tools to visualize GitHub activity and flag security issues')
  .version('1.0.0')
  .option('--debug', 'Show stack traces in error output (or set HUBHELPER_DEBUG=1)')
  .hook('preAction', (thisCommand) => {
    setDebugMode(thisCommand.opts().debug === true);
  });

program
  .command('analyze')
  .description('Analyze organization activity and detect security issues')
  .option('-o, --org <organization>', 'GitHub organization name')
  .option('-t, --token <token>', 'GitHub personal access token')
  .option('-d, --days <number>', 'Number of days to look back', '30')
  .option(
    '--profile <name|file>',
    `Policy profile: ${BUILT_IN_PROFILES.join(', ')} or a YAML path (default: default)`
  )
  .option('--legacy', 'Use legacy hardcoded analysis (deprecated)')
  .option('--json <file>', 'Save results as JSON to file')
  .option('--html <file>', 'Save results as HTML to file')
  .option('--markdown <file>', 'Save markdown summary to file')
  .option('--sarif <file>', 'Save results as SARIF for GitHub Code Scanning')
  .option('--compliance <file>', 'Save compliance framework report (JSON)')
  .option(
    '--compliance-format <format>',
    'Compliance report format: json, text, markdown, html',
    'json'
  )
  .option('--no-ai', 'Disable AI-powered insights')
  .option('--ai-explain', 'Generate per-issue AI explanations (requires Copilot)')
  .option('--ai-summary', 'Generate AI executive summary (requires Copilot)')
  .option('--ai-model <model>', 'Override AI model (default: auto, e.g. claude-sonnet-5)')
  .action(async (options) => {
    const consoleReporter = new ConsoleReporter();

    try {
      // Get configuration
      const orgInput = options.org || process.env.GITHUB_ORG;
      const daysInput = options.days;

      // Resolve auth (PAT via --token flag or auto-detect App/PAT from env)
      const authConfig = resolveCliAuth(options.token, consoleReporter);
      if (!authConfig) process.exit(1);

      // Validate organization
      const orgValidation = validateOrganizationName(orgInput);
      if (!orgValidation.valid) {
        consoleReporter.printError(new Error(orgValidation.error!));
        consoleReporter.printInfo('Set GITHUB_ORG environment variable or use --org flag');
        process.exit(1);
      }
      const org = orgValidation.sanitized as string;

      // Validate days
      const daysValidation = validateDays(daysInput);
      if (!daysValidation.valid) {
        consoleReporter.printError(new Error(daysValidation.error!));
        process.exit(1);
      }
      const days = daysValidation.sanitized as number;

      consoleReporter.printInfo(`Analyzing organization: ${org}`);
      consoleReporter.printInfo(`Looking back ${days} days\n`);

      const spinner = ora();

      // Load the policy before fetching: a bad profile then fails before any GitHub
      // call, and fetching can be limited to what the profile's controls need.
      let policyEngine: PolicyEngine | undefined;
      if (!options.legacy) {
        spinner.start('Loading policy...');
        try {
          const loaded = await loadAnalysisPolicy(options.profile, {
            bundledDir: BUNDLED_POLICIES_DIR,
          });
          policyEngine = loaded.engine;
          spinner.succeed(`Policy loaded: ${loaded.profilePath}`);
        } catch (error) {
          spinner.fail('Failed to load policy');
          throw error;
        }
      }

      // Fetch data
      spinner.start('Fetching repositories...');
      const fetcher = new GitHubFetcher(authConfig, org);

      let repositories = await fetcher.getRepositories();
      spinner.succeed(`Fetched ${repositories.length} repositories`);

      // HH-GH-023: only collected when the profile runs it, with its own settings.
      let sbomOrg: SbomOrgSnapshot | undefined;
      const sbomParameters = policyEngine?.getControlParameters(SBOM_CONTROL_ID);
      if (sbomParameters) {
        spinner.start('Checking SBOMs...');
        try {
          const collected = await collectSbomData(
            fetcher.getClient(),
            org,
            repositories,
            sbomParameters
          );
          repositories = collected.repositories;
          sbomOrg = collected.sbomOrg;
          const unread = sbomOrg?.orgRepoUnavailable ?? sbomOrg?.rulesetsUnavailable;
          if (unread) {
            // Organisation findings are suppressed in this case, so say why.
            spinner.warn(
              `Checked SBOMs, but some organisation settings could not be read (${unread})`
            );
          } else {
            spinner.succeed('Checked SBOMs');
          }
        } catch (error) {
          // Without the data the control reports "not assessed" rather than failing the run.
          spinner.warn(`Could not check SBOMs: ${formatError(error)}`);
        }
      }

      // HH-GH-024: the Actions policy and the actions in use, only when the profile runs it.
      let actionsSupplyChain: ActionsSupplyChainSnapshot | undefined;
      const actionsParameters = policyEngine?.getControlParameters(ACTIONS_CONTROL_ID);
      if (actionsParameters) {
        spinner.start('Checking Actions policy and actions in use...');
        try {
          actionsSupplyChain = await collectActionsData(
            fetcher.getClient(),
            org,
            repositories,
            actionsParameters
          );
          const status = describeActionsCollection(actionsSupplyChain);
          if (status.warning) spinner.warn(status.message);
          else spinner.succeed(status.message);
        } catch (error) {
          spinner.warn(`Could not check Actions: ${formatError(error)}`);
        }
      }

      spinner.start('Fetching pull requests...');
      const pullRequests = await fetcher.getRecentPullRequests(days);
      spinner.succeed(`Fetched ${pullRequests.length} pull requests`);

      spinner.start('Fetching workflow runs...');
      const workflowRuns = await fetcher.getRecentWorkflowRuns(days);
      spinner.succeed(`Fetched ${workflowRuns.length} workflow runs`);

      spinner.start('Fetching org members...');
      const orgMembers = await fetcher.getOrgMembers();
      spinner.succeed(`Fetched ${orgMembers.length} org members`);

      // Analyze data
      let analysisResult: AnalysisResult;
      let engineResultForSarif: PolicyEngineResult | undefined;

      if (options.legacy || !policyEngine) {
        // Legacy hardcoded analysis
        spinner.start('Analyzing security issues (legacy mode)...');
        const analyzer = new SecurityAnalyzer();
        analysisResult = analyzer.generateAnalysisResult(repositories, pullRequests, workflowRuns);
        spinner.succeed('Analysis complete (legacy mode)');
      } else {
        // Policy-driven analysis (default); the policy was loaded before fetching.
        spinner.start('Analyzing with policy-driven evaluation...');
        const engineResult = await policyEngine.evaluate(
          repositories,
          pullRequests,
          workflowRuns,
          orgMembers,
          undefined,
          { sbomOrg, actionsSupplyChain }
        );
        spinner.succeed('Policy-driven analysis complete');

        // Store for SARIF reporter
        engineResultForSarif = engineResult;

        // Convert PolicyEngineResult to AnalysisResult for compatibility
        analysisResult = {
          summary: `Found ${engineResult.issues.length} security issues across ${repositories.length} repositories`,
          issues: engineResult.issues,
          reviewIssues: engineResult.reviewIssues,
          recommendations: [],
          statistics: {
            total_repos: repositories.length,
            total_prs: pullRequests.length,
            self_merges: engineResult.issues.filter((i) => i.type === 'self-merge').length,
            security_prs: engineResult.classifiedItems.filter((i) => i.type === 'security-pr')
              .length,
            repos_with_disabled_actions: engineResult.issues.filter(
              (i) => i.type === 'disabled-actions'
            ).length,
            paused_workflows: engineResult.issues.filter((i) => i.type === 'paused-workflow')
              .length,
            disabled_workflows: engineResult.issues.filter((i) => i.type === 'disabled-workflow')
              .length,
          },
        };

        consoleReporter.printInfo(`\nPolicy: ${engineResult.policy.metadata.profileTitle}`);
        consoleReporter.printInfo(
          `Controls evaluated: ${engineResult.statistics.controlsEvaluated}`
        );
        consoleReporter.printInfo(`Execution time: ${engineResult.statistics.executionTimeMs}ms\n`);
      }

      // Generate AI insights
      let aiInsights: string | undefined;
      const copilotService = new CopilotService(options.aiModel || undefined);
      try {
        if (options.ai !== false) {
          spinner.start('Generating AI-powered insights...');
          const aiAnalyzer = new AIAnalyzer(copilotService);
          aiInsights = await aiAnalyzer.generateInsights(analysisResult);

          const _patterns = await aiAnalyzer.analyzePatterns(analysisResult.issues);
          const recommendations = await aiAnalyzer.generateRecommendations(analysisResult.issues);

          analysisResult.recommendations.push(...recommendations);
          spinner.succeed('AI insights generated');
        }
      } finally {
        await copilotService.dispose();
      }

      // AI per-issue explanations and/or executive summary.
      // Skipped entirely when --no-ai is passed (options.ai === false) so that
      // opt-out is genuine: users can't be surprised by Copilot calls while
      // they've explicitly disabled AI.
      if (options.ai !== false && (options.aiExplain || options.aiSummary)) {
        const explainer = new AIExplainerService({
          model: options.aiModel as AIModel | undefined,
        });
        try {
          if (options.aiSummary) {
            spinner.start('Generating AI executive summary...');
            const summary = await explainer.summarize(analysisResult);
            if (summary) {
              aiInsights = summary;
              spinner.succeed('AI summary generated');
            } else {
              spinner.warn('AI summary unavailable (Copilot not accessible)');
            }
          }

          if (options.aiExplain && analysisResult.issues.length > 0) {
            spinner.start('Generating AI explanations for issues...');
            const explained: string[] = [];
            for (const issue of analysisResult.issues.slice(0, 20)) {
              const explanation = await explainer.explainIssue(issue);
              if (explanation) {
                explained.push(`[${issue.type}] ${issue.repository}: ${explanation}`);
              }
            }
            if (explained.length > 0) {
              analysisResult.recommendations.push(...explained);
            }
            spinner.succeed(`AI explanations generated (${explained.length} issues)`);
          }
        } finally {
          await explainer.dispose();
        }
      }

      // Display results
      consoleReporter.printAnalysisResult(analysisResult, aiInsights);

      // Save to files if requested
      if (options.json) {
        try {
          const safePath = validateFilePath(options.json, {
            allowedExtensions: ['.json'],
          });
          const jsonReporter = new JSONReporter();
          jsonReporter.saveToFile(analysisResult, safePath);
          consoleReporter.printSuccess(`Results saved to ${safePath}`);
        } catch (error) {
          if (error instanceof Error && error.message.includes('path traversal')) {
            consoleReporter.printError(
              new Error(
                `Security error: ${error.message}\nFor security, files can only be saved in the current directory or subdirectories.`
              )
            );
          } else {
            throw error;
          }
        }
      }

      if (options.html) {
        try {
          const safePath = validateFilePath(options.html, {
            allowedExtensions: ['.html'],
          });
          const htmlReporter = new HTMLReporter();
          htmlReporter.saveToFile(analysisResult, safePath, aiInsights);
          consoleReporter.printSuccess(`HTML report saved to ${safePath}`);
        } catch (error) {
          if (error instanceof Error && error.message.includes('path traversal')) {
            consoleReporter.printError(
              new Error(
                `Security error: ${error.message}\nFor security, files can only be saved in the current directory or subdirectories.`
              )
            );
          } else {
            throw error;
          }
        }
      }

      if (options.markdown) {
        try {
          const safePath = validateFilePath(options.markdown, {
            allowedExtensions: ['.md'],
          });
          const markdownReporter = new MarkdownReporter();
          markdownReporter.saveAnalysisToFile(analysisResult, safePath, aiInsights);
          consoleReporter.printSuccess(`Markdown summary saved to ${safePath}`);
        } catch (error) {
          if (error instanceof Error && error.message.includes('path traversal')) {
            consoleReporter.printError(
              new Error(
                `Security error: ${error.message}\nFor security, files can only be saved in the current directory or subdirectories.`
              )
            );
          } else {
            throw error;
          }
        }
      }

      if (options.sarif) {
        if (!engineResultForSarif) {
          consoleReporter.printError(
            new Error(
              'SARIF export is not available in legacy mode. Use policy-driven analysis (default).'
            )
          );
        } else {
          try {
            const safePath = validateFilePath(options.sarif, {
              allowedExtensions: ['.sarif'],
            });
            const sarifReporter = new SarifReporter();
            sarifReporter.saveToFile(engineResultForSarif, safePath);
            consoleReporter.printSuccess(`SARIF report saved to ${safePath}`);
          } catch (error) {
            if (error instanceof Error && error.message.includes('path traversal')) {
              consoleReporter.printError(
                new Error(
                  `Security error: ${error.message}\nFor security, files can only be saved in the current directory or subdirectories.`
                )
              );
            } else {
              throw error;
            }
          }
        }
      }

      if (options.compliance) {
        if (!engineResultForSarif) {
          consoleReporter.printError(
            new Error(
              'Compliance reporting is not available in legacy mode. Use policy-driven analysis (default).'
            )
          );
        } else {
          try {
            const format = options.complianceFormat || 'json';
            const validFormats = ['json', 'text', 'markdown', 'html'];

            if (!validFormats.includes(format)) {
              consoleReporter.printError(
                new Error(`Invalid compliance format. Must be one of: ${validFormats.join(', ')}`)
              );
            } else {
              // Determine file extension based on format
              const extensionMap: Record<string, string[]> = {
                json: ['.json'],
                text: ['.txt'],
                markdown: ['.md'],
                html: ['.html'],
              };

              const safePath = validateFilePath(options.compliance, {
                allowedExtensions: extensionMap[format],
              });

              const complianceReporter = new ComplianceReporter();
              complianceReporter.saveToFile(
                engineResultForSarif,
                safePath,
                format as 'json' | 'text' | 'markdown' | 'html'
              );
              consoleReporter.printSuccess(`Compliance report (${format}) saved to ${safePath}`);
            }
          } catch (error) {
            if (error instanceof Error && error.message.includes('path traversal')) {
              consoleReporter.printError(
                new Error(
                  `Security error: ${error.message}\nFor security, files can only be saved in the current directory or subdirectories.`
                )
              );
            } else {
              throw error;
            }
          }
        }
      }
    } catch (error) {
      consoleReporter.printError(error as Error);
      process.exit(1);
    }
  });

program
  .command('check-repo')
  .description('Check a specific repository for security issues')
  .argument('<owner/repo>', 'Repository in format owner/repo')
  .option('-t, --token <token>', 'GitHub personal access token')
  .option('-d, --days <number>', 'Number of days to look back', '30')
  .action(async (repo, _options) => {
    const consoleReporter = new ConsoleReporter();
    consoleReporter.printInfo(`Repository-specific analysis coming soon: ${repo}`);
  });

program
  .command('watch')
  .description('Continuously monitor organization for security issues')
  .option('-o, --org <organization>', 'GitHub organization name')
  .option(
    '--mode <mode>',
    'poll: scan on an interval; webhook: react to branch protection and ruleset changes',
    'poll'
  )
  .option(
    '--relay-url <url>',
    'Webhook mode: wss:// URL of the hosted relay (or HUBHELPER_RELAY_URL)'
  )
  .option(
    '--notify <file>',
    'Webhook mode: alert routing YAML; also send alerts to Slack and Teams'
  )
  .option('--alert-on <who>', 'Webhook mode: owners or all', 'owners')
  .option(
    '--compliance [profile]',
    'Webhook mode: add a compliance verdict to alerts (default profile: branch-protection)'
  )
  .option('-t, --token <token>', 'GitHub personal access token')
  .option('-i, --interval <minutes>', 'Check interval in minutes', '60')
  .option(
    '--min-severity <level>',
    'Minimum severity to alert (low|medium|high|critical)',
    'medium'
  )
  .option('-d, --days <number>', 'Lookback period for PRs', '7')
  .option('--once', 'Run single scan and exit (one-shot mode)')
  .option('--reset', 'Clear previous state before starting')
  .option('--no-ai', 'Disable AI-powered analysis')
  .option('-v, --verbose', 'Enable verbose logging')
  .action(async (options) => {
    const consoleReporter = new ConsoleReporter();

    try {
      // Resolve auth (PAT via --token flag or auto-detect App/PAT from env)
      const watchAuthConfig = resolveCliAuth(options.token, consoleReporter);
      if (!watchAuthConfig) process.exit(1);

      if (options.mode === 'webhook') {
        await runWebhookWatch(options, watchAuthConfig, consoleReporter);
        return;
      }
      if (options.mode !== 'poll') {
        consoleReporter.printError(new Error('Mode must be poll or webhook'));
        process.exit(1);
      }

      // Validate organization
      const orgInput = options.org || process.env.GITHUB_ORG;
      const orgValidation = validateOrganizationName(orgInput);
      if (!orgValidation.valid) {
        consoleReporter.printError(new Error(orgValidation.error!));
        consoleReporter.printInfo('Set GITHUB_ORG environment variable or use --org flag');
        process.exit(1);
      }
      const org = orgValidation.sanitized as string;

      // Validate interval
      const interval = Number.parseInt(options.interval, 10);
      if (Number.isNaN(interval) || interval < 1 || interval > 1440) {
        consoleReporter.printError(
          new Error('Interval must be between 1 and 1440 minutes (1 day)')
        );
        process.exit(1);
      }

      // Validate severity
      const validSeverities = ['low', 'medium', 'high', 'critical'];
      const minSeverity = options.minSeverity?.toLowerCase();
      if (!validSeverities.includes(minSeverity)) {
        consoleReporter.printError(
          new Error(`Invalid severity. Must be one of: ${validSeverities.join(', ')}`)
        );
        process.exit(1);
      }

      // Validate days
      const daysValidation = validateDays(options.days);
      if (!daysValidation.valid) {
        consoleReporter.printError(new Error(daysValidation.error!));
        process.exit(1);
      }
      const days = daysValidation.sanitized as number;

      // Build WatchConfig
      const config: WatchConfig = {
        organization: org,
        ...(watchAuthConfig.mode === 'pat' ? { token: watchAuthConfig.token } : {}),
        authConfig: watchAuthConfig,
        intervalMinutes: interval,
        minSeverity: minSeverity as 'low' | 'medium' | 'high' | 'critical',
        lookbackDays: days,
        enableAI: options.ai !== false,
        alertChannels: ['console'],
        once: options.once || false,
        resetState: options.reset || false,
        verbose: options.verbose || false,
      };

      // Create orchestrator (it creates its own services internally)
      const orchestrator = new WatchOrchestrator(config);

      // Start watching
      consoleReporter.printSuccess(
        `🔍 Starting watch mode for ${org} (interval: ${interval}min, severity: ${minSeverity}+)`
      );

      if (config.once) {
        consoleReporter.printInfo('Running one-shot scan...');
      } else {
        consoleReporter.printInfo('Press Ctrl+C to stop monitoring gracefully\n');
      }

      await orchestrator.start();
    } catch (error) {
      consoleReporter.printError(error as Error);
      process.exit(1);
    }
  });

program
  .command('query [question]')
  .description('Ask natural language questions about organization security')
  .option('-o, --org <organization>', 'GitHub organization name')
  .option('-t, --token <token>', 'GitHub personal access token')
  .option('--from <file>', 'Use saved analysis from JSON file')
  .option('-d, --days <number>', 'Number of days to analyze', '30')
  .option('-i, --interactive', 'Interactive mode with follow-up questions')
  .action(async (question, options) => {
    const consoleReporter = new ConsoleReporter();

    try {
      const { SecurityQueryService } = await import('./services/security-query-service.js');
      const { readFileSync } = await import('node:fs');
      const { createInterface } = await import('node:readline');

      let analysisResult: AnalysisResult;
      let githubToken: string | undefined;
      let org: string | undefined;

      // Load analysis from file or fetch fresh data
      if (options.from) {
        try {
          consoleReporter.printInfo(`Loading analysis from ${options.from}...`);

          const safePath = validateFilePath(options.from, {
            allowedExtensions: ['.json'],
          });

          const data = readFileSync(safePath, 'utf-8');
          const parsed = JSON.parse(data);

          if (!parsed.statistics || !Array.isArray(parsed.issues)) {
            throw new Error(
              'Invalid analysis file format. Expected AnalysisResult with statistics and issues.'
            );
          }

          analysisResult = parsed;
        } catch (error) {
          if (error instanceof Error) {
            if (error.message.includes('path traversal')) {
              consoleReporter.printError(
                new Error(
                  `Security error: ${error.message}\nFor security, analysis files must be in the current directory or subdirectories.`
                )
              );
            } else {
              consoleReporter.printError(
                new Error(`Failed to load analysis file: ${error.message}`)
              );
            }
          }
          process.exit(1);
        }
      } else {
        const orgInput = options.org || process.env.GITHUB_ORG;

        const queryAuthConfig = resolveCliAuth(options.token, consoleReporter);
        if (!queryAuthConfig) process.exit(1);
        githubToken = queryAuthConfig.mode === 'pat' ? queryAuthConfig.token : undefined;

        const orgValidation = validateOrganizationName(orgInput);
        if (!orgValidation.valid) {
          consoleReporter.printError(new Error(orgValidation.error!));
          consoleReporter.printInfo('Set GITHUB_ORG environment variable or use --org flag');
          process.exit(1);
        }
        org = orgValidation.sanitized as string;

        const daysValidation = validateDays(options.days);
        if (!daysValidation.valid) {
          consoleReporter.printError(new Error(daysValidation.error!));
          process.exit(1);
        }
        const days = daysValidation.sanitized as number;

        const spinner = ora('Fetching organization data...').start();
        const fetcher = new GitHubFetcher(queryAuthConfig, org);

        const repositories = await fetcher.getRepositories();
        spinner.text = `Fetched ${repositories.length} repositories, fetching PRs...`;

        const pullRequests = await fetcher.getRecentPullRequests(days);
        spinner.text = `Fetched ${pullRequests.length} PRs, fetching workflow runs...`;

        const workflowRuns = await fetcher.getRecentWorkflowRuns(days);
        spinner.succeed(
          `Analyzed ${repositories.length} repos, ${pullRequests.length} PRs, ${workflowRuns.length} workflow runs`
        );

        const analyzer = new SecurityAnalyzer();
        analysisResult = analyzer.generateAnalysisResult(repositories, pullRequests, workflowRuns);
      }

      // Copilot SDK — no separate API key required; passes GitHub token and org
      // for MCP. When the token is set, the AI can use the GitHub MCP server's
      // search_code tool scoped to the organisation.
      const queryService = new SecurityQueryService(githubToken, undefined, org);

      try {
        // Interactive mode
        if (options.interactive || !question) {
          const rl = createInterface({
            input: process.stdin,
            output: process.stdout,
          });

          consoleReporter.printSuccess(
            'Interactive query mode. Type your questions or "exit" to quit.\n'
          );

          const askQuestion = () => {
            rl.question("? Ask about your organization's security: ", async (input) => {
              const trimmed = input.trim();

              if (trimmed.toLowerCase() === 'exit' || trimmed.toLowerCase() === 'quit') {
                rl.close();
                return;
              }

              if (!trimmed) {
                askQuestion();
                return;
              }

              const spinner = ora('Analyzing...').start();
              try {
                const result = await queryService.query(trimmed, analysisResult);
                spinner.stop();

                console.log(`\n${result.answer}\n`);

                if (result.relatedIssues && result.relatedIssues.length > 0) {
                  console.log(`📋 Related issues: ${result.relatedIssues.length}`);
                  for (const issue of result.relatedIssues.slice(0, 3)) {
                    console.log(
                      `  • [${issue.severity}] ${issue.repository}: ${issue.description}`
                    );
                  }
                  console.log('');
                }

                askQuestion();
              } catch (error) {
                spinner.stop();
                consoleReporter.printError(error as Error);
                askQuestion();
              }
            });
          };

          await new Promise<void>((resolve) => {
            rl.on('close', resolve);
            askQuestion();
          });
        } else {
          // Single question mode
          const spinner = ora('Analyzing your question...').start();
          const result = await queryService.query(question, analysisResult);
          spinner.stop();

          console.log(`\n${result.answer}\n`);

          if (result.relatedIssues && result.relatedIssues.length > 0) {
            console.log(`📋 ${result.relatedIssues.length} related issues found\n`);
            for (const issue of result.relatedIssues.slice(0, 5)) {
              console.log(`  • [${issue.severity}] ${issue.repository}`);
              console.log(`    ${issue.description}`);
            }
            console.log('');
          }

          if (result.recommendations && result.recommendations.length > 0) {
            console.log('💡 Recommendations:\n');
            for (const rec of result.recommendations) {
              console.log(`  • ${rec}`);
            }
            console.log('');
          }
        }
      } finally {
        // Always cleanup, even on error
        await queryService.dispose();
      }
    } catch (error) {
      consoleReporter.printError(error as Error);
      process.exit(1);
    }
  });

// Repository List Commands
const listCmd = program.command('list').description('Manage repository lists');

listCmd
  .command('create <name>')
  .description('Create a new repository list')
  .option('-d, --description <desc>', 'List description')
  .action(async (name, options) => {
    const { RepositoryListManager } = await import('./services/repository-list-manager.js');
    const manager = new RepositoryListManager();
    try {
      manager.createList(name, options.description || '');
      console.log(`✅ Created list '${name}'`);
    } catch (error) {
      console.error(`❌ Error: ${error instanceof Error ? error.message : error}`);
      process.exit(1);
    }
  });

listCmd
  .command('add <list> <repository>')
  .description('Add repository to list (format: org/repo)')
  .action(async (list, repository) => {
    const { RepositoryListManager } = await import('./services/repository-list-manager.js');
    const manager = new RepositoryListManager();
    try {
      manager.addRepository(list, repository);
      console.log(`✅ Added ${repository} to list '${list}'`);
    } catch (error) {
      console.error(`❌ Error: ${error instanceof Error ? error.message : error}`);
      process.exit(1);
    }
  });

listCmd
  .command('remove <list> <repository>')
  .description('Remove repository from list')
  .action(async (list, repository) => {
    const { RepositoryListManager } = await import('./services/repository-list-manager.js');
    const manager = new RepositoryListManager();
    try {
      manager.removeRepository(list, repository);
      console.log(`✅ Removed ${repository} from list '${list}'`);
    } catch (error) {
      console.error(`❌ Error: ${error instanceof Error ? error.message : error}`);
      process.exit(1);
    }
  });

listCmd
  .command('show')
  .description('Show all repository lists')
  .action(async () => {
    const { RepositoryListManager } = await import('./services/repository-list-manager.js');
    const manager = new RepositoryListManager();
    try {
      const lists = manager.getAllLists();
      if (lists.length === 0) {
        console.log('No lists found. Create one with: gh-security list create <name>');
        return;
      }
      console.log('\n📋 Repository Lists:\n');
      for (const list of lists) {
        console.log(`  • ${list.name} (${list.repositories.length} repos)`);
        if (list.description) {
          console.log(`    ${list.description}`);
        }
      }
      console.log('');
    } catch (error) {
      console.error(`❌ Error: ${error instanceof Error ? error.message : error}`);
      process.exit(1);
    }
  });

listCmd
  .command('repos <list>')
  .description('Show repositories in a list')
  .action(async (list) => {
    const { RepositoryListManager } = await import('./services/repository-list-manager.js');
    const manager = new RepositoryListManager();
    try {
      const listData = manager.getList(list);
      console.log(`\n📦 Repositories in '${list}':\n`);
      if (listData.repositories.length === 0) {
        console.log('  (empty)');
      } else {
        for (const repo of listData.repositories) {
          console.log(`  • ${repo}`);
        }
      }
      console.log('');
    } catch (error) {
      console.error(`❌ Error: ${error instanceof Error ? error.message : error}`);
      process.exit(1);
    }
  });

listCmd
  .command('delete <name>')
  .description('Delete a repository list')
  .action(async (name) => {
    const { RepositoryListManager } = await import('./services/repository-list-manager.js');
    const manager = new RepositoryListManager();
    try {
      manager.deleteList(name);
      console.log(`✅ Deleted list '${name}'`);
    } catch (error) {
      console.error(`❌ Error: ${error instanceof Error ? error.message : error}`);
      process.exit(1);
    }
  });

// Report Command
program
  .command('report <list>')
  .description('Generate report for a repository list')
  .option('-o, --org <organization>', 'GitHub organization name')
  .option('-t, --token <token>', 'GitHub personal access token')
  .option('--format <format>', 'Output format (console, json, csv, markdown)', 'console')
  .option('--output <file>', 'Output file path')
  .action(async (list, options) => {
    const consoleReporter = new ConsoleReporter();

    try {
      const token = options.token || process.env.GITHUB_TOKEN;
      const org = options.org || process.env.GITHUB_ORG;

      if (!token) {
        consoleReporter.printError(
          new Error('GitHub token is required. Set GITHUB_TOKEN env var or use --token')
        );
        process.exit(1);
      }

      if (!org) {
        consoleReporter.printError(
          new Error('Organization name is required. Set GITHUB_ORG env var or use --org')
        );
        process.exit(1);
      }

      const spinner = ora(`Generating report for list '${list}'...`).start();

      const { ListReportGenerator } = await import('./services/list-report-generator.js');
      const generator = new ListReportGenerator(token, org);

      const report = await generator.generateReport(list);
      spinner.succeed('Report generated');

      // Output based on format
      if (options.format === 'json') {
        const { JSONReporter } = await import('./reporters/json-reporter.js');
        const reporter = new JSONReporter();
        if (options.output) {
          reporter.saveToFile(report, options.output);
          console.log(`\n✅ Report saved to ${options.output}`);
        } else {
          console.log(JSON.stringify(report, null, 2));
        }
      } else if (options.format === 'csv') {
        const { CSVReporter } = await import('./reporters/csv-reporter.js');
        const reporter = new CSVReporter();
        if (options.output) {
          reporter.saveToFile(report, options.output);
          console.log(`\n✅ Report saved to ${options.output}`);
        } else {
          console.log(reporter.generateCSV(report));
        }
      } else if (options.format === 'markdown') {
        const { MarkdownReporter } = await import('./reporters/markdown-reporter.js');
        const reporter = new MarkdownReporter();
        if (options.output) {
          reporter.saveToFile(report, options.output);
          console.log(`\n✅ Report saved to ${options.output}`);
        } else {
          console.log(reporter.generateMarkdown(report));
        }
      } else {
        // Console output
        console.log(`\n${'='.repeat(80)}`);
        console.log(`  Repository List Report: ${list}`);
        console.log(`${'='.repeat(80)}\n`);
        console.log('📊 Summary:');
        console.log(`  • Total Repositories: ${report.summary.totalRepos}`);
        console.log(
          `  • Actions Enabled: ${report.summary.actionsEnabled}/${report.summary.totalRepos}`
        );
        console.log(
          `  • Security Enabled: ${report.summary.securityEnabled}/${report.summary.totalRepos}`
        );
        console.log(`  • Total Issues: ${report.summary.totalIssues}`);
        console.log(`  • Critical Issues: ${report.summary.criticalIssues}`);
        console.log(`  • High Issues: ${report.summary.highIssues}\n`);

        if (report.recommendations.length > 0) {
          console.log('💡 Recommendations:');
          for (const rec of report.recommendations) {
            console.log(`  ${rec}`);
          }
          console.log('');
        }
      }
    } catch (error) {
      consoleReporter.printError(error as Error);
      process.exit(1);
    }
  });

program
  .command('stream')
  .description('Stream GitHub activity in real-time and flag policy violations as they happen')
  .option('-o, --org <organization>', 'GitHub organisation name')
  .option('-t, --token <token>', 'GitHub personal access token')
  .option('-i, --interval <seconds>', 'Poll interval in seconds (10–300)', '30')
  .option('--min-severity <level>', 'Minimum severity to flag (low|medium|high|critical)', 'medium')
  .option(
    '--profile <name|file>',
    `Policy profile: ${BUILT_IN_PROFILES.join(', ')} or a YAML path (default: default)`
  )
  .option('--show-compliant', 'Also print events that pass all policy checks')
  .option('-v, --verbose', 'Enable verbose logging')
  .action(async (options) => {
    const consoleReporter = new ConsoleReporter();

    try {
      const tokenInput = options.token || process.env.GITHUB_TOKEN;
      const tokenValidation = validateGitHubToken(tokenInput);
      if (!tokenValidation.valid) {
        consoleReporter.printError(new Error(tokenValidation.error!));
        consoleReporter.printInfo('Set GITHUB_TOKEN environment variable or use --token flag');
        process.exit(1);
      }
      const token = tokenValidation.sanitized as string;

      const orgInput = options.org || process.env.GITHUB_ORG;
      const orgValidation = validateOrganizationName(orgInput);
      if (!orgValidation.valid) {
        consoleReporter.printError(new Error(orgValidation.error!));
        consoleReporter.printInfo('Set GITHUB_ORG environment variable or use --org flag');
        process.exit(1);
      }
      const org = orgValidation.sanitized as string;

      const intervalSec = Number.parseInt(options.interval, 10);
      if (Number.isNaN(intervalSec) || intervalSec < 10 || intervalSec > 300) {
        consoleReporter.printError(new Error('Interval must be between 10 and 300 seconds'));
        process.exit(1);
      }

      const validSeverities = ['low', 'medium', 'high', 'critical'];
      const minSeverity = options.minSeverity?.toLowerCase();
      if (!validSeverities.includes(minSeverity)) {
        consoleReporter.printError(
          new Error(`Invalid severity. Must be one of: ${validSeverities.join(', ')}`)
        );
        process.exit(1);
      }

      const profilePathResult = (() => {
        try {
          return resolveProfilePath(options.profile as string | undefined, {
            bundledDir: BUNDLED_POLICIES_DIR,
          });
        } catch (error) {
          consoleReporter.printError(error as Error);
          return null;
        }
      })();
      if (!profilePathResult) {
        consoleReporter.printInfo(
          `Use --profile ${BUILT_IN_PROFILES.join('|')} or a .yaml/.yml file inside the current directory`
        );
        process.exit(1);
      }

      const streamConfig: StreamConfig = {
        organization: org,
        token,
        pollIntervalSeconds: intervalSec,
        minSeverity: minSeverity as 'low' | 'medium' | 'high' | 'critical',
        profilePath: profilePathResult,
        showCompliant: options.showCompliant === true,
        verbose: options.verbose === true,
      };

      if (streamConfig.verbose) {
        consoleReporter.printInfo('Starting realtime stream with verbose logging enabled');
        consoleReporter.printInfo(`Organisation: ${streamConfig.organization}`);
        consoleReporter.printInfo(`Poll interval: ${streamConfig.pollIntervalSeconds}s`);
        consoleReporter.printInfo(`Minimum severity: ${streamConfig.minSeverity}`);
        consoleReporter.printInfo(`Policy profile: ${streamConfig.profilePath}`);
        consoleReporter.printInfo(`Show compliant results: ${streamConfig.showCompliant}`);
      }
      const orchestrator = new RealtimeOrchestrator(streamConfig);
      await orchestrator.start();
    } catch (error) {
      consoleReporter.printError(error as Error);
      process.exit(1);
    }
  });

program
  .command('author-policy')
  .description('Author a new policy control from a natural-language description')
  .requiredOption('-d, --description <text>', 'Natural-language security requirement')
  .requiredOption('--control-id <id>', 'Control ID to assign (e.g. HH-GH-011)', 'HH-GH-011')
  .option('--save', 'Write generated files to disk')
  .option('--output-dir <dir>', 'Directory for generated YAML snippets', 'policies/generated')
  .option('--ai-model <model>', 'AI model to use (default: auto)')
  .action(async (options) => {
    const consoleReporter = new ConsoleReporter();
    const author = new PolicyAuthorService({
      model: options.aiModel as AIModel | undefined,
      outputDir: options.outputDir as string,
    });

    try {
      consoleReporter.printInfo(`Authoring control ${options.controlId}...`);
      const result = await author.authorControl(
        options.description as string,
        options.controlId as string,
        options.save as boolean
      );

      if (!result) {
        consoleReporter.printError(
          new Error(
            'AI authoring failed — Copilot may not be available or returned an invalid response'
          )
        );
        process.exit(1);
      }

      console.log('\n--- catalog.yaml snippet ---\n');
      console.log(result.catalogSnippet);
      console.log('--- evaluator stub ---\n');
      console.log(result.evaluatorStub);

      if (result.saved && result.outputPaths) {
        consoleReporter.printSuccess(`Evaluator written to: ${result.outputPaths.evaluator}`);
        consoleReporter.printSuccess(
          `Catalog snippet written to: ${result.outputPaths.catalogSnippet}`
        );
        consoleReporter.printInfo(
          'Next: register the evaluator in src/evaluators/index.ts and add the control to your profile.'
        );
      } else if (!options.save) {
        consoleReporter.printInfo('Tip: pass --save to write these files to disk.');
      }
    } catch (error) {
      consoleReporter.printError(error as Error);
      process.exit(1);
    } finally {
      await author.dispose();
    }
  });

program.addCommand(buildCopilotCommand());

program.parse();
