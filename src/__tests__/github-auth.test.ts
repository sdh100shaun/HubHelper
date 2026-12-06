import { describe, expect, it, jest } from '@jest/globals';
import { Octokit } from '@octokit/rest';
import {
  createGitHubClient,
  createInstallationClientFactory,
  describeAuth,
  resolveAuthFromEnv,
} from '../services/github-auth.js';

jest.mock('@octokit/rest', () => {
  const Octokit = jest.fn().mockImplementation(() => ({
    hook: { before: jest.fn() },
  }));
  return { Octokit: Object.assign(Octokit, { plugin: () => Octokit }) };
});

jest.mock('@octokit/auth-app', () => ({
  createAppAuth: jest.fn(),
}));

const MockOctokit = Octokit as jest.MockedClass<typeof Octokit>;

describe('resolveAuthFromEnv', () => {
  it('returns PAT config when GITHUB_TOKEN is set', () => {
    const config = resolveAuthFromEnv({ GITHUB_TOKEN: 'ghp_test' });
    expect(config).toEqual({ mode: 'pat', token: 'ghp_test' });
  });

  it('prefers GitHub App when GITHUB_APP_ID is set', () => {
    const config = resolveAuthFromEnv({
      GITHUB_TOKEN: 'ghp_ignored',
      GITHUB_APP_ID: '12345',
      GITHUB_APP_INSTALLATION_ID: '67890',
      GITHUB_APP_PRIVATE_KEY: '-----BEGIN RSA PRIVATE KEY-----\n...',
    });
    expect(config.mode).toBe('app');
    if (config.mode === 'app') {
      expect(config.appId).toBe('12345');
      expect(config.installationId).toBe('67890');
    }
  });

  it('accepts a private key path as an alternative', () => {
    const config = resolveAuthFromEnv({
      GITHUB_APP_ID: '12345',
      GITHUB_APP_INSTALLATION_ID: '67890',
      GITHUB_APP_PRIVATE_KEY_PATH: '/etc/secrets/app.pem',
    });
    expect(config.mode).toBe('app');
    if (config.mode === 'app') {
      expect(config.privateKeyPath).toBe('/etc/secrets/app.pem');
    }
  });

  it('throws when GITHUB_APP_ID is set without an installation ID', () => {
    expect(() =>
      resolveAuthFromEnv({
        GITHUB_APP_ID: '12345',
        GITHUB_APP_PRIVATE_KEY: 'x',
      })
    ).toThrow(/GITHUB_APP_INSTALLATION_ID/);
  });

  it('throws when GitHub App is selected without any private key', () => {
    expect(() =>
      resolveAuthFromEnv({
        GITHUB_APP_ID: '12345',
        GITHUB_APP_INSTALLATION_ID: '67890',
      })
    ).toThrow(/GITHUB_APP_PRIVATE_KEY/);
  });

  it('throws when no credentials are provided', () => {
    expect(() => resolveAuthFromEnv({})).toThrow(/No GitHub credentials/);
  });
});

describe('describeAuth', () => {
  it('describes PAT auth without leaking the token', () => {
    const desc = describeAuth({ mode: 'pat', token: 'ghp_supersecret' });
    expect(desc).toBe('Personal Access Token');
    expect(desc).not.toContain('ghp_supersecret');
  });

  it('describes App auth with non-secret identifiers', () => {
    const desc = describeAuth({
      mode: 'app',
      appId: '12345',
      installationId: '67890',
      privateKey: 'secret',
    });
    expect(desc).toContain('12345');
    expect(desc).toContain('67890');
    expect(desc).not.toContain('secret');
  });
});

describe('createGitHubClient', () => {
  beforeEach(() => {
    MockOctokit.mockClear();
  });

  it('creates a PAT-authenticated client', () => {
    createGitHubClient({ mode: 'pat', token: 'ghp_abc' });
    expect(MockOctokit).toHaveBeenCalledWith(expect.objectContaining({ auth: 'ghp_abc' }));
  });

  it('retries rate-limited requests a bounded number of times', () => {
    createGitHubClient({ mode: 'pat', token: 'ghp_abc' });
    const { throttle } = MockOctokit.mock.calls[0][0] as {
      throttle: {
        onRateLimit: (...args: unknown[]) => boolean;
        onSecondaryRateLimit: (...args: unknown[]) => boolean;
      };
    };
    const octokit = { log: { warn: jest.fn() } };
    const request = { method: 'GET', url: '/repos/{owner}/{repo}' };

    expect(throttle.onRateLimit(60, request, octokit, 0)).toBe(true);
    expect(throttle.onSecondaryRateLimit(60, request, octokit, 1)).toBe(true);
    expect(throttle.onRateLimit(60, request, octokit, 2)).toBe(false);
    expect(octokit.log.warn).toHaveBeenCalledTimes(2);
  });

  it('creates an App-authenticated client with inline private key', () => {
    createGitHubClient({
      mode: 'app',
      appId: '42',
      installationId: '99',
      privateKey: '-----BEGIN RSA PRIVATE KEY-----\nfake\n-----END RSA PRIVATE KEY-----',
    });
    expect(MockOctokit).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({ appId: '42', installationId: '99' }),
      })
    );
  });

  it('throws when App config has neither privateKey nor privateKeyPath', () => {
    expect(() =>
      createGitHubClient({
        mode: 'app',
        appId: '42',
        installationId: '99',
      })
    ).toThrow(/no privateKey or privateKeyPath/);
  });
});

describe('createInstallationClientFactory', () => {
  it('returns the same PAT client for every installation', () => {
    MockOctokit.mockClear();
    const clientFor = createInstallationClientFactory({ mode: 'pat', token: 'ghp_x' });
    expect(clientFor(1)).toBe(clientFor(2));
    expect(MockOctokit).toHaveBeenCalledTimes(1);
  });

  it('creates and caches one App client per installation', () => {
    MockOctokit.mockClear();
    const clientFor = createInstallationClientFactory({
      mode: 'app',
      appId: '1',
      installationId: '10',
      privateKey: 'pem',
    });
    const a = clientFor(20);
    expect(clientFor(20)).toBe(a);
    clientFor();
    expect(MockOctokit).toHaveBeenCalledTimes(2);
    const installs = MockOctokit.mock.calls.map(
      (call) => (call[0] as { auth: { installationId: string } }).auth.installationId
    );
    expect(installs).toEqual(['20', '10']);
  });
});
