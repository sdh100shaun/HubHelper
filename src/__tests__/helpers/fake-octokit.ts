import type { Octokit } from '@octokit/rest';

/** Returns the response data for a route, or throws (for example an `httpError`). */
export type RouteHandler = (params: Record<string, unknown>) => unknown;

export interface FakeOctokit {
  octokit: Octokit;
  /** Every request made, in order. */
  calls: { route: string; params: Record<string, unknown> }[];
}

/** An error shaped like Octokit's `RequestError`. */
export function httpError(status: number): Error & { status: number } {
  return Object.assign(new Error(`HTTP ${status}`), { status });
}

/**
 * A minimal Octokit that answers `request`, `paginate` and the `rest.repos`
 * methods the fetchers use from a route table. Unknown routes answer 404.
 */
export function fakeOctokit(routes: Record<string, RouteHandler>): FakeOctokit {
  const calls: FakeOctokit['calls'] = [];

  const call = async (route: string, params: Record<string, unknown> = {}) => {
    calls.push({ route, params });
    const handler = routes[route];
    if (!handler) throw httpError(404);
    return { data: await handler(params) };
  };

  const octokit = {
    request: (route: string, params?: Record<string, unknown>) => call(route, params),
    paginate: async (route: string, params?: Record<string, unknown>) =>
      (await call(route, params)).data,
    rest: {
      repos: {
        get: (params: Record<string, unknown>) => call('GET /repos/{owner}/{repo}', params),
        getBranchProtection: (params: Record<string, unknown>) =>
          call('GET /repos/{owner}/{repo}/branches/{branch}/protection', params),
      },
    },
  } as unknown as Octokit;

  return { octokit, calls };
}

/** Base64 content as the contents API returns it. */
export function fileContent(text: string): { content: string; encoding: string } {
  return { content: Buffer.from(text).toString('base64'), encoding: 'base64' };
}
