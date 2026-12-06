// Stub for @octokit/rest — real impl overridden per-test via jest.mock()
import { jest } from '@jest/globals';

export const Octokit = Object.assign(
  jest.fn().mockImplementation(() => ({ hook: { before: jest.fn() } })),
  { plugin: () => Octokit }
);
