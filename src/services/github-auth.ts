import { readFileSync } from 'node:fs';
import { createAppAuth } from '@octokit/auth-app';
import { retry } from '@octokit/plugin-retry';
import { throttling } from '@octokit/plugin-throttling';
import { Octokit } from '@octokit/rest';

/** Retries allowed after hitting a primary or secondary rate limit. */
const RATE_LIMIT_RETRIES = 2;

export type AuthMode = 'pat' | 'app';

export interface PatAuthConfig {
  mode: 'pat';
  token: string;
}

/**
 * Configuration for GitHub App authentication.
 *
 * Either `privateKey` (PEM contents) or `privateKeyPath` (path to PEM file)
 * must be provided. When both are set, `privateKey` takes precedence.
 */
export interface AppAuthConfig {
  mode: 'app';
  appId: string | number;
  installationId: string | number;
  privateKey?: string;
  privateKeyPath?: string;
}

export type AuthConfig = PatAuthConfig | AppAuthConfig;

/**
 * Resolve authentication configuration from environment variables.
 *
 * GitHub App auth is selected when GITHUB_APP_ID is present.
 * Otherwise falls back to GITHUB_TOKEN (PAT).
 *
 * Throws if no usable credentials are found.
 */
export function resolveAuthFromEnv(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  if (env.GITHUB_APP_ID) {
    const appId = env.GITHUB_APP_ID;
    const installationId = env.GITHUB_APP_INSTALLATION_ID;
    const privateKey = env.GITHUB_APP_PRIVATE_KEY;
    const privateKeyPath = env.GITHUB_APP_PRIVATE_KEY_PATH;

    if (!installationId) {
      throw new Error(
        'GITHUB_APP_ID is set but GITHUB_APP_INSTALLATION_ID is missing. ' +
          'Find the installation ID at https://github.com/settings/installations or ' +
          'https://github.com/organizations/<org>/settings/installations.'
      );
    }

    if (!privateKey && !privateKeyPath) {
      throw new Error(
        'GitHub App auth requires either GITHUB_APP_PRIVATE_KEY (PEM contents) or ' +
          'GITHUB_APP_PRIVATE_KEY_PATH (path to .pem file).'
      );
    }

    return { mode: 'app', appId, installationId, privateKey, privateKeyPath };
  }

  if (env.GITHUB_TOKEN) {
    return { mode: 'pat', token: env.GITHUB_TOKEN };
  }

  throw new Error(
    'No GitHub credentials found. Set either GITHUB_TOKEN (PAT) or ' +
      'GITHUB_APP_ID + GITHUB_APP_INSTALLATION_ID + GITHUB_APP_PRIVATE_KEY[_PATH] (GitHub App).'
  );
}

function loadPrivateKey(config: AppAuthConfig): string {
  if (config.privateKey) {
    return config.privateKey;
  }
  if (config.privateKeyPath) {
    try {
      return readFileSync(config.privateKeyPath, 'utf8');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Failed to read GitHub App private key from ${config.privateKeyPath}: ${reason}`
      );
    }
  }
  throw new Error('App auth config has no privateKey or privateKeyPath.');
}

/**
 * Throttling options shared by all clients: wait out primary and secondary
 * rate limits (with a bounded number of retries) instead of failing, which
 * matters when scanning organisations with hundreds of repositories.
 */
function throttleOptions() {
  const shouldRetry =
    (kind: string) =>
    (
      retryAfter: number,
      options: { method?: string; url?: string },
      octokit: { log: { warn: (message: string) => void } },
      retryCount: number
    ): boolean => {
      if (retryCount >= RATE_LIMIT_RETRIES) return false;
      octokit.log.warn(
        `GitHub ${kind} rate limit hit for ${options.method} ${options.url}; retrying in ${retryAfter}s`
      );
      return true;
    };

  return {
    onRateLimit: shouldRetry('primary'),
    onSecondaryRateLimit: shouldRetry('secondary'),
  };
}

/**
 * Explicit ASCII User-Agent used for every outgoing request.
 *
 * Octokit's default User-Agent is assembled from `universal-user-agent`,
 * which reads `navigator.userAgent` (Node 21+) or
 * `Node.js/<version> (<platform>; <arch>)` (older Node). Some runtimes
 * produce a string containing non-ASCII characters, which `fetch`'s WebIDL
 * ByteString check rejects with "Cannot convert argument to a ByteString
 * because the character at index N has a value of M …", failing every
 * request before it leaves the process. Forcing a pinned ASCII User-Agent
 * via a before-request hook — rather than passing `userAgent` to the
 * Octokit constructor, which only *prepends* to the trail — guarantees the
 * header is pure ASCII regardless of runtime.
 */
const USER_AGENT = 'hubhelper/1.0.0';

function pinUserAgent(octokit: Octokit): void {
  octokit.hook.before('request', (options) => {
    options.headers = { ...options.headers, 'user-agent': USER_AGENT };
  });
}

/**
 * Create an authenticated Octokit instance for either PAT or GitHub App auth.
 *
 * The returned client handles installation token refresh automatically when
 * using App auth, so callers can use it like any other Octokit instance.
 * Requests are throttled and transient server errors are retried.
 */
export function createGitHubClient(config: AuthConfig): Octokit {
  const ResilientOctokit = Octokit.plugin(throttling, retry);
  const throttle = throttleOptions();

  if (config.mode === 'pat') {
    const client = new ResilientOctokit({ auth: config.token, throttle });
    pinUserAgent(client);
    return client;
  }

  const privateKey = loadPrivateKey(config);

  const client = new ResilientOctokit({
    authStrategy: createAppAuth,
    auth: {
      appId: config.appId,
      privateKey,
      installationId: config.installationId,
    },
    throttle,
  });
  pinUserAgent(client);
  return client;
}

/** Build a client straight from environment variables. */
export function createGitHubClientFromEnv(env: NodeJS.ProcessEnv = process.env): Octokit {
  return createGitHubClient(resolveAuthFromEnv(env));
}

/** Describe the active auth mode for logging without leaking secrets. */
export function describeAuth(config: AuthConfig): string {
  if (config.mode === 'pat') {
    return 'Personal Access Token';
  }
  return `GitHub App (appId=${config.appId}, installationId=${config.installationId})`;
}

/**
 * Build a function that returns a client per GitHub App installation.
 *
 * One app installed on several organisations has one installation per
 * organisation, and webhook payloads name the installation that sent them.
 * Clients are cached per installation; with no ID the configured installation
 * is used. With PAT auth the single token client is returned for every ID.
 */
export function createInstallationClientFactory(
  config: AuthConfig
): (installationId?: number) => Octokit {
  if (config.mode === 'pat') {
    const client = createGitHubClient(config);
    return () => client;
  }

  const clients = new Map<string, Octokit>();
  return (installationId?: number) => {
    const id = String(installationId ?? config.installationId);
    let client = clients.get(id);
    if (!client) {
      client = createGitHubClient({ ...config, installationId: id });
      clients.set(id, client);
    }
    return client;
  };
}
