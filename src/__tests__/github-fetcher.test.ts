import { GitHubFetcher } from '../services/github-fetcher';
import { setDebugMode } from '../utils/debug';

// Mock Octokit
const mockListForOrg = jest.fn();
const mockGetGithubActionsPermissions = jest.fn();
const mockGetRepo = jest.fn();
const mockListRepoWorkflows = jest.fn();
const mockListPulls = jest.fn();
const mockGetPull = jest.fn();
const mockListFiles = jest.fn();
const mockListReviews = jest.fn();
const mockRequest = jest.fn();
const mockListRuns = jest.fn();
const mockListJobs = jest.fn();
const mockPaginate = jest.fn(async (method, options) => (await method(options)).data);

jest.mock('@octokit/rest', () => {
  const Octokit = jest.fn().mockImplementation(() => ({
    request: mockRequest,
    paginate: mockPaginate,
    repos: {
      listForOrg: mockListForOrg,
      get: mockGetRepo,
    },
    actions: {
      getGithubActionsPermissionsRepository: mockGetGithubActionsPermissions,
      listRepoWorkflows: mockListRepoWorkflows,
      listWorkflowRunsForRepo: mockListRuns,
      listJobsForWorkflowRun: mockListJobs,
    },
    pulls: {
      list: mockListPulls,
      get: mockGetPull,
      listFiles: mockListFiles,
      listReviews: mockListReviews,
    },
  }));
  return { Octokit: Object.assign(Octokit, { plugin: () => Octokit }) };
});

describe('GitHubFetcher', () => {
  let fetcher: GitHubFetcher;

  beforeEach(() => {
    jest.clearAllMocks();
    fetcher = new GitHubFetcher('test-token', 'test-org');
  });

  describe('constructor', () => {
    it('should create instance with token and organization', () => {
      expect(fetcher).toBeInstanceOf(GitHubFetcher);
    });
  });

  describe('repository details used by HH-GH-023', () => {
    it('exposes its API client', () => {
      expect(fetcher.getClient()).toBeDefined();
    });

    it('records the default branch, fork flag and visibility', async () => {
      mockListForOrg.mockResolvedValueOnce({
        data: [
          {
            name: 'a',
            full_name: 'test-org/a',
            private: true,
            visibility: 'internal',
            fork: true,
            default_branch: 'trunk',
            archived: true,
          },
          { name: 'b', full_name: 'test-org/b', private: false },
        ],
      });
      mockGetRepo.mockResolvedValueOnce({ data: {} });
      mockGetGithubActionsPermissions.mockResolvedValueOnce({ data: { enabled: false } });

      const [a, b] = await fetcher.getRepositories(false);
      expect(a).toMatchObject({ default_branch: 'trunk', fork: true, visibility: 'internal' });
      expect(b).toMatchObject({ visibility: 'public' });
      expect(b.default_branch).toBeUndefined();
    });
  });

  describe('getRepositories', () => {
    it('should fetch repositories from organization', async () => {
      mockListForOrg.mockResolvedValueOnce({
        data: [
          {
            name: 'repo1',
            full_name: 'test-org/repo1',
            private: false,
          },
        ],
      });

      mockGetGithubActionsPermissions.mockResolvedValue({
        data: { enabled: true },
      });

      mockGetRepo.mockResolvedValue({
        data: {
          security_and_analysis: {
            secret_scanning: { status: 'enabled' },
          },
        },
      });

      mockListRepoWorkflows.mockResolvedValue({
        data: {
          workflows: [
            {
              id: 1,
              name: 'CI',
              path: '.github/workflows/ci.yml',
              state: 'active',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-24T00:00:00Z',
              html_url: 'https://github.com/test-org/repo1/actions',
              badge_url: 'https://github.com/test-org/repo1/workflows/CI/badge.svg',
            },
          ],
        },
      });

      const repos = await fetcher.getRepositories();

      expect(repos).toHaveLength(1);
      expect(repos[0].name).toBe('repo1');
      expect(repos[0].actions_enabled).toBe(true);
      expect(repos[0].security_enabled).toBe(true);
      expect(mockListForOrg).toHaveBeenCalled();
    });

    it('should handle repositories with disabled actions', async () => {
      mockListForOrg.mockResolvedValueOnce({
        data: [
          {
            name: 'repo2',
            full_name: 'test-org/repo2',
            private: true,
          },
        ],
      });
      mockListForOrg.mockResolvedValueOnce({ data: [] });

      mockGetGithubActionsPermissions.mockRejectedValue(new Error('404'));

      mockGetRepo.mockResolvedValue({
        data: {
          security_and_analysis: {},
        },
      });

      const repos = await fetcher.getRepositories();

      expect(repos).toHaveLength(1);
      expect(repos[0].actions_enabled).toBe(false);
      expect(repos[0].security_enabled).toBe(false);
      expect(repos[0].workflows).toBeUndefined();
    });

    // TODO: Fix workflow mock - includeWorkflows parameter not preventing workflow calls in test
    it.skip('should skip workflows when includeWorkflows is false', async () => {
      mockListForOrg
        .mockResolvedValueOnce({
          data: [
            {
              name: 'repo3',
              full_name: 'test-org/repo3',
              private: false,
            },
          ],
        })
        .mockResolvedValueOnce({ data: [] });

      mockGetGithubActionsPermissions.mockResolvedValue({
        data: { enabled: true },
      });

      mockGetRepo.mockResolvedValue({
        data: { security_and_analysis: {} },
      });

      const repos = await fetcher.getRepositories(false);

      expect(repos).toHaveLength(1);
      expect(repos[0].workflows).toBeUndefined();
      expect(mockListRepoWorkflows).not.toHaveBeenCalled();
    });

    // TODO: Fix pagination mock - needs proper termination condition (data.length < perPage)
    it.skip('should handle pagination correctly', async () => {
      const page1Data = Array.from({ length: 100 }, (_, i) => ({
        name: `repo${i}`,
        full_name: `test-org/repo${i}`,
        private: false,
      }));

      const page2Data = [
        {
          name: 'repo100',
          full_name: 'test-org/repo100',
          private: false,
        },
      ];

      mockListForOrg
        .mockResolvedValueOnce({ data: page1Data })
        .mockResolvedValueOnce({ data: page2Data });

      mockGetGithubActionsPermissions.mockResolvedValue({
        data: { enabled: false },
      });

      mockGetRepo.mockResolvedValue({
        data: { security_and_analysis: {} },
      });

      const repos = await fetcher.getRepositories(false);

      expect(repos.length).toBe(101);
      expect(mockListForOrg).toHaveBeenCalledTimes(2);
    });
  });

  describe('getWorkflows', () => {
    it('should fetch workflows for a repository', async () => {
      mockListRepoWorkflows.mockResolvedValue({
        data: {
          workflows: [
            {
              id: 1,
              name: 'CI',
              path: '.github/workflows/ci.yml',
              state: 'active',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-24T00:00:00Z',
              html_url: 'https://github.com/test-org/repo1/actions',
              badge_url: 'https://github.com/test-org/repo1/workflows/CI/badge.svg',
            },
            {
              id: 2,
              name: 'Scheduled Job',
              path: '.github/workflows/cron.yml',
              state: 'disabled_inactivity',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-20T00:00:00Z',
              html_url: 'https://github.com/test-org/repo1/actions',
              badge_url: 'https://github.com/test-org/repo1/workflows/Cron/badge.svg',
            },
          ],
        },
      });

      const workflows = await fetcher.getWorkflows('repo1');

      expect(workflows).toHaveLength(2);
      expect(workflows[0].name).toBe('CI');
      expect(workflows[0].state).toBe('active');
      expect(workflows[0].is_scheduled).toBe(false);
      expect(workflows[1].is_scheduled).toBe(true);
    });

    it('should return empty array when workflows fetch fails', async () => {
      mockListRepoWorkflows.mockRejectedValue(new Error('Not found'));

      const workflows = await fetcher.getWorkflows('nonexistent');

      expect(workflows).toEqual([]);
    });
  });

  describe('getPullRequestApprovers', () => {
    it('only returns external approvals submitted by the merge time', async () => {
      mockListReviews.mockResolvedValue({
        data: [
          {
            state: 'APPROVED',
            user: { login: 'reviewer', type: 'User' },
            submitted_at: '2026-01-01T00:00:00Z',
          },
          {
            state: 'APPROVED',
            user: { login: 'late-reviewer', type: 'User' },
            submitted_at: '2026-01-03T00:00:00Z',
          },
        ],
      });

      const approvers = await fetcher.getPullRequestApprovers(
        'test-org/repo1',
        7,
        'author',
        '2026-01-02T00:00:00Z'
      );

      expect(approvers).toEqual(['reviewer']);
      expect(mockPaginate).toHaveBeenCalledWith(
        mockListReviews,
        expect.objectContaining({ owner: 'test-org', repo: 'repo1', pull_number: 7 })
      );
    });

    it('returns unknown when review fetching fails', async () => {
      mockListReviews.mockRejectedValue(new Error('API error'));

      await expect(
        fetcher.getPullRequestApprovers('test-org/repo1', 7, 'author', '2026-01-02T00:00:00Z')
      ).resolves.toBeUndefined();
    });
  });

  describe('getRecentPullRequests', () => {
    // TODO: Fix complex integration test - needs proper date mocking and complete workflow mock chain
    it.skip('should fetch recent merged pull requests', async () => {
      // First call to listForOrg returns one repo
      mockListForOrg
        .mockResolvedValueOnce({
          data: [
            {
              name: 'repo1',
              full_name: 'test-org/repo1',
              private: false,
            },
          ],
        })
        .mockResolvedValueOnce({ data: [] });

      mockGetGithubActionsPermissions.mockResolvedValue({
        data: { enabled: true },
      });

      mockGetRepo.mockResolvedValue({
        data: { security_and_analysis: {} },
      });

      mockListRepoWorkflows.mockResolvedValue({
        data: { workflows: [] },
      });

      mockListPulls.mockResolvedValue({
        data: [
          {
            number: 1,
            title: 'Fix security vulnerability',
            html_url: 'https://github.com/test-org/repo1/pull/1',
            user: { login: 'user1' },
            merged_at: new Date().toISOString(),
            created_at: '2026-01-20T00:00:00Z',
            labels: [{ name: 'security' }],
            body: 'Fixes CVE-2026-1234',
          },
        ],
      });

      mockGetPull.mockResolvedValue({
        data: {
          merged_by: { login: 'user2' },
        },
      });

      mockListFiles.mockResolvedValue({
        data: [{ filename: 'src/auth.ts' }, { filename: 'security.md' }],
      });

      const prs = await fetcher.getRecentPullRequests(30);

      expect(prs).toHaveLength(1);
      expect(prs[0].title).toBe('Fix security vulnerability');
      expect(prs[0].author).toBe('user1');
      expect(prs[0].merged_by).toBe('user2');
      expect(prs[0].is_security_related).toBe(true);
      expect(prs[0].files_changed).toEqual(['src/auth.ts', 'security.md']);
    });

    it('should skip PRs that were not merged', async () => {
      mockListForOrg.mockResolvedValueOnce({
        data: [
          {
            name: 'repo1',
            full_name: 'test-org/repo1',
            private: false,
          },
        ],
      });

      mockListForOrg.mockResolvedValueOnce({ data: [] });

      mockGetGithubActionsPermissions.mockResolvedValue({
        data: { enabled: false },
      });

      mockGetRepo.mockResolvedValue({
        data: { security_and_analysis: {} },
      });

      mockListPulls.mockResolvedValue({
        data: [
          {
            number: 2,
            title: 'Unmerged PR',
            html_url: 'https://github.com/test-org/repo1/pull/2',
            user: { login: 'user1' },
            merged_at: null,
            created_at: '2026-01-24T00:00:00Z',
            labels: [],
            body: '',
          },
        ],
      });

      const prs = await fetcher.getRecentPullRequests(7);

      expect(prs).toHaveLength(0);
    });

    it('should skip PRs merged before the time window', async () => {
      mockListForOrg.mockResolvedValueOnce({
        data: [
          {
            name: 'repo1',
            full_name: 'test-org/repo1',
            private: false,
          },
        ],
      });

      mockListForOrg.mockResolvedValueOnce({ data: [] });

      mockGetGithubActionsPermissions.mockResolvedValue({
        data: { enabled: false },
      });

      mockGetRepo.mockResolvedValue({
        data: { security_and_analysis: {} },
      });

      const oldDate = new Date();
      oldDate.setDate(oldDate.getDate() - 100);

      mockListPulls.mockResolvedValue({
        data: [
          {
            number: 3,
            title: 'Old PR',
            html_url: 'https://github.com/test-org/repo1/pull/3',
            user: { login: 'user1' },
            merged_at: oldDate.toISOString(),
            created_at: oldDate.toISOString(),
            labels: [],
            body: '',
          },
        ],
      });

      const prs = await fetcher.getRecentPullRequests(30);

      expect(prs).toHaveLength(0);
    });

    // TODO: Fix error handling test - console.error might be called in getRepositories, not PR loop
    it.skip('should handle errors when fetching PRs for a repo', async () => {
      mockListForOrg
        .mockResolvedValueOnce({
          data: [
            {
              name: 'repo1',
              full_name: 'test-org/repo1',
              private: false,
            },
          ],
        })
        .mockResolvedValueOnce({ data: [] });

      mockGetGithubActionsPermissions.mockResolvedValue({
        data: { enabled: false },
      });

      mockGetRepo.mockResolvedValue({
        data: { security_and_analysis: {} },
      });

      mockListRepoWorkflows.mockResolvedValue({
        data: { workflows: [] },
      });

      mockListPulls.mockRejectedValue(new Error('API Error'));

      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();

      const prs = await fetcher.getRecentPullRequests(30);

      expect(prs).toHaveLength(0);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Error fetching PRs'),
        expect.any(Error)
      );

      consoleErrorSpy.mockRestore();
    });

    // TODO: Fix integration test - needs complete mock chain and proper date handling
    it.skip('should detect security-related PRs by labels', async () => {
      mockListForOrg
        .mockResolvedValueOnce({
          data: [
            {
              name: 'repo1',
              full_name: 'test-org/repo1',
              private: false,
            },
          ],
        })
        .mockResolvedValueOnce({ data: [] });

      mockGetGithubActionsPermissions.mockResolvedValue({
        data: { enabled: false },
      });

      mockGetRepo.mockResolvedValue({
        data: { security_and_analysis: {} },
      });

      mockListRepoWorkflows.mockResolvedValue({
        data: { workflows: [] },
      });

      mockListPulls.mockResolvedValue({
        data: [
          {
            number: 4,
            title: 'Regular update',
            html_url: 'https://github.com/test-org/repo1/pull/4',
            user: { login: 'user1' },
            merged_at: new Date().toISOString(),
            created_at: '2026-01-24T00:00:00Z',
            labels: [{ name: 'vulnerability' }],
            body: 'Just an update',
          },
        ],
      });

      mockGetPull.mockResolvedValue({
        data: { merged_by: { login: 'user1' } },
      });

      mockListFiles.mockResolvedValue({
        data: [{ filename: 'README.md' }],
      });

      const prs = await fetcher.getRecentPullRequests(7);

      expect(prs).toHaveLength(1);
      expect(prs[0].is_security_related).toBe(true);
    });

    // TODO: Fix integration test - PR filtering logic might need date/workflow mock adjustments
    it.skip('should detect security-related PRs by file paths', async () => {
      mockListForOrg
        .mockResolvedValueOnce({
          data: [
            {
              name: 'repo1',
              full_name: 'test-org/repo1',
              private: false,
            },
          ],
        })
        .mockResolvedValueOnce({ data: [] });

      mockGetGithubActionsPermissions.mockResolvedValue({
        data: { enabled: false },
      });

      mockGetRepo.mockResolvedValue({
        data: { security_and_analysis: {} },
      });

      mockListRepoWorkflows.mockResolvedValue({
        data: { workflows: [] },
      });

      mockListPulls.mockResolvedValue({
        data: [
          {
            number: 5,
            title: 'Update CI',
            html_url: 'https://github.com/test-org/repo1/pull/5',
            user: { login: 'user1' },
            merged_at: new Date().toISOString(),
            created_at: '2026-01-24T00:00:00Z',
            labels: [],
            body: 'Updates workflow',
          },
        ],
      });

      mockGetPull.mockResolvedValue({
        data: { merged_by: { login: 'user1' } },
      });

      mockListFiles.mockResolvedValue({
        data: [{ filename: '.github/workflows/ci.yml' }],
      });

      const prs = await fetcher.getRecentPullRequests(7);

      expect(prs).toHaveLength(1);
      expect(prs[0].is_security_related).toBe(true);
    });
  });

  describe('searchCode', () => {
    it('maps API response to CodeSearchResult array', async () => {
      mockRequest.mockResolvedValue({
        data: {
          items: [
            {
              repository: { full_name: 'test-org/repo1' },
              path: 'src/utils.ts',
              html_url: 'https://github.com/test-org/repo1/blob/main/src/utils.ts',
              sha: 'abc123',
              text_matches: [{ fragment: 'const result = eval(input);' }],
            },
          ],
        },
      });

      const results = await fetcher.searchCode('eval(');

      expect(results).toHaveLength(1);
      expect(results[0]).toEqual({
        repository: 'test-org/repo1',
        path: 'src/utils.ts',
        url: 'https://github.com/test-org/repo1/blob/main/src/utils.ts',
        sha: 'abc123',
        snippet: 'const result = eval(input);',
      });
    });

    it('uses empty string snippet when text_matches is absent', async () => {
      mockRequest.mockResolvedValue({
        data: {
          items: [
            {
              repository: { full_name: 'test-org/repo2' },
              path: 'index.js',
              html_url: 'https://github.com/test-org/repo2/blob/main/index.js',
              sha: 'def456',
            },
          ],
        },
      });

      const results = await fetcher.searchCode('process.env.SECRET');

      expect(results).toHaveLength(1);
      expect(results[0].snippet).toBe('');
    });

    it('returns empty array when no items match', async () => {
      mockRequest.mockResolvedValue({ data: { items: [] } });

      const results = await fetcher.searchCode('nonexistent_pattern_xyz');

      expect(results).toHaveLength(0);
    });

    it('passes org-scoped query and per_page to the API', async () => {
      mockRequest.mockResolvedValue({ data: { items: [] } });

      await fetcher.searchCode('TODO security', 15);

      expect(mockRequest).toHaveBeenCalledWith('GET /search/code', {
        q: 'TODO security org:test-org',
        per_page: 15,
        headers: { accept: 'application/vnd.github.text-match+json' },
      });
    });

    it('caps per_page at 100 even when maxResults exceeds it', async () => {
      mockRequest.mockResolvedValue({ data: { items: [] } });

      await fetcher.searchCode('eval(', 200);

      const call = mockRequest.mock.calls[0] as [string, { per_page: number }];
      expect(call[1].per_page).toBe(100);
    });

    it('propagates API errors to the caller', async () => {
      mockRequest.mockRejectedValue(new Error('API rate limit exceeded'));

      await expect(fetcher.searchCode('eval(')).rejects.toThrow('API rate limit exceeded');
    });
  });

  describe('large organisation optimisations', () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

    beforeEach(() => {
      for (const mock of [mockListForOrg, mockGetRepo, mockListPulls, mockListRepoWorkflows]) {
        mock.mockReset();
      }
      mockGetGithubActionsPermissions.mockReset();
      mockGetGithubActionsPermissions.mockResolvedValue({ data: { enabled: false } });
      mockGetRepo.mockResolvedValue({ data: {} });
      mockListPulls.mockResolvedValue({ data: [] });
    });

    it('uses security_and_analysis from the org listing and falls back to repos.get', async () => {
      mockListForOrg.mockResolvedValueOnce({
        data: [
          {
            name: 'listed',
            full_name: 'test-org/listed',
            private: false,
            security_and_analysis: { secret_scanning: { status: 'enabled' } },
          },
          { name: 'unlisted', full_name: 'test-org/unlisted', private: false },
        ],
      });
      mockGetRepo.mockResolvedValue({
        data: { security_and_analysis: { dependabot_security_updates: { status: 'enabled' } } },
      });

      const repos = await fetcher.getRepositories(false);

      expect(repos.map((r) => r.security_enabled)).toEqual([true, true]);
      expect(mockGetRepo).toHaveBeenCalledTimes(1);
      expect(mockGetRepo).toHaveBeenCalledWith({ owner: 'test-org', repo: 'unlisted' });
    });

    it('skips Actions calls for archived repositories', async () => {
      mockListForOrg.mockResolvedValueOnce({
        data: [{ name: 'old', full_name: 'test-org/old', private: false, archived: true }],
      });

      const [repo] = await fetcher.getRepositories();

      expect(repo.archived).toBe(true);
      expect(repo.actions_enabled).toBe(false);
      expect(mockGetGithubActionsPermissions).not.toHaveBeenCalled();
      expect(mockListRepoWorkflows).not.toHaveBeenCalled();
    });

    it('reuses cached repositories and only lists PRs for repos pushed in the window', async () => {
      mockListForOrg.mockResolvedValueOnce({
        data: [
          { name: 'active', full_name: 'test-org/active', private: false, pushed_at: daysAgo(1) },
          { name: 'stale', full_name: 'test-org/stale', private: false, pushed_at: daysAgo(30) },
          { name: 'unknown', full_name: 'test-org/unknown', private: false },
          {
            name: 'archived',
            full_name: 'test-org/archived',
            private: false,
            archived: true,
            pushed_at: daysAgo(1),
          },
        ],
      });

      await fetcher.getRepositories();
      await fetcher.getRecentPullRequests(7);

      expect(mockListForOrg).toHaveBeenCalledTimes(1);
      const listed = mockListPulls.mock.calls.map((c) => (c[0] as { repo: string }).repo);
      expect(listed.sort()).toEqual(['active', 'unknown']);
    });

    it('records external approvers from PR reviews', async () => {
      mockListForOrg.mockResolvedValueOnce({
        data: [{ name: 'repo1', full_name: 'test-org/repo1', private: false }],
      });
      mockListPulls.mockResolvedValue({
        data: [
          {
            number: 7,
            title: 'Fix build workflow',
            html_url: 'https://github.com/test-org/repo1/pull/7',
            user: { login: 'author' },
            merged_at: daysAgo(1),
            created_at: daysAgo(2),
            labels: [],
          },
        ],
      });
      mockGetPull.mockResolvedValue({ data: { merged_by: { login: 'author' } } });
      mockListFiles.mockResolvedValue({ data: [] });
      mockListReviews.mockResolvedValue({
        data: [
          {
            state: 'APPROVED',
            user: { login: 'reviewer', type: 'User' },
            submitted_at: daysAgo(1.5),
          },
          { state: 'COMMENTED', user: { login: 'copilot[bot]', type: 'Bot' } },
        ],
      });

      await fetcher.getRepositories(false);
      const [pr] = await fetcher.getRecentPullRequests(7);

      expect(pr.approved_by).toEqual(['reviewer']);
      expect(mockListReviews).toHaveBeenCalledWith(
        expect.objectContaining({ repo: 'repo1', pull_number: 7 })
      );
      expect(mockPaginate).toHaveBeenCalledWith(
        mockListReviews,
        expect.objectContaining({ per_page: 100 })
      );
    });

    it('retains PRs and continues scanning when review fetching fails', async () => {
      mockListForOrg.mockResolvedValueOnce({
        data: [{ name: 'repo1', full_name: 'test-org/repo1', private: false }],
      });
      mockListPulls.mockResolvedValue({
        data: [1, 2].map((number) => ({
          number,
          title: `PR ${number}`,
          html_url: `https://github.com/test-org/repo1/pull/${number}`,
          user: { login: 'author' },
          merged_at: daysAgo(1),
          created_at: daysAgo(2),
          labels: [],
        })),
      });
      mockGetPull.mockResolvedValue({ data: { merged_by: { login: 'author' } } });
      mockListFiles.mockResolvedValue({ data: [] });
      mockListReviews.mockRejectedValue(new Error('reviews unavailable'));
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      await fetcher.getRepositories(false);
      const pullRequests = await fetcher.getRecentPullRequests(7);

      expect(pullRequests).toHaveLength(2);
      expect(pullRequests.map((pr) => pr.approved_by)).toEqual([undefined, undefined]);
      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(warnSpy).toHaveBeenCalledWith(
        'Review data unavailable for test-org/repo1#1; approval status is unknown.'
      );
      warnSpy.mockRestore();
    });
  });
  describe('workflow runs, jobs and error logging', () => {
    const activeRepo = { name: 'active', full_name: 'test-org/active', private: false };
    let warn: jest.SpyInstance;
    let error: jest.SpyInstance;
    const apiError = () => {
      const e = new Error('Server Error');
      e.stack = 'Error: Server Error\n    at /install/path/octokit.js:1:1';
      return e;
    };
    const logged = (spy: jest.SpyInstance) => spy.mock.calls.flat().join(' ');

    const originalDebugEnv = process.env.HUBHELPER_DEBUG;

    beforeEach(async () => {
      delete process.env.HUBHELPER_DEBUG;
      warn = jest.spyOn(console, 'warn').mockImplementation();
      error = jest.spyOn(console, 'error').mockImplementation();
      mockListForOrg.mockResolvedValueOnce({
        data: [{ ...activeRepo, pushed_at: new Date().toISOString() }],
      });
      mockGetGithubActionsPermissions.mockResolvedValueOnce({ data: { enabled: false } });
      mockGetRepo.mockResolvedValueOnce({ data: {} });
      await fetcher.getRepositories(false);
    });

    afterEach(() => {
      setDebugMode(false);
      if (originalDebugEnv === undefined) delete process.env.HUBHELPER_DEBUG;
      else process.env.HUBHELPER_DEBUG = originalDebugEnv;
      warn.mockRestore();
      error.mockRestore();
    });

    it('maps completed workflow runs inside the lookback window', async () => {
      const recent = new Date().toISOString();
      mockListRuns.mockResolvedValueOnce({
        data: {
          workflow_runs: [
            {
              id: 1,
              name: 'CI',
              head_branch: 'main',
              head_sha: 'abc',
              status: 'completed',
              conclusion: 'failure',
              created_at: recent,
              updated_at: recent,
              workflow_id: 9,
              run_number: 3,
              event: 'push',
            },
            { id: 2, name: null, created_at: '2000-01-01T00:00:00Z' },
          ],
        },
      });

      const runs = await fetcher.getRecentWorkflowRuns(7);

      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        id: 1,
        repository: 'test-org/active',
        workflow_name: 'CI',
        run_attempt: 1,
      });
    });

    it('logs a failed workflow run fetch without the stack trace', async () => {
      mockListRuns.mockRejectedValueOnce(apiError());

      await expect(fetcher.getRecentWorkflowRuns(7)).resolves.toEqual([]);
      expect(logged(warn)).toContain('Failed to fetch workflow runs for active: Server Error');
      expect(logged(warn)).not.toContain('/install/path');
    });

    it('includes the stack trace in debug mode', async () => {
      setDebugMode(true);
      mockListRuns.mockRejectedValueOnce(apiError());

      await fetcher.getRecentWorkflowRuns(7);
      expect(logged(warn)).toContain('/install/path/octokit.js');
    });

    it('returns only failed jobs for a run', async () => {
      mockListJobs.mockResolvedValueOnce({
        data: {
          jobs: [
            {
              id: 10,
              name: 'test',
              status: 'completed',
              conclusion: 'failure',
              started_at: 'a',
              completed_at: 'b',
              steps: [{ name: 'npm test', status: 'completed', conclusion: 'failure' }],
            },
            { id: 11, name: 'lint', status: 'completed', conclusion: 'success' },
          ],
        },
      });

      const jobs = await fetcher.getFailedJobDetails(5, 'active');

      expect(jobs).toEqual([
        expect.objectContaining({
          id: 10,
          run_id: 5,
          steps: [{ name: 'npm test', status: 'completed', conclusion: 'failure' }],
        }),
      ]);
    });

    it('logs a failed job fetch without the stack trace', async () => {
      mockListJobs.mockRejectedValueOnce(apiError());

      await expect(fetcher.getFailedJobDetails(5, 'active')).resolves.toEqual([]);
      expect(logged(warn)).toContain('Failed to fetch jobs for run 5: Server Error');
      expect(logged(warn)).not.toContain('/install/path');
    });

    it('logs a failed pull request fetch without the stack trace', async () => {
      mockListPulls.mockRejectedValueOnce(apiError());

      await expect(fetcher.getRecentPullRequests(7)).resolves.toEqual([]);
      expect(logged(error)).toContain('Error fetching PRs for active: Server Error');
      expect(logged(error)).not.toContain('/install/path');
    });
  });
});
